import type {
  AgentMode, ContentBlock, LLMRequest, Message, ModelSpec, SessionState, ServerEvent, StopReason, ToolContext, ToolDef, Usage,
} from "../types.js";
import { DEFAULT_CONTEXT_LIMIT, EFFORT_BUDGET, outputCap } from "../types.js";
import { resolveModel } from "../providers/index.js";
import { buildSystemPrompt } from "./prompt.js";
import { selectTools, toLLMTools, toolByName, toolsForMode, toolTokens } from "../tools/index.js";
import { saveSession, titleFrom } from "../store/sessions.js";
import { loadConfig } from "../store/config.js";
import { uid } from "../store/paths.js";
import { todoStore } from "../tools/taskTools.js";
import { acquire, coolingFor, markExhausted, RateLimitError, settle } from "../util/rateLimit.js";
import { extractInlineToolCall, missingArgsMessage, repairArgs, resolveTool } from "./repair.js";
import { checkGrounding, correctionPrompt, factsForTurn } from "./grounding.js";
import { AUTO_MODEL, inferKind, route, type TaskKind } from "./router.js";
import { commitCheckpoint, openCheckpoint } from "../store/checkpoints.js";
import { judge, needsApproval } from "./policy.js";

const MAX_STEPS = 100;
const COMPACT_AT = 0.72;

/**
 * The window this chat may actually use: what the user asked for, never more
 * than the model can accept. Asking for 1M on a 262k model gets 262k, not an
 * error and not a silent lie.
 */
export const effectiveContext = (spec: ModelSpec, session: { contextLimit?: number }) =>
  Math.min(session.contextLimit || DEFAULT_CONTEXT_LIMIT, spec.contextWindow);

export const estimateTokens = (messages: Message[]) => {
  let chars = 0;
  for (const m of messages)
    for (const b of m.blocks) {
      if (b.type === "text" || b.type === "thinking") chars += b.text.length;
      else if (b.type === "tool_use") chars += JSON.stringify(b.input ?? {}).length;
      else if (b.type === "tool_result") chars += b.output.length;
      else if (b.type === "image") chars += 4000; // ~1k tokens for a screenshot
    }
  return Math.ceil(chars / 3.6);
};

export interface AgentDeps {
  emit(ev: ServerEvent): void;
  requestPermission(input: { tool: string; summary: string; input: unknown; risk?: string; reason?: string }): Promise<"allow" | "allow_always" | "deny">;
}

export class AgentRunner {
  private ac = new AbortController();
  private running = false;
  /** Guidance the user sent mid-turn, injected before the next model call. */
  private steering: string[] = [];

  constructor(private session: SessionState, private deps: AgentDeps) {}

  get busy() { return this.running; }

  /**
   * Steering: a message sent while the agent is working is not an error and
   * should not require stopping it. It joins the transcript before the next
   * model call, so the correction lands on the very next step.
   */
  steer(text: string) {
    if (!text.trim()) return false;
    this.steering.push(text.trim());
    this.emit({ type: "notice", level: "info", message: "Noted — folding that into the next step." });
    return true;
  }

  cancel() {
    this.ac.abort();
    this.emit({ type: "status", sessionId: this.session.id, state: "idle", detail: "cancelled" });
  }

  private emit(ev: ServerEvent) { this.deps.emit(ev); }

  private addUsage(u: Usage) {
    const t = this.session.totals;
    t.inputTokens += u.inputTokens ?? 0;
    t.outputTokens += u.outputTokens ?? 0;
    t.cacheReadTokens = (t.cacheReadTokens ?? 0) + (u.cacheReadTokens ?? 0);
    t.cacheWriteTokens = (t.cacheWriteTokens ?? 0) + (u.cacheWriteTokens ?? 0);
    t.costUsd = (t.costUsd ?? 0) + (u.costUsd ?? 0);
    this.emit({ type: "usage", sessionId: this.session.id, totals: t, context: this.contextState() });
  }

  /** Current transcript size against this chat's working window. */
  private contextState() {
    try {
      const { spec } = resolveModel(this.concreteModelId());
      return { used: estimateTokens(this.session.messages), limit: effectiveContext(spec, this.session) };
    } catch {
      return undefined;
    }
  }

  /* ---------------------------------------------------------------- */

