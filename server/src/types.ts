/**
 * Helix core protocol types.
 * These are shared, verbatim, with the web client (web/src/lib/protocol.ts).
 */

export type Role = "user" | "assistant";

export type ContentBlock =
  | { type: "text"; text: string }
  | { type: "thinking"; text: string; signature?: string }
  | {
      type: "tool_use";
      id: string;
      name: string;
      input: unknown;
      /** Gemini 3+ rejects a follow-up turn whose tool call lost its thought signature. */
      signature?: string;
    }
  | { type: "image"; mediaType: string; data: string; label?: string }
  | {
      type: "tool_result";
      id: string;
      name: string;
      output: string;
      isError?: boolean;
      /** Structured payload for rich rendering (diffs, file trees, screenshots). */
      detail?: unknown;
      durationMs?: number;
    };

export interface Message {
  id: string;
  role: Role;
  blocks: ContentBlock[];
  createdAt: number;
  /** Model that produced an assistant message. */
  model?: string;
  /**
   * A user-role message the harness wrote, not the person: an attached
   * screenshot, a truncation notice, a grounding correction. Anything that
   * reasons about "what the user last asked" must skip these.
   */
  synthetic?: boolean;
  usage?: Usage;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

/* ------------------------------------------------------------------ */
/* Providers                                                           */
/* ------------------------------------------------------------------ */

export type ProviderKind =
  | "anthropic"
  | "openai"
  | "deepseek"
  | "gemini"
  | "nvidia"
  | "openrouter"
  | "ollama"
  | "custom";

export interface ModelSpec {
  id: string;
  label: string;
  provider: ProviderKind;
  /** provider-native model id */
  model: string;
  contextWindow: number;
  maxOutput: number;
  supportsTools: boolean;
  supportsThinking?: boolean;
  supportsVision?: boolean;
  /** USD per 1M tokens */
  pricing?: { input: number; output: number; cacheRead?: number; cacheWrite?: number };
  tags?: string[];
  /** false when the provider has no key configured yet */
  available?: boolean;
  /** Free-tier ceilings, enforced locally so a session never dies on a 429. */
  limits?: { rpm?: number; tpm?: number; rpd?: number };
  /** Bidirectional live (voice) endpoint rather than a text endpoint. */
  live?: boolean;
  supportsAudio?: boolean;
}

/**
 * How many output tokens to ask a provider for.
 *
 * A hard 16k cap used to truncate any turn that wrote a real file, and the loop
 * then reported success on work that never reached disk. Take what the model
 * actually offers, floored so a small model still has room to finish a tool
 * call and ceilinged so one runaway turn cannot eat a whole free tier.
 */
export const outputCap = (m: ModelSpec) => Math.max(4_096, Math.min(m.maxOutput || 8_192, 32_000));

export interface ProviderConfig {
  kind: ProviderKind;
  /** unique key, e.g. "openrouter" or "custom:my-gateway" */
  id: string;
  label: string;
  apiKey?: string;
  baseUrl?: string;
  enabled: boolean;
  /** user-declared models for custom endpoints */
  models?: ModelSpec[];
}

export interface LLMTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>; // JSON Schema
}

export interface LLMRequest {
  model: ModelSpec;
  system: string;
  messages: Message[];
  tools: LLMTool[];
  temperature?: number;
  maxTokens?: number;
  /** extended thinking budget in tokens (providers that support it) */
  thinkingBudget?: number;
}

export type StopReason = "end_turn" | "tool_use" | "max_tokens" | "stop" | "error";

export type LLMEvent =
  | { type: "text_delta"; text: string }
  | { type: "thinking_delta"; text: string }
  | { type: "tool_call"; id: string; name: string; input: unknown; signature?: string }
  | { type: "usage"; usage: Usage }
  | { type: "done"; stopReason: StopReason }
  | { type: "error"; message: string; retryable?: boolean };

export interface Provider {
  kind: ProviderKind;
  stream(req: LLMRequest, signal: AbortSignal): AsyncGenerator<LLMEvent>;
  listModels?(): Promise<ModelSpec[]>;
}

/* ------------------------------------------------------------------ */
/* Tools                                                               */
/* ------------------------------------------------------------------ */

export interface ToolContext {
  cwd: string;
  sessionId: string;
  signal: AbortSignal;
  /** Streams partial progress back to the UI while the tool is still running. */
  progress(chunk: string): void;
  /** Ask the harness to run a nested agent. */
  spawn(opts: { prompt: string; model?: string; label: string; mode?: AgentMode }): Promise<string>;
  /** Run several nested agents at once and collect their answers in order. */
  spawnMany(jobs: { prompt: string; model?: string; label: string; mode?: AgentMode }[]): Promise<string[]>;
  /** One-shot question to another model, no tools. */
  consult(opts: { modelId: string; system: string; prompt: string }): Promise<string>;
  /** The model driving this session, for tools that need to know. */
  modelId: string;
  mode: AgentMode;
  log(line: string): void;
}

export interface ToolResultPayload {
  output: string;
  detail?: unknown;
  isError?: boolean;
  /** Images handed back to the model — screenshots, diagrams, design refs. */
  images?: { mediaType: string; data: string; label?: string }[];
}

