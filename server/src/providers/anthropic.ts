import type { LLMEvent, LLMRequest, Message, Provider, ProviderConfig } from "../types.js";
import { outputCap } from "../types.js";
import { assertOk, sseLines } from "../util/sse.js";
import { estimateCost } from "../models.js";

function toAnthropicMessages(messages: Message[]) {
  const out: any[] = [];
  for (const msg of messages) {
    const content: any[] = [];
    for (const b of msg.blocks) {
      if (b.type === "text") { if (b.text.trim()) content.push({ type: "text", text: b.text }); }
      else if (b.type === "image") content.push({ type: "image", source: { type: "base64", media_type: b.mediaType, data: b.data } });
      else if (b.type === "thinking" && b.signature) content.push({ type: "thinking", thinking: b.text, signature: b.signature });
      else if (b.type === "tool_use") content.push({ type: "tool_use", id: b.id, name: b.name, input: b.input ?? {} });
      else if (b.type === "tool_result")
        content.push({
          type: "tool_result",
          tool_use_id: b.id,
          content: [{ type: "text", text: b.output || "(no output)" }],
          is_error: b.isError || undefined,
        });
    }
    if (!content.length) continue;
    out.push({ role: msg.role, content });
  }
  return out;
}

export class AnthropicProvider implements Provider {
  kind = "anthropic" as const;
  constructor(private cfg: ProviderConfig) {}

  async *stream(req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMEvent> {
    const base = (this.cfg.baseUrl || "https://api.anthropic.com").replace(/\/$/, "");
    const body: any = {
      model: req.model.model,
      max_tokens: req.maxTokens ?? outputCap(req.model),
      stream: true,
      system: [{ type: "text", text: req.system, cache_control: { type: "ephemeral" } }],
      messages: toAnthropicMessages(req.messages),
      tools: req.tools.map((t, i) => ({
        name: t.name,
        description: t.description,
        input_schema: t.parameters,
        ...(i === req.tools.length - 1 ? { cache_control: { type: "ephemeral" } } : {}),
      })),
    };
    if (req.thinkingBudget && req.model.supportsThinking) {
      body.thinking = { type: "enabled", budget_tokens: req.thinkingBudget };
      body.max_tokens = Math.max(body.max_tokens, req.thinkingBudget + 4096);
    } else if (req.temperature != null) {
      body.temperature = req.temperature;
    }

    const res = await fetch(`${base}/v1/messages`, {
      method: "POST",
      signal,
      headers: {
        "content-type": "application/json",
        "x-api-key": this.cfg.apiKey || "",
        "anthropic-version": "2023-06-01",
        "anthropic-beta": "prompt-caching-2024-07-31",
      },
      body: JSON.stringify(body),
    });
    await assertOk(res);

    const blocks = new Map<number, { type: string; name?: string; id?: string; json: string }>();
    const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    let stopReason: any = "end_turn";

    for await (const { data } of sseLines(res, signal)) {
      if (data === "[DONE]") break;
      let ev: any;
      try { ev = JSON.parse(data); } catch { continue; }

      switch (ev.type) {
        case "message_start": {
          const u = ev.message?.usage ?? {};
          usage.inputTokens += u.input_tokens ?? 0;
          usage.cacheReadTokens += u.cache_read_input_tokens ?? 0;
          usage.cacheWriteTokens += u.cache_creation_input_tokens ?? 0;
          break;
        }
        case "content_block_start": {
          const cb = ev.content_block;
          blocks.set(ev.index, { type: cb.type, name: cb.name, id: cb.id, json: "" });
          break;
        }
        case "content_block_delta": {
          const d = ev.delta;
          const b = blocks.get(ev.index);
          if (d.type === "text_delta") yield { type: "text_delta", text: d.text };
          else if (d.type === "thinking_delta") yield { type: "thinking_delta", text: d.thinking };
          else if (d.type === "input_json_delta" && b) b.json += d.partial_json;
          break;
        }
        case "content_block_stop": {
          const b = blocks.get(ev.index);
          if (b?.type === "tool_use") {
            let input: unknown = {};
            try { input = b.json ? JSON.parse(b.json) : {}; } catch { input = { __raw: b.json }; }
            yield { type: "tool_call", id: b.id!, name: b.name!, input };
          }
          break;
        }
        case "message_delta": {
          usage.outputTokens += ev.usage?.output_tokens ?? 0;
          if (ev.delta?.stop_reason) stopReason = ev.delta.stop_reason === "tool_use" ? "tool_use" : ev.delta.stop_reason === "max_tokens" ? "max_tokens" : "end_turn";
          break;
        }
        case "error":
          yield { type: "error", message: ev.error?.message ?? "anthropic stream error" };
          return;
      }
    }

    yield { type: "usage", usage: { ...usage, costUsd: estimateCost(req.model, usage) } };
    yield { type: "done", stopReason };
  }

  async listModels() {
    const base = (this.cfg.baseUrl || "https://api.anthropic.com").replace(/\/$/, "");
    const res = await fetch(`${base}/v1/models?limit=100`, {
      headers: { "x-api-key": this.cfg.apiKey || "", "anthropic-version": "2023-06-01" },
    });
    await assertOk(res);
    const j: any = await res.json();
    return (j.data ?? []).map((mm: any) => ({
      id: `anthropic/${mm.id}`,
      label: mm.display_name || mm.id,
      provider: "anthropic" as const,
      model: mm.id,
      contextWindow: 200_000,
      maxOutput: 32_000,
      supportsTools: true,
      supportsVision: true,
    }));
  }
}