  async run(userText: string) {
    if (this.running) throw new Error("This session is already working. Stop it first.");
    this.running = true;
    this.ac = new AbortController();
    const s = this.session;

    openCheckpoint(s.cwd, s.id, userText);

    const userMsg: Message = { id: uid("m_"), role: "user", blocks: [{ type: "text", text: userText }], createdAt: Date.now() };
    s.messages.push(userMsg);
    if (s.messages.filter((m) => m.role === "user").length === 1) s.title = titleFrom(userText);
    this.emit({ type: "message_end", sessionId: s.id, message: userMsg });
    saveSession(s);

    try {
      await this.turnLoop();
    } catch (err: any) {
      if (this.ac.signal.aborted) {
        this.emit({ type: "notice", level: "info", message: "Stopped." });
      } else {
        this.emit({ type: "notice", level: "error", message: err?.message ?? String(err) });
        this.emit({ type: "status", sessionId: s.id, state: "error", detail: err?.message });
      }
    } finally {
      this.running = false;
      const cp = commitCheckpoint(s.cwd, s.id);
      if (cp) this.emit({ type: "checkpoint", sessionId: s.id, id: cp.id, label: cp.label, files: cp.files.length, createdAt: cp.createdAt });
      saveSession(s, true);
      this.emit({ type: "status", sessionId: s.id, state: "idle" });
    }
  }

  /** Resolve the session model, routing per turn when it is set to auto. */
  private pickModel(kind: TaskKind) {
    const s = this.session;
    // A model this run failed over to outranks the session's choice, until its
    // cooldown lapses and the original becomes usable again.
    if (this.failedOver) {
      if (coolingFor(s.modelId === AUTO_MODEL ? this.lastRouted : s.modelId) > 0) return resolveModel(this.failedOver);
      this.failedOver = null;
    }
    if (s.modelId !== AUTO_MODEL) return resolveModel(s.modelId);

    const picked = route(kind, { tokens: estimateTokens(s.messages) + 8000 });
    if (!picked) throw new Error("Auto routing found no usable model. Add a provider key in Settings.");
    if (picked.spec.id !== this.lastRouted) {
      this.lastRouted = picked.spec.id;
      this.emit({ type: "notice", level: "info", message: `Routing to ${picked.spec.label} — ${picked.reason}.` });
    }
    return resolveModel(picked.spec.id);
  }

  private lastRouted = "";

  /** A concrete model id for this session, routing if it is set to auto. */
  private concreteModelId(kind: TaskKind = "chat"): string {
    const s = this.session;
    if (s.modelId !== AUTO_MODEL) return s.modelId;
    return this.lastRouted || route(kind)?.spec.id || s.modelId;
  }

