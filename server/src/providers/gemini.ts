import type { LLMEvent, LLMRequest, Message, Provider, ProviderConfig } from "../types.js";
import { outputCap } from "../types.js";
import { assertOk, sseLines } from "../util/sse.js";

/**
 * Google Generative Language API — Gemini 2.5/3.x and the Gemma open models.
 * Works on a free AI Studio key.
 *
 * Two behaviours here are load-bearing and were confirmed against the live API:
 *
 *  1. Gemini 3.x issues a `thoughtSignature` for each function call and returns
 *     HTTP 400 on the next turn if it is not echoed back ("Function call is
 *     missing a thought_signature"). It does not always ride on the
 *     functionCall part — an empty text part immediately before the call is
 *     just as common — so any part carrying one claims the next call, and the
 *     signature is replayed verbatim from the tool_use block. If a history has
 *     already lost one, the request is retried with thinking off, which is the
 *     only configuration Gemini will accept it in.
 *  2. Function calls carry a model-issued `id` which must be echoed on the
 *     matching functionResponse, so we never invent our own.
 */

function toGeminiContents(messages: Message[]) {
  const contents: any[] = [];
  for (const msg of messages) {
    const parts: any[] = [];
    for (const b of msg.blocks) {
      if (b.type === "text") {
        if (b.text.trim()) parts.push({ text: b.text });
      } else if (b.type === "image") {
        parts.push({ inlineData: { mimeType: b.mediaType, data: b.data } });
      } else if (b.type === "tool_use") {
        parts.push({
          functionCall: { name: b.name, args: (b.input as any) ?? {}, id: b.id },
          ...(b.signature ? { thoughtSignature: b.signature } : {}),
        });
      } else if (b.type === "tool_result") {
        parts.push({
          functionResponse: {
            name: b.name,
            id: b.id,
            response: b.isError
              ? { error: b.output.slice(0, 60_000) }
              : { result: b.output.slice(0, 100_000) },
          },
        });
      }
    }
    if (!parts.length) continue;
    contents.push({ role: msg.role === "assistant" ? "model" : "user", parts });
  }
  return contents;
}

/** Gemini rejects several JSON-Schema keywords outright. */
function cleanSchema(s: any): any {
  if (Array.isArray(s)) return s.map(cleanSchema);
  if (!s || typeof s !== "object") return s;
  const out: any = {};
  for (const [k, v] of Object.entries(s)) {
    if (["additionalProperties", "$schema", "default", "examples", "const", "exclusiveMinimum", "exclusiveMaximum"].includes(k)) continue;
    out[k] = cleanSchema(v);
  }
  if (out.type === "object" && !out.properties) out.properties = {};
  return out;
}

export class GeminiProvider implements Provider {
  kind = "gemini" as const;
  constructor(private cfg: ProviderConfig) {}

