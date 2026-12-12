import type { ModelSpec, ProviderKind } from "./types.js";

/**
 * Built-in catalog. This is a *starting point*, not a wall:
 * every provider can also be queried live (`listModels`) and users can
 * register any OpenAI-compatible endpoint with hand-written model specs.
 */
const m = (s: ModelSpec) => s;

export const CATALOG: ModelSpec[] = [
  /* ---------------- Anthropic ---------------- */
  m({
    id: "anthropic/claude-opus-5",
    label: "Claude Opus 5",
    provider: "anthropic",
    model: "claude-opus-5",
    contextWindow: 200_000,
    maxOutput: 64_000,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    pricing: { input: 5, output: 25, cacheRead: 0.5, cacheWrite: 6.25 },
    tags: ["frontier", "architect"],
  }),
  m({
    id: "anthropic/claude-sonnet-5",
    label: "Claude Sonnet 5",
    provider: "anthropic",
    model: "claude-sonnet-5",
    contextWindow: 200_000,
    maxOutput: 64_000,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    pricing: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 },
    tags: ["balanced", "default"],
  }),
  m({
    id: "anthropic/claude-haiku-4-5",
    label: "Claude Haiku 4.5",
    provider: "anthropic",
    model: "claude-haiku-4-5-20251001",
    contextWindow: 200_000,
    maxOutput: 32_000,
    supportsTools: true,
    supportsVision: true,
    pricing: { input: 1, output: 5 },
    tags: ["fast", "subagent"],
  }),

  /* ---------------- OpenAI ---------------- */
  m({
    id: "openai/gpt-5.1",
    label: "GPT-5.1",
    provider: "openai",
    model: "gpt-5.1",
    contextWindow: 400_000,
    maxOutput: 128_000,
    supportsTools: true,
    supportsVision: true,
    tags: ["frontier"],
  }),
  m({
    id: "openai/gpt-5-mini",
    label: "GPT-5 mini",
    provider: "openai",
    model: "gpt-5-mini",
    contextWindow: 400_000,
    maxOutput: 128_000,
    supportsTools: true,
    supportsVision: true,
    tags: ["fast"],
  }),

  /* ---------------- DeepSeek ---------------- */
  m({
    id: "deepseek/deepseek-chat",
    label: "DeepSeek V3",
    provider: "deepseek",
    model: "deepseek-chat",
    contextWindow: 128_000,
    maxOutput: 8_192,
    supportsTools: true,
    pricing: { input: 0.27, output: 1.1 },
    tags: ["cheap", "coder"],
  }),
  m({
    id: "deepseek/deepseek-reasoner",
    label: "DeepSeek R1",
    provider: "deepseek",
    model: "deepseek-reasoner",
    contextWindow: 128_000,
    maxOutput: 8_192,
    supportsTools: true,
    supportsThinking: true,
    pricing: { input: 0.55, output: 2.19 },
    tags: ["reasoning"],
  }),

  /* ---------------- Google Gemini + Gemma (free AI Studio tier) ----------------
     Model ids, context sizes and capabilities below were read from the live
     ListModels endpoint; the limits are the published free-tier ceilings and
     are enforced locally by util/rateLimit.ts. */
  m({
    id: "gemini/gemma-4-31b-it",
    label: "Gemma 4 31B",
    provider: "gemini",
    model: "gemma-4-31b-it",
    contextWindow: 262_144,
    maxOutput: 32_768,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    supportsAudio: true,
    limits: { rpm: 30, tpm: 16_000, rpd: 14_400 },
    tags: ["free", "vision", "audio", "workhorse"],
  }),
  m({
    id: "gemini/gemma-4-26b-a4b-it",
    label: "Gemma 4 26B A4B",
    provider: "gemini",
    model: "gemma-4-26b-a4b-it",
    contextWindow: 262_144,
    maxOutput: 32_768,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    limits: { rpm: 30, tpm: 16_000, rpd: 14_400 },
    tags: ["free", "fast"],
  }),
  m({
    id: "gemini/gemini-3.5-flash-lite",
    label: "Gemini 3.5 Flash Lite",
    provider: "gemini",
    model: "gemini-3.5-flash-lite",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    supportsAudio: true,
    limits: { rpm: 15, tpm: 250_000, rpd: 500 },
    tags: ["free", "long-context", "sparing"],
  }),
  m({
    id: "gemini/gemini-3.5-flash",
    label: "Gemini 3.5 Flash",
    provider: "gemini",
    model: "gemini-3.5-flash",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    supportsAudio: true,
    limits: { rpm: 10, tpm: 250_000, rpd: 250 },
    tags: ["frontier"],
  }),
  m({
    id: "gemini/gemini-3.1-pro-preview",
    label: "Gemini 3.1 Pro",
    provider: "gemini",
    model: "gemini-3.1-pro-preview",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    limits: { rpm: 5, tpm: 250_000, rpd: 100 },
    tags: ["frontier", "architect"],
  }),
  m({
    id: "gemini/gemini-2.5-flash",
    label: "Gemini 2.5 Flash",
    provider: "gemini",
    model: "gemini-2.5-flash",
    contextWindow: 1_048_576,
    maxOutput: 65_536,
    supportsTools: true,
    supportsThinking: true,
    supportsVision: true,
    supportsAudio: true,
    limits: { rpm: 10, tpm: 250_000, rpd: 250 },
    tags: ["stable"],
  }),

  /* ---------------- Live (voice) — bidiGenerateContent over WebSocket ---------------- */
  m({
    id: "gemini/gemini-3.1-flash-live-preview",
    label: "Gemini 3 Flash Live",
    provider: "gemini",
    model: "gemini-3.1-flash-live-preview",
    contextWindow: 131_072,
    maxOutput: 65_536,
    supportsTools: true,
    supportsVision: true,
    supportsAudio: true,
    live: true,
    limits: { tpm: 65_000 },
    tags: ["live", "voice", "free"],
  }),
  m({
    id: "gemini/gemini-2.5-flash-native-audio-latest",
    label: "Gemini 2.5 Native Audio Dialog",
    provider: "gemini",
    model: "gemini-2.5-flash-native-audio-latest",
    contextWindow: 131_072,
    maxOutput: 8_192,
    supportsTools: true,
    supportsAudio: true,
    live: true,
    limits: { tpm: 1_000_000 },
    tags: ["live", "voice", "free"],
  }),

  /* ---------------- NVIDIA NIM (OpenAI-compatible) ---------------- */
  m({
    id: "nvidia/qwen3-coder-480b",
    label: "Qwen3 Coder 480B (NVIDIA)",
    provider: "nvidia",
    model: "qwen/qwen3-coder-480b-a35b-instruct",
    contextWindow: 262_144,
    maxOutput: 16_384,
    supportsTools: true,
    tags: ["coder", "open-weights"],
  }),
  m({
    id: "nvidia/llama-3.3-70b",
    label: "Llama 3.3 70B (NVIDIA)",
    provider: "nvidia",
    model: "meta/llama-3.3-70b-instruct",
    contextWindow: 128_000,
    maxOutput: 8_192,
    supportsTools: true,
    tags: ["open-weights"],
  }),

  /* ---------------- OpenRouter ---------------- */
  m({
    id: "openrouter/auto",
    label: "OpenRouter Auto",
    provider: "openrouter",
    model: "openrouter/auto",
    contextWindow: 200_000,
    maxOutput: 32_000,
    supportsTools: true,
    tags: ["router"],
  }),

  /* ---------------- Ollama (local) ---------------- */
  m({
    id: "ollama/qwen2.5-coder",
    label: "Qwen2.5 Coder (local)",
    provider: "ollama",
    model: "qwen2.5-coder:14b",
    contextWindow: 32_768,
    maxOutput: 8_192,
    supportsTools: true,
    tags: ["local", "offline"],
  }),
];