  private async turnLoop() {
    const s = this.session;
    let corrected = false;
    let truncations = 0;
    let empties = 0;

    for (let step = 0; step < MAX_STEPS; step++) {
      if (this.ac.signal.aborted) return;
      await this.maybeCompact();

      // Steering arrives between steps, never mid-request.
      if (this.steering.length) {
        const guidance: Message = {
          id: uid("m_"),
          role: "user",
          createdAt: Date.now(),
          synthetic: true,
          blocks: [{ type: "text", text: `[the user, while you were working]\n${this.steering.join("\n\n")}` }],
        };
        this.steering = [];
        s.messages.push(guidance);
        this.emit({ type: "message_end", sessionId: s.id, message: guidance });
      }

      const lastUser = [...s.messages].reverse().find((m) => m.role === "user" && m.blocks.some((b) => b.type === "text"));
      const kind = inferKind((lastUser?.blocks.find((b) => b.type === "text") as any)?.text ?? "");
      const { spec, provider } = this.pickModel(kind);
      // A model with a small per-minute allowance cannot afford every schema.
      const toolBudget = spec.limits?.tpm ? Math.max(2500, Math.floor(spec.limits.tpm * 0.35)) : undefined;
      const { tools, lean } = selectTools(s.mode, toolBudget);
      const llmTools = toLLMTools(tools, lean);
      const budget = EFFORT_BUDGET[s.effort ?? "standard"];
      const req: LLMRequest = {
        model: spec,
        system: buildSystemPrompt({
          cwd: s.cwd,
          mode: s.mode,
          effort: s.effort ?? "standard",
          model: spec,
          toolNames: tools.map((t) => t.name),
          contextLimit: effectiveContext(spec, s),
        }),
        // Old screenshots are dropped from the request but kept in the
        // transcript: each is worth about a thousand tokens and would be
        // re-sent on every later turn.
        messages: this.withRecentImages(s.messages),
        tools: llmTools,
        thinkingBudget: spec.supportsThinking && budget ? budget : undefined,
      };

      this.emit({ type: "status", sessionId: s.id, state: "thinking" });

      let assistant: Message;
      let stopReason: StopReason;
      try {
        await this.throttle(spec, req, toolTokens(llmTools));
        ({ msg: assistant, stopReason } = await this.streamAssistant(provider, req, spec, tools));
      } catch (err: any) {
        // Losing a whole turn because one free tier ran dry is the harness
        // failing, not the model. If anything else can do the job, move.
        if (this.failover(err, spec)) continue;
        throw err;
      }
      if (this.ac.signal.aborted) return;

      let calls = assistant.blocks.filter((b) => b.type === "tool_use") as Extract<ContentBlock, { type: "tool_use" }>[];

      if (!calls.length) {
        const text = assistant.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("\n");
        const inline = extractInlineToolCall(text, tools);
        // A turn cut off by the output ceiling is not a finished turn. The model
        // was almost always mid-way through one very large write_file, and the
        // whole call is discarded — the user would otherwise get a silent
        // "done" with nothing on disk. Tell it what happened and let it retry
        // in pieces.
        if (!inline && stopReason === "max_tokens") {
          if (this.resumeTruncated(++truncations, spec)) continue;
          return;
        }
        // Neither an action nor an answer. A reasoning model that spends its
        // whole turn thinking and then stops has not finished the task — it has
        // dropped it — and returning here shows the user an empty reply.
        if (!inline && !text.trim()) {
          if (this.resumeEmpty(++empties)) continue;
          return;
        }
        if (!inline) {
          // The final answer. Check what it says against what the transcript
          // and the filesystem record, once — a confident falsehood is the most
          // expensive thing this harness can ship.
          if (!corrected) {
            const findings = checkGrounding(text, factsForTurn(s.messages), s.cwd);
            if (findings.length) {
              corrected = true;
              this.emit({
                type: "notice",
                level: "warn",
                message: `Grounding check: ${findings.map((f) => f.kind.replace(/-/g, " ")).join(", ")}. Asking for a correction.`,
              });
              const nudge: Message = {
                id: uid("m_"),
                role: "user",
                createdAt: Date.now(),
                blocks: [{ type: "text", text: correctionPrompt(findings) }],
                synthetic: true,
              };
              s.messages.push(nudge);
              this.emit({ type: "message_end", sessionId: s.id, message: nudge });
              saveSession(s);
              continue;
            }
          }
          return;
        }
        // The model wrote the call out instead of emitting it; honour the intent.
        const block: ContentBlock = { type: "tool_use", id: uid("call_"), name: inline.name, input: inline.input };
        assistant.blocks.push(block);
        calls = [block as Extract<ContentBlock, { type: "tool_use" }>];
        this.emit({ type: "block_start", sessionId: s.id, messageId: assistant.id, block });
        this.emit({ type: "block_end", sessionId: s.id, messageId: assistant.id, index: assistant.blocks.length - 1, block });
      }

      const { blocks, images } = await this.runTools(calls, tools);
      if (this.ac.signal.aborted) return;

      const resultMsg: Message = { id: uid("m_"), role: "user", blocks, createdAt: Date.now() };
      s.messages.push(resultMsg);
      this.emit({ type: "message_end", sessionId: s.id, message: resultMsg });

      // Images ride in their own user turn: every provider accepts them there,
      // while only some accept them inside a tool result.
      if (images.length) {
        const imgMsg: Message = {
          id: uid("m_"),
          role: "user",
          createdAt: Date.now(),
          // Not an instruction from the person. Anything reasoning about
          // "what was asked" must skip it, or every tool call made before the
          // screenshot vanishes from the record being checked.
          synthetic: true,
          blocks: [
            { type: "text", text: `Attached from the tools above: ${images.map((i) => i.label ?? "image").join(", ")}. Look at them before you continue.` },
            ...images.map((i) => ({ type: "image" as const, mediaType: i.mediaType, data: i.data, label: i.label })),
          ],
        };
        s.messages.push(imgMsg);
        this.emit({ type: "message_end", sessionId: s.id, message: imgMsg });
      }
      saveSession(s);
    }
    this.emit({ type: "notice", level: "warn", message: `Stopped after ${MAX_STEPS} steps to avoid a runaway loop. Send another message to continue.` });
  }