  private base() {
    return (this.cfg.baseUrl || "https://generativelanguage.googleapis.com/v1beta").replace(/\/$/, "");
  }

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMEvent> {
    const url = `${this.base()}/models/${req.model.model}:streamGenerateContent?alt=sse&key=${encodeURIComponent(this.cfg.apiKey || "")}`;

    const body: any = {
      contents: toGeminiContents(req.messages),
      generationConfig: {
        maxOutputTokens: req.maxTokens ?? outputCap(req.model),
        ...(req.temperature != null ? { temperature: req.temperature } : {}),
      },
      // Safety filters would silently truncate code review of security-related
      // files; the harness is a developer tool operating on the user's machine.
      safetySettings: ["HARM_CATEGORY_HARASSMENT", "HARM_CATEGORY_HATE_SPEECH", "HARM_CATEGORY_SEXUALLY_EXPLICIT", "HARM_CATEGORY_DANGEROUS_CONTENT"].map(
        (category) => ({ category, threshold: "BLOCK_ONLY_HIGH" }),
      ),
    };

    // Gemma takes the system prompt as a leading user turn — it has no
    // systemInstruction field on some revisions — everything else uses the field.
    if (req.model.model.startsWith("gemma")) {
      body.contents.unshift(
        { role: "user", parts: [{ text: req.system }] },
        { role: "model", parts: [{ text: "Understood. I will follow those instructions exactly." }] },
      );
    } else {
      body.systemInstruction = { parts: [{ text: req.system }] };
    }

    if (req.model.supportsThinking) {
      // Gemma reasons out loud but rejects an explicit budget
      // ("Thinking budget is not supported for this model"), so only the
      // Gemini family gets one.
      const budgeted = !req.model.model.startsWith("gemma") && req.thinkingBudget;
      body.generationConfig.thinkingConfig = {
        includeThoughts: true,
        ...(budgeted ? { thinkingBudget: req.thinkingBudget } : {}),
      };
    }

    if (req.tools.length) {
      body.tools = [{
        functionDeclarations: req.tools.map((t) => ({
          name: t.name,
          description: t.description,
          parameters: cleanSchema(t.parameters),
        })),
      }];
    }

    const post = () =>
      fetch(url, { method: "POST", signal, headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

    let res = await post();
    if (!res.ok) {
      // Capabilities differ per model revision. Rather than maintaining a table
      // that goes stale, drop the offending option once and retry.
      const detail = await res.clone().text().catch(() => "");
      // A history missing a thought signature is rejected outright, and the
      // signature cannot be reconstructed — but Gemini only demands one while
      // it is thinking. Turning thinking off for this call makes the same
      // history acceptable, which costs some reasoning depth and saves the run.
      if (/thought_signature|thoughtSignature/i.test(detail)) {
        delete body.generationConfig.thinkingConfig;
        for (const c of body.contents) for (const part of c.parts ?? []) delete part.thoughtSignature;
        res = await post();
      } else if (/thinking|thought/i.test(detail) && body.generationConfig.thinkingConfig) {
        delete body.generationConfig.thinkingConfig;
        res = await post();
      } else if (/safety|safetySettings/i.test(detail) && body.safetySettings) {
        delete body.safetySettings;
        res = await post();
      }
    }
    await assertOk(res);

    let usage = { inputTokens: 0, outputTokens: 0 };
    let stopReason: any = "end_turn";
    let blocked: string | null = null;
    /** A signature seen on a preceding part, waiting for its function call. */
    let pendingSignature: string | undefined;

    for await (const { data } of sseLines(res, signal)) {
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev.error) { yield { type: "error", message: ev.error.message ?? "gemini error" }; return; }

      if (ev.usageMetadata) {
        usage = {
          inputTokens: ev.usageMetadata.promptTokenCount ?? 0,
          outputTokens: (ev.usageMetadata.candidatesTokenCount ?? 0) + (ev.usageMetadata.thoughtsTokenCount ?? 0),
        };
      }

      if (process.env.HELIX_DEBUG_STREAM) console.error("[gemini]", JSON.stringify(ev).slice(0, 600));
      const cand = ev.candidates?.[0];
      if (!cand) continue;
      if (cand.finishReason === "SAFETY" || cand.finishReason === "PROHIBITED_CONTENT") blocked = cand.finishReason;
      if (cand.finishReason === "MAX_TOKENS") stopReason = "max_tokens";

      for (const part of cand.content?.parts ?? []) {
        // The signature does not always ride on the functionCall. Gemini 3.x
        // frequently emits it on an empty text part immediately before the
        // call, and dropping it there means the *next* turn is rejected with
        // "Function call is missing a thought_signature" — which used to end
        // the run outright.
        if (part.thoughtSignature) pendingSignature = part.thoughtSignature;

        if (part.functionCall) {
          stopReason = "tool_use";
          yield {
            type: "tool_call",
            id: part.functionCall.id || `gm_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
            name: part.functionCall.name,
            input: part.functionCall.args ?? {},
            signature: part.thoughtSignature ?? pendingSignature,
          };
          pendingSignature = undefined;
        } else if (part.thought && part.text) {
          yield { type: "thinking_delta", text: part.text };
        } else if (part.text) {
          yield { type: "text_delta", text: part.text };
        }
      }
    }

    if (blocked) yield { type: "error", message: `Gemini stopped the response (${blocked}). Try rephrasing, or switch model.` };
    yield { type: "usage", usage };
    yield { type: "done", stopReason };
  }

  async listModels() {
    const res = await fetch(`${this.base()}/models?key=${encodeURIComponent(this.cfg.apiKey || "")}&pageSize=200`);
    await assertOk(res);
    const j: any = await res.json();
    return (j.models ?? [])
      .filter((mm: any) => (mm.supportedGenerationMethods ?? []).includes("generateContent"))
      .filter((mm: any) => !/embedding|aqa|tts|image-preview|robotics/.test(mm.name))
      .map((mm: any) => {
        const id = String(mm.name).replace(/^models\//, "");
        return {
          id: `gemini/${id}`,
          label: mm.displayName || id,
          provider: "gemini" as const,
          model: id,
          contextWindow: mm.inputTokenLimit ?? 1_000_000,
          maxOutput: mm.outputTokenLimit ?? 8192,
          supportsTools: true,
          supportsVision: true,
          supportsThinking: /gemini-[3-9]|2\.5|gemma-[4-9]/.test(id),
        };
      });
  }
}