export const DEFAULT_BASE_URL: Record<ProviderKind, string> = {
  anthropic: "https://api.anthropic.com",
  openai: "https://api.openai.com/v1",
  deepseek: "https://api.deepseek.com/v1",
  gemini: "https://generativelanguage.googleapis.com/v1beta",
  nvidia: "https://integrate.api.nvidia.com/v1",
  openrouter: "https://openrouter.ai/api/v1",
  ollama: "http://127.0.0.1:11434/v1",
  custom: "",
};

export const PROVIDER_LABEL: Record<ProviderKind, string> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  deepseek: "DeepSeek",
  gemini: "Google Gemini",
  nvidia: "NVIDIA NIM",
  openrouter: "OpenRouter",
  ollama: "Ollama (local)",
  custom: "Custom endpoint",
};

export const ENV_KEY: Record<ProviderKind, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  gemini: "GEMINI_API_KEY",
  nvidia: "NVIDIA_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
  ollama: "OLLAMA_API_KEY",
  custom: "",
};

export function estimateCost(spec: ModelSpec, u: { inputTokens: number; outputTokens: number; cacheReadTokens?: number; cacheWriteTokens?: number }): number | undefined {
  if (!spec.pricing) return undefined;
  const p = spec.pricing;
  const M = 1_000_000;
  return (
    (u.inputTokens * p.input) / M +
    (u.outputTokens * p.output) / M +
    ((u.cacheReadTokens ?? 0) * (p.cacheRead ?? p.input)) / M +
    ((u.cacheWriteTokens ?? 0) * (p.cacheWrite ?? p.input)) / M
  );
}
