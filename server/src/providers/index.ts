import type { ModelSpec, Provider, ProviderConfig } from "../types.js";
import { loadConfig } from "../store/config.js";
import { CATALOG } from "../models.js";
import { AnthropicProvider } from "./anthropic.js";
import { OpenAICompatProvider } from "./openaiCompat.js";
import { GeminiProvider } from "./gemini.js";

export function makeProvider(cfg: ProviderConfig): Provider {
  switch (cfg.kind) {
    case "anthropic": return new AnthropicProvider(cfg);
    case "gemini": return new GeminiProvider(cfg);
    default: return new OpenAICompatProvider(cfg.kind, cfg);
  }
}

/** The whole catalog plus custom endpoints. Models whose provider has no key
 *  stay in the list, flagged unavailable, so the picker can explain itself. */
export function allModels(): ModelSpec[] {
  const cfg = loadConfig();
  const custom = cfg.providers.flatMap((p) => p.models ?? []);
  const usable = new Set(
    cfg.providers.filter((p) => p.enabled && (p.apiKey || p.kind === "ollama" || p.kind === "custom")).map((p) => p.kind),
  );
  const seen = new Set<string>();
  const models = [...CATALOG, ...custom]
    .filter((mm) => (seen.has(mm.id) ? false : (seen.add(mm.id), true)))
    .map((mm) => ({ ...mm, available: usable.has(mm.provider) }));

  // Auto is only meaningful when there is more than one model to choose between.
  const usableCount = models.filter((m) => m.available && !m.live).length;
  return usableCount > 1 ? [AUTO_SPEC, ...models] : models;
}

/** The routing pseudo-model, offered alongside the real ones. */
export const AUTO_SPEC: ModelSpec = {
  id: "auto",
  label: "Auto",
  provider: "custom",
  model: "auto",
  contextWindow: 1_000_000,
  maxOutput: 32_000,
  supportsTools: true,
  supportsVision: true,
  supportsThinking: true,
  tags: ["router"],
  available: true,
};

export function resolveModel(modelId: string): { spec: ModelSpec; provider: Provider; cfg: ProviderConfig } {
  const cfg = loadConfig();
  if (modelId === "auto")
    throw new Error("Auto is a routing setting, not a model — the agent picks one per turn.");
  const spec = allModels().find((mm) => mm.id === modelId) ?? CATALOG.find((mm) => mm.id === modelId);
  if (!spec) throw new Error(`Unknown model "${modelId}". Add it in Settings -> Providers.`);
  const pc =
    cfg.providers.find((p) => p.id === modelId.split("/")[0]) ??
    cfg.providers.find((p) => p.kind === spec.provider);
  if (!pc) throw new Error(`No provider configured for ${spec.provider}.`);
  if (!pc.apiKey && pc.kind !== "ollama" && pc.kind !== "custom")
    throw new Error(`${pc.label} has no API key. Add one in Settings -> Providers.`);
  return { spec, provider: makeProvider(pc), cfg: pc };
}