export interface ToolDef<I = any> {
  name: string;
  /** One-line summary for the model. */
  description: string;
  /** Long-form guidance appended for the model. */
  guidance?: string;
  parameters: Record<string, unknown>;
  /** Runtime validation + coercion. Throw to reject. */
  validate?(input: unknown): I;
  /** true => requires user approval unless allow-listed, and hidden in read-only modes */
  mutating?: boolean;
  /** Hide from the model entirely unless the session is in one of these modes. */
  modes?: AgentMode[];
  /** Short human label shown in the UI card, e.g. "Read src/app.ts" */
  summarize?(input: I): string;
  run(input: I, ctx: ToolContext): Promise<ToolResultPayload>;
}

/* ------------------------------------------------------------------ */
/* Sessions                                                            */
/* ------------------------------------------------------------------ */

export type AgentMode = "build" | "plan" | "ask" | "review";

/** How hard the model is asked to think before it acts. */
export type Effort = "quick" | "standard" | "deep" | "max";

/**
 * How much conversation a session is allowed to accumulate before Helix
 * compacts the middle. This is the *working* window the user chooses; it is
 * always clamped to what the model can actually accept.
 */
export const CONTEXT_PRESETS = [128_000, 256_000, 512_000, 1_000_000] as const;
export const DEFAULT_CONTEXT_LIMIT = 1_000_000;

export const EFFORT_BUDGET: Record<Effort, number> = {
  quick: 0,
  standard: 4_000,
  deep: 12_000,
  max: 32_000,
};

export interface SessionMeta {
  id: string;
  title: string;
  cwd: string;
  modelId: string;
  mode: AgentMode;
  effort: Effort;
  /** Working context window for this chat, clamped to the model's own limit. */
  contextLimit: number;
  createdAt: number;
  updatedAt: number;
  totals: Usage;
  archived?: boolean;
}

export interface SessionState extends SessionMeta {
  messages: Message[];
  todos: TodoItem[];
}

export interface TodoItem {
  id: string;
  text: string;
  status: "pending" | "active" | "done" | "blocked";
  /** How the agent will know this step is genuinely finished. */
  acceptance?: string;
  /** What actually happened, filled in as the step completes or blocks. */
  note?: string;
}

/* ------------------------------------------------------------------ */
/* Wire protocol (server -> client)                                    */
/* ------------------------------------------------------------------ */

export type ServerEvent =
  | { type: "hello"; sessions: SessionMeta[]; models: ModelSpec[]; providers: ProviderConfig[]; cwd: string }
  | { type: "session"; session: SessionState }
  | { type: "session_list"; sessions: SessionMeta[] }
  | { type: "message_start"; sessionId: string; message: Message }
  | { type: "block_start"; sessionId: string; messageId: string; block: ContentBlock }
  | { type: "block_delta"; sessionId: string; messageId: string; index: number; text: string }
  | { type: "block_end"; sessionId: string; messageId: string; index: number; block: ContentBlock }
  | { type: "message_end"; sessionId: string; message: Message }
  | { type: "tool_progress"; sessionId: string; toolId: string; chunk: string }
  | { type: "todos"; sessionId: string; todos: TodoItem[] }
  | { type: "status"; sessionId: string; state: "idle" | "thinking" | "streaming" | "tool" | "error"; detail?: string }
  | { type: "usage"; sessionId: string; totals: Usage; context?: { used: number; limit: number } }
  | { type: "permission_request"; sessionId: string; requestId: string; tool: string; summary: string; input: unknown; risk?: "routine" | "notable" | "dangerous"; reason?: string }
  | { type: "notice"; level: "info" | "warn" | "error"; message: string }
  | { type: "diagnostics"; sessionId: string; items: Diagnostic[] }
  | { type: "checkpoint"; sessionId: string; id: string; label: string; files: number; createdAt: number }
  | { type: "checkpoints"; sessionId: string; items: { id: string; label: string; createdAt: number; files: unknown[]; restoredAt?: number }[] };

export interface Diagnostic {
  file: string;
  line?: number;
  column?: number;
  severity: "error" | "warning" | "info";
  message: string;
  source?: string;
}

export type ClientCommand =
  | { type: "prompt"; sessionId: string; text: string; attachments?: { path: string }[] }
  | { type: "cancel"; sessionId: string }
  | { type: "new_session"; cwd?: string; modelId?: string; mode?: AgentMode }
  | { type: "open_session"; sessionId: string }
  | { type: "delete_session"; sessionId: string }
  | { type: "set_model"; sessionId: string; modelId: string }
  | { type: "set_mode"; sessionId: string; mode: AgentMode }
  | { type: "set_effort"; sessionId: string; effort: Effort }
  | { type: "set_context_limit"; sessionId: string; limit: number }
  | { type: "set_cwd"; sessionId: string; cwd: string }
  | { type: "permission_reply"; requestId: string; decision: "allow" | "allow_always" | "deny" }
  | { type: "save_providers"; providers: ProviderConfig[] }
  | { type: "rewind"; sessionId: string; messageId: string }
  | { type: "steer"; sessionId: string; text: string }
  | { type: "restore_checkpoint"; sessionId: string; checkpointId: string };