  /**
   * The model ran out of output tokens mid-turn.
   *
   * Whatever it was emitting is gone: a partial tool call is never delivered,
   * so a half-written 1,500-line write_file vanishes and the turn looks like a
   * clean stop. Push a turn that names the failure and prescribes the fix —
   * build the file in pieces — then let the loop go round again.
   *
   * Twice is a pattern rather than an accident, so the second message is
   * blunter and the third gives up instead of burning quota in a circle.
   */
  private resumeTruncated(count: number, spec: ModelSpec): boolean {
    const s = this.session;
    const cap = outputCap(spec).toLocaleString();

    if (count > 2) {
      this.emit({
        type: "notice",
        level: "error",
        message: `${spec.label} hit its ${cap}-token output limit three times, so nothing was written. Ask for a smaller piece of the work, or switch to a model with more output room.`,
      });
      return false;
    }

    this.emit({
      type: "notice",
      level: "warn",
      message: `Output limit reached (${cap} tokens) — the tool call was cut off before it arrived. Asking for the work in smaller pieces.`,
    });

    const text = count === 1
      ? `[harness] Your last turn was cut off at the ${cap}-token output limit, so nothing you were writing reached me. If that was a tool call, it never ran and nothing was saved.

Do not retry it the same way. Build the file up in pieces instead:
1. write_file the first section (structure and styles, or whatever comes first) — aim for 250-400 lines, never more.
2. append_file each following section, one call per turn.
3. Then read_file the whole thing to check it joined up.

Start now with step 1.`
      : `[harness] Cut off at the output limit again. The pieces you are writing are still too large.

Write at most 150 lines in this next call. One write_file or append_file, nothing else in the turn and no explanation before it. Then stop and let me come back to you.`;

    const nudge: Message = { id: uid("m_"), role: "user", createdAt: Date.now(), blocks: [{ type: "text", text }], synthetic: true };
    s.messages.push(nudge);
    this.emit({ type: "message_end", sessionId: s.id, message: nudge });
    saveSession(s);
    return true;
  }

  /**
   * A model refused because its quota is gone. Move the session to another one
   * and let the loop retry the same step.
   *
   * Free tiers are the normal case here, and they run out mid-task: the old
   * behaviour was three exponential retries against a wall and then an error
   * that ended the turn, with the plan half-executed and the files half-written.
   * Remembering the refusal (so the router stops offering that model) and
   * continuing on the next best one keeps the work moving.
   *
   * Returns true when the caller should retry this step.
   */
  private failover(err: any, spec: ModelSpec): boolean {
    if (this.ac.signal.aborted) return false;

    const message = String(err?.message ?? err);
    const quota =
      err instanceof RateLimitError ||
      err?.status === 429 ||
      /quota|rate.?limit|resource.?exhausted|too many requests|429/i.test(message);
    // A model that cannot be reached is as unusable as one that refuses, and a
    // local endpoint nobody started is the common case: Ollama is listed as
    // available because it needs no key, whether or not it is running.
    const unreachable =
      !quota && /fetch failed|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|socket hang up|network|timed? out/i.test(message);
    if (!quota && !unreachable) return false;

    // Providers name their own backoff; Google's arrives inside the message.
    const hinted = err?.retryAfterMs ?? (/retry in ([\d.]+)s/i.exec(message)?.[1] ? Number(/retry in ([\d.]+)s/i.exec(message)![1]) * 1000 : undefined);
    // Keep enough of the message for markExhausted to see the metric name —
    // Google puts "generate_content_free_tier_requests" well past the first
    // 200 characters, and that word is what distinguishes a daily quota from a
    // per-minute one.
    const coolingMs = markExhausted(spec.id, message.slice(0, 800), unreachable ? 5 * 60_000 : hinted);
    const why = unreachable ? "unreachable" : "out of quota";

    // An assistant turn that produced nothing is noise in the transcript, and
    // a dangling empty turn confuses the next request.
    const last = this.session.messages[this.session.messages.length - 1];
    if (last?.role === "assistant" && !last.blocks.length) this.session.messages.pop();

    const next = route(inferKind(this.lastUserText()), { tokens: estimateTokens(this.session.messages) + 8_000, exclude: spec.id });
    const wait = coolingMs >= 3_600_000 ? `${Math.round(coolingMs / 3_600_000)}h` : `${Math.ceil(coolingMs / 60_000)} min`;

    if (!next) {
      this.emit({
        type: "notice",
        level: "error",
        message: `${spec.label} is ${why} for the next ${wait}, and no other configured model can take over. Add a provider key in Settings, or wait it out.`,
      });
      return false;
    }

    this.failedOver = next.spec.id;
    this.emit({
      type: "notice",
      level: "warn",
      message: `${spec.label} is ${why} for the next ${wait} — continuing on ${next.spec.label}.`,
    });
    return true;
  }

  /** Model this run has been pushed onto after a quota failure. */
  private failedOver: string | null = null;

  private lastUserText(): string {
    const m = [...this.session.messages].reverse().find((x) => x.role === "user" && x.blocks.some((b) => b.type === "text"));
    return (m?.blocks.find((b) => b.type === "text") as any)?.text ?? "";
  }

