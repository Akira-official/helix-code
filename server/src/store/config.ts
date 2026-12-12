import type { AgentMode, Effort, ProviderConfig, ProviderKind } from "../types.js";
import { DEFAULT_CONTEXT_LIMIT } from "../types.js";
import { DEFAULT_BASE_URL, ENV_KEY, PROVIDER_LABEL } from "../models.js";
import { configPath, readJson, writeJson } from "./paths.js";

export interface HelixConfig {
  providers: ProviderConfig[];
  defaultModelId: string;
  /** tools the user has permanently allowed */
  allowedTools: string[];
  /** shell commands allowed without prompting, matched by prefix */
  allowedCommands: string[];
  /** "ask" = confirm everything, "auto" = routine work proceeds, "full" = never ask */
  autonomy: "ask" | "auto" | "full";
  /** kept for older configs; autonomy is authoritative */
  autoApprove: boolean;
  theme: "light" | "dark" | "system";

  /* Defaults a new session starts from, so the user sets them once. */
  defaultMode: AgentMode;
  defaultEffort: Effort;
  defaultContextLimit: number;

  /* Browser */
  browserViewport: "desktop" | "tablet" | "mobile";
  /** Show the Chromium window instead of running it headless. */
  browserHeadful: boolean;

  /* Search backend for web_search; falls back to a keyless scrape without it. */
  braveApiKey: string;

  /**
   * The workspace to reopen on launch. A packaged app starts in its own
   * install directory, which is never what the user meant.
   */
  lastCwd?: string;
}

const KINDS: ProviderKind[] = ["anthropic", "openai", "deepseek", "gemini", "nvidia", "openrouter", "ollama"];

function seed(): HelixConfig {
  return {
    providers: KINDS.map((kind) => ({
      kind,
      id: kind,
      label: PROVIDER_LABEL[kind],
      apiKey: process.env[ENV_KEY[kind]] || "",
      baseUrl: DEFAULT_BASE_URL[kind],
      enabled: kind === "ollama" ? true : Boolean(process.env[ENV_KEY[kind]]),
    })),
    defaultModelId: "gemini/gemma-4-31b-it",
    allowedTools: ["read_file", "list_dir", "glob", "grep", "todo_write", "think"],
    allowedCommands: ["git status", "git diff", "git log", "npm run typecheck", "npm test", "ls", "node -v"],
    autonomy: "auto",
    autoApprove: false,
    theme: "system",
    defaultMode: "build",
    defaultEffort: "standard",
    defaultContextLimit: DEFAULT_CONTEXT_LIMIT,
    browserViewport: "desktop",
    browserHeadful: false,
    braveApiKey: process.env.BRAVE_API_KEY ?? "",
  };
}

let cache: HelixConfig | null = null;

export function loadConfig(): HelixConfig {
  if (cache) return cache;
  const disk = readJson<Partial<HelixConfig>>(configPath(), {});
  const base = seed();
  const merged: HelixConfig = { ...base, ...disk } as HelixConfig;

  // Merge providers by id so new built-ins appear for existing installs,
  // while user-saved keys/urls win.
  const byId = new Map(base.providers.map((p) => [p.id, p]));
  for (const p of disk.providers ?? []) byId.set(p.id, { ...byId.get(p.id), ...p } as ProviderConfig);
  // env vars fill blanks but never overwrite an explicit saved key
  for (const p of byId.values()) {
    if (!p.apiKey && ENV_KEY[p.kind] && process.env[ENV_KEY[p.kind]]) {
      p.apiKey = process.env[ENV_KEY[p.kind]];
      p.enabled = true;
    }
    if (!p.baseUrl) p.baseUrl = DEFAULT_BASE_URL[p.kind];
  }
  merged.providers = [...byId.values()];
  // Migrate the old on/off switch to the graded policy.
  if (!merged.autonomy) merged.autonomy = merged.autoApprove ? "full" : "auto";

  cache = merged;
  return merged;
}

export function saveConfig(next: Partial<HelixConfig>) {
  const cur = loadConfig();
  cache = { ...cur, ...next };
  writeJson(configPath(), cache);
  return cache;
}

export function providerFor(kind: ProviderKind, id?: string): ProviderConfig | undefined {
  const cfg = loadConfig();
  return cfg.providers.find((p) => (id ? p.id === id : p.kind === kind));
}

/** Never ship secrets to the browser. */
export function redactProviders(providers: ProviderConfig[]): ProviderConfig[] {
  return providers.map((p) => ({
    ...p,
    apiKey: p.apiKey ? `••••••••${p.apiKey.slice(-4)}` : "",
  }));
}
