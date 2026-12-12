import type { LLMEvent, LLMRequest, Message, Provider, ProviderConfig, ProviderKind } from "../types.js";
import { outputCap } from "../types.js";
import { assertOk, sseLines } from "../util/sse.js";
import { estimateCost } from "../models.js";

/**
 * One implementation for every OpenAI-shaped API:
 * OpenAI, DeepSeek, NVIDIA NIM, OpenRouter, Ollama (/v1), Groq, Together,
 * vLLM, LM Studio, or any custom gateway the user pastes in.
 */
function toOpenAIMessages(system: string, messages: Message[]) {
  const out: any[] = [{ role: "system", content: system }];
  for (const msg of messages) {
    if (msg.role === "assistant") {
      const text = msg.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("");
      const calls = msg.blocks.filter((b) => b.type === "tool_use") as any[];
      const entry: any = { role: "assistant", content: text || null };
      if (calls.length)
        entry.tool_calls = calls.map((c) => ({
          id: c.id,
          type: "function",
          function: { name: c.name, arguments: JSON.stringify(c.input ?? {}) },
        }));
      if (entry.content || entry.tool_calls) out.push(entry);
    } else {
      const results = msg.blocks.filter((b) => b.type === "tool_result") as any[];
      for (const r of results) out.push({ role: "tool", tool_call_id: r.id, content: r.output || "(no output)" });
      const text = msg.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("");
      const images = msg.blocks.filter((b) => b.type === "image") as any[];
      if (images.length) {
        // Vision turns take the multipart content form.
        out.push({
          role: "user",
          content: [
            ...(text.trim() ? [{ type: "text", text }] : []),
            ...images.map((im) => ({ type: "image_url", image_url: { url: `data:${im.mediaType};base64,${im.data}` } })),
          ],
        });
      } else if (text.trim()) out.push({ role: "user", content: text });
    }
  }
  return out;
}

export class OpenAICompatProvider implements Provider {
  constructor(public kind: ProviderKind, private cfg: ProviderConfig) {}

  private headers() {
    const h: Record<string, string> = { "content-type": "application/json" };
    if (this.cfg.apiKey) h.authorization = `Bearer ${this.cfg.apiKey}`;
    if (this.kind === "openrouter") {
      h["HTTP-Referer"] = "https://helix.local";
      h["X-Title"] = "Helix Code Harness";
    }
    return h;
  }

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMEvent> {
    const base = (this.cfg.baseUrl || "").replace(/\/$/, "");
    const body: any = {
      model: req.model.model,
      messages: toOpenAIMessages(req.system, req.messages),
      stream: true,
      max_tokens: req.maxTokens ?? outputCap(req.model),
    };
    if (this.kind !== "ollama") body.stream_options = { include_usage: true };
    if (req.temperature != null) body.temperature = req.temperature;
    if (req.tools.length)
      body.tools = req.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));

    const res = await fetch(`${base}/chat/completions`, {
      method: "POST",
      signal,
      headers: this.headers(),
      body: JSON.stringify(body),
    });
    await assertOk(res);

    // index -> partial tool call
    const calls = new Map<number, { id: string; name: string; args: string }>();
    const usage = { inputTokens: 0, outputTokens: 0 };
    let stopReason: any = "end_turn";

    for await (const { data } of sseLines(res, signal)) {
      if (data === "[DONE]") break;
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }
      if (ev.error) { yield { type: "error", message: ev.error.message ?? String(ev.error) }; return; }

      if (ev.usage) {
        usage.inputTokens = ev.usage.prompt_tokens ?? usage.inputTokens;
        usage.outputTokens = ev.usage.completion_tokens ?? usage.outputTokens;
      }
      const choice = ev.choices?.[0];
      if (!choice) continue;
      const d = choice.delta ?? {};

      // DeepSeek R1 / NIM reasoning models expose chain-of-thought here.
      const reasoning = d.reasoning_content ?? d.reasoning;
      if (typeof reasoning === "string" && reasoning) yield { type: "thinking_delta", text: reasoning };
      if (typeof d.content === "string" && d.content) yield { type: "text_delta", text: d.content };

      for (const tc of d.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = calls.get(idx) ?? { id: tc.id ?? `call_${idx}`, name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name += tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        calls.set(idx, cur);
      }

      if (choice.finish_reason) {
        stopReason =
          choice.finish_reason === "tool_calls" ? "tool_use" :
          choice.finish_reason === "length" ? "max_tokens" : "end_turn";
      }
    }

    for (const c of calls.values()) {
      let input: unknown = {};
      try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = { __raw: c.args }; }
      yield { type: "tool_call", id: c.id, name: c.name, input };
      stopReason = "tool_use";
    }

    yield { type: "usage", usage: { ...usage, costUsd: estimateCost(req.model, usage) } };
    yield { type: "done", stopReason };
  }

  async listModels() {
    const base = (this.cfg.baseUrl || "").replace(/\/$/, "");
    const res = await fetch(`${base}/models`, { headers: this.headers() });
    await assertOk(res);
    const j: any = await res.json();
    const rows: any[] = j.data ?? j.models ?? [];
    return rows.map((r) => {
      const id = r.id ?? r.name;
      const ctx = r.context_length ?? r.context_window ?? 128_000;
      return {
        id: `${this.cfg.id}/${id}`,
        label: r.name && r.name !== id ? String(r.name) : id,
        provider: this.kind,
        model: id,
        contextWindow: ctx,
        maxOutput: Math.min(r.top_provider?.max_completion_tokens ?? 16_384, 32_768),
        supportsTools: true,
        pricing: r.pricing?.prompt
          ? { input: Number(r.pricing.prompt) * 1e6, output: Number(r.pricing.completion) * 1e6 }
          : undefined,
      };
    });
  }
}