  /**
   * The turn contained no tool call and no text.
   *
   * Reasoning models do this: the stream carries a long thought and then ends,
   * usually because the provider cut it short. The old loop treated that as a
   * finished answer, so the user watched the agent "reply" with nothing and the
   * work simply stopped. Prod it once, firmly, and only give up if it happens
   * again.
   */
  private resumeEmpty(count: number): boolean {
    const s = this.session;
    if (count > 2) {
      this.emit({
        type: "notice",
        level: "error",
        message: "The model returned an empty turn three times — it thought but never acted. Try a different model, or break the task into smaller pieces.",
      });
      return false;
    }

    this.emit({ type: "notice", level: "warn", message: "Empty turn — the model reasoned but produced no action. Prompting it to act." });

    const nudge: Message = {
      id: uid("m_"),
      role: "user",
      createdAt: Date.now(),
      blocks: [{
        type: "text",
        text: "[harness] Your last turn contained reasoning but no tool call and no answer, so nothing happened. Stop planning and take the next concrete action now: call exactly one tool, or give the final answer. Do not describe what you are about to do.",
      }],
      synthetic: true,
    };
    s.messages.push(nudge);
    this.emit({ type: "message_end", sessionId: s.id, message: nudge });
    saveSession(s);
    return true;
  }

  /**
   * Keep only the most recent screenshots in the transcript.
   *
   * Driving a page for twenty steps attaches twenty full-page PNGs, each worth
   * roughly a thousand tokens, and every one of them is re-sent on every
   * subsequent request. The old ones have already been described in the tool
   * output that accompanied them, so what is lost is a picture the model has
   * finished looking at — and what is gained is the room to keep working.
   */
  private withRecentImages(messages: Message[]): Message[] {
    const KEEP = 3;
    let seen = 0;
    const out = messages.slice();

    for (let i = out.length - 1; i >= 0; i--) {
      const m = out[i];
      if (!m.blocks.some((b) => b.type === "image")) continue;
      if (++seen <= KEEP) continue;
      // A copy, never the stored message: the transcript on disk is what the
      // user scrolls back through, and stripping it there would delete the
      // screenshots out from under them.
      out[i] = {
        ...m,
        blocks: m.blocks.map((b) =>
          b.type === "image"
            ? { type: "text" as const, text: `[screenshot of ${b.label ?? "the page"} — not resent to save context; open it again for another look]` }
            : b,
        ),
      };
    }
    return out;
  }

  /** Free tiers are finite: wait for the window rather than eating a 429. */
  private async throttle(spec: ModelSpec, req: LLMRequest, toolCost = 0) {
    try {
      await acquire(spec, estimateTokens(req.messages) + Math.ceil(req.system.length / 3.6) + toolCost, {
        signal: this.ac.signal,
        onWait: (ms, reason) => {
          this.emit({ type: "status", sessionId: this.session.id, state: "thinking", detail: `${reason} — waiting ${Math.ceil(ms / 1000)}s` });
          this.emit({ type: "notice", level: "info", message: `${reason}. Waiting ${Math.ceil(ms / 1000)}s.` });
        },
      });
    } catch (err) {
      if (err instanceof RateLimitError) throw err;
      throw err;
    }
  }

  /* ---------------------------------------------------------------- */

  private async streamAssistant(provider: any, req: LLMRequest, spec: ModelSpec, tools: ToolDef[] = []): Promise<{ msg: Message; stopReason: StopReason }> {
    const s = this.session;
    const msg: Message = { id: uid("m_"), role: "assistant", blocks: [], createdAt: Date.now(), model: spec.id };
    s.messages.push(msg);
    this.emit({ type: "message_start", sessionId: s.id, message: msg });

    let openIndex = -1;
    let openKind: "text" | "thinking" | null = null;
    const openBlock = (kind: "text" | "thinking") => {
      if (openKind === kind) return;
      closeBlock();
      const block: ContentBlock = kind === "text" ? { type: "text", text: "" } : { type: "thinking", text: "" };
      msg.blocks.push(block);
      openIndex = msg.blocks.length - 1;
      openKind = kind;
      this.emit({ type: "block_start", sessionId: s.id, messageId: msg.id, block });
    };
    const closeBlock = () => {
      if (openIndex >= 0) this.emit({ type: "block_end", sessionId: s.id, messageId: msg.id, index: openIndex, block: msg.blocks[openIndex] });
      openIndex = -1;
      openKind = null;
    };

    let attempt = 0;
    let produced = false;
    let stopReason: StopReason = "end_turn";
    const estimated = estimateTokens(req.messages);

    while (true) {
      try {
        for await (const ev of provider.stream(req, this.ac.signal)) {
          switch (ev.type) {
            case "thinking_delta":
              produced = true;
              openBlock("thinking");
              (msg.blocks[openIndex] as any).text += ev.text;
              this.emit({ type: "block_delta", sessionId: s.id, messageId: msg.id, index: openIndex, text: ev.text });
              break;
            case "text_delta":
              produced = true;
              if (openKind !== "text") this.emit({ type: "status", sessionId: s.id, state: "streaming" });
              openBlock("text");
              (msg.blocks[openIndex] as any).text += ev.text;
              this.emit({ type: "block_delta", sessionId: s.id, messageId: msg.id, index: openIndex, text: ev.text });
              break;
            case "tool_call": {
              produced = true;
              closeBlock();
              // Canonicalise the name before it reaches the transcript or the UI:
              // a small model calling "Scaffold" is calling scaffold.
              const canonical = resolveTool(ev.name, tools).tool?.name ?? ev.name;
              const block: ContentBlock = { type: "tool_use", id: ev.id, name: canonical, input: ev.input, signature: ev.signature };
              msg.blocks.push(block);
              this.emit({ type: "block_start", sessionId: s.id, messageId: msg.id, block });
              this.emit({ type: "block_end", sessionId: s.id, messageId: msg.id, index: msg.blocks.length - 1, block });
              break;
            }
            case "usage":
              msg.usage = ev.usage;
              this.addUsage(ev.usage);
              settle(spec, (ev.usage.inputTokens ?? 0) + (ev.usage.outputTokens ?? 0), estimated);
              break;
            case "error":
              throw new Error(ev.message);
            case "done":
              stopReason = ev.stopReason;
              break;
          }
        }
        break;
      } catch (err: any) {
        if (this.ac.signal.aborted) break;
        const status = err?.status ?? 0;
        // A spent quota is not a transient failure. Retrying it three times
        // with exponential backoff wastes two minutes and then loses the turn
        // anyway; the caller can fail over to another model immediately.
        const exhausted = /exceeded your current quota|resource.?exhausted|quota exceeded|insufficient_quota/i.test(String(err?.message ?? ""));
        const retryable = !exhausted && (status === 429 || status === 503 || status >= 500 || err?.name === "TypeError");
        if (produced || !retryable || attempt >= 3) throw err;
        attempt++;
        const wait = status === 429 ? 20_000 * attempt : 800 * 2 ** attempt;
        this.emit({ type: "notice", level: "warn", message: `${err.message.slice(0, 160)} — retrying in ${Math.round(wait / 1000)}s (${attempt}/3)` });
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    closeBlock();
    if (!msg.blocks.length) s.messages.pop();
    this.emit({ type: "message_end", sessionId: s.id, message: msg });
    saveSession(s);
    return { msg, stopReason };
  }

  /* ---------------------------------------------------------------- */

  private async runTools(
    calls: Extract<ContentBlock, { type: "tool_use" }>[],
    available: ToolDef[],
  ): Promise<{ blocks: ContentBlock[]; images: { mediaType: string; data: string; label?: string }[] }> {
    const s = this.session;
    this.emit({ type: "status", sessionId: s.id, state: "tool" });
    const allowed = new Set(available.map((t) => t.name));
    const images: { mediaType: string; data: string; label?: string }[] = [];

    const exec = async (call: Extract<ContentBlock, { type: "tool_use" }>): Promise<ContentBlock> => {
      const started = Date.now();
      const fail = (output: string): ContentBlock => ({ type: "tool_result", id: call.id, name: call.name, output, isError: true, durationMs: Date.now() - started });

      // Weak models miss by a character or a synonym; repair what is
      // unambiguous and tell them what was corrected.
      const { tool: def, correctedFrom, suggestion } = resolveTool(call.name, available);
      if (!def)
        return fail(
          `No tool called "${call.name}".${suggestion ? ` Did you mean "${suggestion}"?` : ""}
Available: ${[...allowed].join(", ")}`,
        );
      if (!allowed.has(def.name)) return fail(`Tool "${def.name}" is disabled in ${s.mode} mode. Switch to build mode if the user wants changes made.`);

      const repaired = repairArgs(def, call.input);
      if (repaired.missing.length) return fail(missingArgsMessage(def, repaired.missing));

      if (def.mutating) {
        const decision = await this.gate(def, repaired.input);
        if (decision === "deny") return fail("The user denied this action. Do not retry it; ask what they would prefer.");
      }

      const corrections = [
        correctedFrom ? `"${correctedFrom}" was read as "${def.name}"` : "",
        ...repaired.notes,
      ].filter(Boolean);

      // Canonicalise the recorded call so the transcript, the UI and every
      // later provider round trip all see the tool that actually ran.
      if (correctedFrom) call.name = def.name;

      const ctx = this.toolContext(call.id);
      try {
        const input = def.validate ? def.validate(repaired.input) : (repaired.input as any);
        const res = await def.run(input ?? {}, ctx);
        if (res.images?.length) images.push(...res.images.slice(0, 4));
        const note = corrections.length ? `[fixed: ${corrections.join("; ")}]\n` : "";
        return {
          type: "tool_result",
          id: call.id,
          name: def.name,
          output: note + (res.output.length > 120_000 ? res.output.slice(0, 120_000) + "\n\n[output truncated]" : res.output),
          isError: res.isError,
          detail: res.detail,
          durationMs: Date.now() - started,
        };
      } catch (err: any) {
        return fail(err?.message ?? String(err));
      }
    };

    const readOnly = calls.every((c) => !resolveTool(c.name, available).tool?.mutating);
    const blocks = readOnly ? await Promise.all(calls.map(exec)) : [];
    if (!readOnly) for (const c of calls) blocks.push(await exec(c));

    const todos = todoStore.get(s.id);
    if (todos) { s.todos = todos; this.emit({ type: "todos", sessionId: s.id, todos }); }
    return { blocks, images };
  }

  private toolContext(toolId: string): ToolContext {
    const s = this.session;
    return {
      cwd: s.cwd,
      sessionId: s.id,
      modelId: s.modelId,
      mode: s.mode,
      signal: this.ac.signal,
      progress: (chunk) => this.emit({ type: "tool_progress", sessionId: s.id, toolId, chunk }),
      log: (line) => this.emit({ type: "notice", level: "info", message: line }),
      spawn: (opts) => this.spawnSubagent(opts),
      spawnMany: (jobs) => this.spawnMany(jobs),
      consult: (opts) => this.consult(opts),
    };
  }

  private async gate(def: ToolDef, input: unknown): Promise<"allow" | "deny"> {
    const cfg = loadConfig();
    if (cfg.allowedTools.includes(def.name)) return "allow";
    if (def.name === "shell" || def.name === "shell_background") {
      const cmd = String((input as any)?.command ?? "");
      if (cfg.allowedCommands.some((a) => cmd.trim().startsWith(a))) return "allow";
    }

    // Risk is judged per call: editing a file in the workspace is routine,
    // pushing a branch is not, even in the same session.
    const verdict = judge(def, input, this.session.cwd);
    if (!needsApproval(cfg.autonomy ?? "auto", verdict)) return "allow";

    const summary = `${def.summarize ? def.summarize(input as any) : def.name}`;
    const decision = await this.deps.requestPermission({ tool: def.name, summary, input, risk: verdict.risk, reason: verdict.reason });
    if (decision === "allow_always") {
      const next = new Set(loadConfig().allowedTools);
      next.add(def.name);
      loadConfig().allowedTools = [...next];
    }
    return decision === "deny" ? "deny" : "allow";
  }

  /* ---------------------------------------------------------------- */

  /** One-shot question to another model. No tools, no workspace access. */
  private async consult(opts: { modelId: string; system: string; prompt: string }): Promise<string> {
    const { spec, provider } = resolveModel(opts.modelId);
    await acquire(spec, Math.ceil((opts.prompt.length + opts.system.length) / 3.6), { signal: this.ac.signal });
    let text = "";
    for await (const ev of provider.stream(
      {
        model: spec,
        system: opts.system,
        messages: [{ id: uid("m_"), role: "user", createdAt: Date.now(), blocks: [{ type: "text", text: opts.prompt }] }],
        tools: [],
        maxTokens: 4000,
      },
      this.ac.signal,
    )) {
      if (ev.type === "text_delta") text += ev.text;
      else if (ev.type === "usage") this.addUsage(ev.usage);
      else if (ev.type === "error") return `(consult failed: ${ev.message})`;
    }
    return text.trim() || "(no answer)";
  }

  /**
   * Fan out. Independent investigations have no reason to queue behind each
   * other, and the router spreads them across models so they do not all stall
   * on one provider's per-minute limit.
   */
  private async spawnMany(jobs: { prompt: string; label: string; model?: string; mode?: AgentMode }[]): Promise<string[]> {
    const capped = jobs.slice(0, 4);
    this.emit({ type: "notice", level: "info", message: `Running ${capped.length} sub-agents in parallel.` });
    const results = await Promise.allSettled(capped.map((j) => this.spawnSubagent(j)));
    return results.map((r, i) =>
      r.status === "fulfilled" ? r.value : `${capped[i].label} failed: ${(r.reason as Error)?.message ?? "unknown error"}`,
    );
  }

  private async spawnSubagent(opts: { prompt: string; label: string; model?: string; mode?: AgentMode }): Promise<string> {
    const s = this.session;
    // Route by what the job actually is, unless the caller named a model.
    const routed = opts.model
      ? undefined
      : route(inferKind(`${opts.label} ${opts.prompt.slice(0, 400)}`), { tokens: 40_000, exclude: undefined });
    const { spec, provider } = resolveModel(opts.model || routed?.spec.id || this.concreteModelId("implement"));
    const mode: AgentMode = opts.mode ?? (s.mode === "build" ? "build" : "plan");
    const toolBudget = spec.limits?.tpm ? Math.max(2500, Math.floor(spec.limits.tpm * 0.35)) : undefined;
    const picked = selectTools(mode, toolBudget);
    const tools = picked.tools.filter((t) => t.name !== "spawn_agent");
    const llmTools = toLLMTools(tools, picked.lean);
    const messages: Message[] = [{ id: uid("m_"), role: "user", blocks: [{ type: "text", text: opts.prompt }], createdAt: Date.now() }];
    const system = buildSystemPrompt({
      cwd: s.cwd,
      mode,
      effort: s.effort ?? "standard",
      model: spec,
      toolNames: tools.map((t) => t.name),
      isSubagent: true,
    });

    for (let step = 0; step < 30; step++) {
      if (this.ac.signal.aborted) return "Sub-agent cancelled.";
      await acquire(spec, estimateTokens(messages) + toolTokens(llmTools) + Math.ceil(system.length / 3.6), { signal: this.ac.signal });
      const assistant: Message = { id: uid("m_"), role: "assistant", blocks: [], createdAt: Date.now(), model: spec.id };
      let text = "";
      for await (const ev of provider.stream(
        { model: spec, system, messages, tools: llmTools, thinkingBudget: spec.supportsThinking ? EFFORT_BUDGET[s.effort ?? "standard"] : undefined },
        this.ac.signal,
      )) {
        if (ev.type === "text_delta") text += ev.text;
        else if (ev.type === "tool_call") assistant.blocks.push({ type: "tool_use", id: ev.id, name: ev.name, input: ev.input, signature: ev.signature });
        else if (ev.type === "usage") this.addUsage(ev.usage);
        else if (ev.type === "error") return `Sub-agent failed: ${ev.message}`;
      }
      if (text.trim()) assistant.blocks.unshift({ type: "text", text });
      if (!assistant.blocks.length) return text || "(sub-agent returned nothing)";
      messages.push(assistant);

      const calls = assistant.blocks.filter((b) => b.type === "tool_use") as any[];
      if (!calls.length) return text.trim() || "(sub-agent returned nothing)";

      const { blocks } = await this.runTools(calls, tools);
      messages.push({ id: uid("m_"), role: "user", blocks, createdAt: Date.now() });
    }
    return "Sub-agent hit its step limit without concluding.";
  }

  /* ---------------------------------------------------------------- */

  /** Summarise the middle of a long session so the tail keeps full fidelity. */
  private async maybeCompact() {
    const s = this.session;
    // Summarising is its own job: cheap and long-context, not whatever the
    // conversation happens to be using.
    const { spec, provider } = resolveModel(this.concreteModelId("summarise"));
    const used = estimateTokens(s.messages);
    const window = effectiveContext(spec, s);
    if (used < window * COMPACT_AT || s.messages.length < 12) return;

    this.emit({ type: "status", sessionId: s.id, state: "thinking", detail: "compacting context" });
    const keep = 8;
    const head = s.messages.slice(0, 1);
    const middle = s.messages.slice(1, -keep);
    const tail = s.messages.slice(-keep);
    if (!middle.length) return;

    const transcript = middle
      .map((m) => m.blocks.map((b) =>
        b.type === "text" ? `${m.role}: ${b.text}` :
        b.type === "tool_use" ? `${m.role} called ${b.name}(${JSON.stringify(b.input).slice(0, 400)})` :
        b.type === "tool_result" ? `result[${b.name}]: ${b.output.slice(0, 600)}` : "").join("\n"))
      .join("\n")
      .slice(-160_000);

    let summary = "";
    try {
      await acquire(spec, Math.ceil(transcript.length / 3.6), { signal: this.ac.signal });
      for await (const ev of provider.stream({
        model: spec,
        system: "You compress engineering session transcripts without losing anything load-bearing.",
        messages: [{
          id: uid("m_"), role: "user", createdAt: Date.now(),
          blocks: [{
            type: "text",
            text: `Summarise this session so another engineer can continue with no other context. Keep: the user's goal and constraints, every decision made and why, files created or modified (exact paths), commands run and their outcomes, bugs found and their fixes, and what is still unfinished. Drop chatter. Use terse bullets.\n\n---\n${transcript}`,
          }],
        }],
        tools: [],
        maxTokens: 3000,
      }, this.ac.signal)) {
        if (ev.type === "text_delta") summary += ev.text;
      }
    } catch {
      return; // compaction is best-effort
    }
    if (!summary.trim()) return;

    s.messages = [
      ...head,
      { id: uid("m_"), role: "user", createdAt: Date.now(), synthetic: true, blocks: [{ type: "text", text: `[Context compacted — summary of earlier work]\n\n${summary}` }] },
      ...tail,
    ];
    saveSession(s);
    this.emit({ type: "session", session: s });
    this.emit({ type: "notice", level: "info", message: `Context compacted (${used.toLocaleString()} tokens summarised).` });
  }
}
