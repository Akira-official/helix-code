import { useSyncExternalStore } from "react";
import { applyTheme, type Theme } from "../lib/theme";
import type {
  ClientCommand, ContentBlock, Effort, Message, ModelSpec, ProviderConfig, ServerEvent,
  SessionMeta, SessionState, TodoItem, Usage,
} from "../lib/protocol";

export type Status = "idle" | "thinking" | "streaming" | "tool" | "error";

export interface PermissionAsk {
  requestId: string;
  tool: string;
  summary: string;
  input: unknown;
}

export interface Notice {
  id: number;
  level: "info" | "warn" | "error";
  message: string;
  at: number;
}

export interface State {
  connected: boolean;
  cwd: string;
  models: ModelSpec[];
  providers: ProviderConfig[];
  sessions: SessionMeta[];
  session: SessionState | null;
  status: Status;
  statusDetail?: string;
  todos: TodoItem[];
  totals: Usage;
  /** live shell/stream output, keyed by tool_use id */
  toolStreams: Record<string, string>;
  permission: PermissionAsk | null;
  notices: Notice[];
  /** "ask" confirms everything, "auto" lets routine work through, "full" never asks. */
  autonomy: "ask" | "auto" | "full";
  /** How full this chat's working context is. */
  context: { used: number; limit: number } | null;
  checkpoints: { id: string; label: string; createdAt: number; files: unknown[]; restoredAt?: number }[];
}

const initial: State = {
  connected: false,
  cwd: "",
  models: [],
  providers: [],
  sessions: [],
  session: null,
  status: "idle",
  todos: [],
  totals: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
  toolStreams: {},
  permission: null,
  notices: [],
  autonomy: "auto",
  context: null,
  checkpoints: [],
};

let state = initial;
const listeners = new Set<() => void>();
let noticeSeq = 0;

/**
 * State updates apply immediately; subscribers are notified once per frame.
 *
 * A streaming turn produces 50–100 socket messages a second. Notifying React on
 * every one of them re-renders the whole thread per token for no visible gain —
 * the screen only refreshes 60 times a second anyway. Reads stay correct because
 * `state` is already updated when the flush runs.
 */
let flushQueued = false;

function flush() {
  flushQueued = false;
  for (const l of listeners) l();
}

function set(patch: Partial<State> | ((s: State) => Partial<State>)) {
  const next = typeof patch === "function" ? patch(state) : patch;
  state = { ...state, ...next };
  if (flushQueued) return;
  flushQueued = true;
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(flush);
  else queueMicrotask(flush);
}

export const getState = () => state;
export function useStore<T>(selector: (s: State) => T): T {
  return useSyncExternalStore(
    (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    () => selector(state),
  );
}

/* ------------------------------------------------------------------ */
/* Socket                                                              */
/* ------------------------------------------------------------------ */

let ws: WebSocket | null = null;
let backoff = 400;

export function connect() {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const url = import.meta.env.DEV ? `${proto}://${location.hostname}:7777/ws` : `${proto}://${location.host}/ws`;
  ws = new WebSocket(url);

  ws.onopen = () => {
    backoff = 400;
    set({ connected: true });
    void loadAutonomy();
  };
  ws.onclose = () => {
    set({ connected: false });
    setTimeout(connect, backoff);
    backoff = Math.min(backoff * 1.7, 6000);
  };
  ws.onmessage = (e) => {
    let ev: ServerEvent;
    try { ev = JSON.parse(e.data); } catch { return; }
    apply(ev);
  };
}

export function send(cmd: ClientCommand) {
  if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(cmd));
}

function notice(level: Notice["level"], message: string) {
  set((s) => ({ notices: [...s.notices.slice(-4), { id: ++noticeSeq, level, message, at: Date.now() }] }));
}

/** Surface a message in the toast stack from anywhere in the UI. */
export const pushNotice = (level: Notice["level"], message: string) => notice(level, message);

export function dismissNotice(id: number) {
  set((s) => ({ notices: s.notices.filter((n) => n.id !== id) }));
}

/** Mutate the open session immutably at the message level only — the block
 *  arrays churn on every token, so we keep those edits shallow and cheap. */
function patchMessage(messageId: string, fn: (m: Message) => Message) {
  set((s) => {
    if (!s.session) return {};
    const idx = s.session.messages.findIndex((m) => m.id === messageId);
    if (idx === -1) return {};
    const messages = s.session.messages.slice();
    messages[idx] = fn(messages[idx]);
    return { session: { ...s.session, messages } };
  });
}

function apply(ev: ServerEvent) {
  switch (ev.type) {
    case "hello":
      set({ sessions: ev.sessions, models: ev.models, providers: ev.providers, cwd: ev.cwd });
      if (!state.session) {
        if (ev.sessions.length) send({ type: "open_session", sessionId: ev.sessions[0].id });
        else send({ type: "new_session" });
      }
      break;

    case "session":
      set({ session: ev.session, todos: ev.session.todos ?? [], totals: ev.session.totals, toolStreams: {}, context: null });
      void loadCheckpoints(ev.session.id);
      break;

    case "session_list":
      set({ sessions: ev.sessions });
      break;

    case "message_start":
      set((s) => (s.session ? { session: { ...s.session, messages: [...s.session.messages, ev.message] } } : {}));
      break;

    case "block_start":
      patchMessage(ev.messageId, (m) => ({ ...m, blocks: [...m.blocks, ev.block] }));
      break;

    case "block_delta":
      patchMessage(ev.messageId, (m) => {
        const blocks = m.blocks.slice();
        const b = blocks[ev.index] as any;
        if (b && (b.type === "text" || b.type === "thinking")) blocks[ev.index] = { ...b, text: b.text + ev.text };
        return { ...m, blocks };
      });
      break;

    case "block_end":
      patchMessage(ev.messageId, (m) => {
        const blocks = m.blocks.slice();
        blocks[ev.index] = ev.block as ContentBlock;
        return { ...m, blocks };
      });
      break;

    case "message_end":
      set((s) => {
        if (!s.session) return {};
        const idx = s.session.messages.findIndex((m) => m.id === ev.message.id);
        const messages = s.session.messages.slice();
        if (idx === -1) messages.push(ev.message);
        else messages[idx] = ev.message;
        return { session: { ...s.session, messages } };
      });
      break;

    case "tool_progress":
      set((s) => ({
        toolStreams: { ...s.toolStreams, [ev.toolId]: ((s.toolStreams[ev.toolId] ?? "") + ev.chunk).slice(-8000) },
      }));
      break;

    case "todos":
      set({ todos: ev.todos });
      break;

    case "status":
      set({ status: ev.state, statusDetail: ev.detail });
      break;

    case "usage":
      set(ev.context ? { totals: ev.totals, context: ev.context } : { totals: ev.totals });
      break;

    case "permission_request":
      set({ permission: { requestId: ev.requestId, tool: ev.tool, summary: ev.summary, input: ev.input } });
      break;

    case "notice":
      notice(ev.level, ev.message);
      break;

    case "checkpoint":
      void loadCheckpoints(ev.sessionId);
      break;

    case "checkpoints":
      set({ checkpoints: ev.items });
      break;
  }
}

/** Autonomy lives on the server (it gates real side effects); mirror it here. */
export async function loadAutonomy() {
  try {
    const r = await fetch("/api/settings").then((x) => x.json());
    set({ autonomy: r.autonomy ?? (r.autoApprove ? "full" : "auto") });
    // The server is the source of truth across machines and browsers; the
    // localStorage copy exists only to get the first paint right.
    // A ?theme= override is deliberate and must survive the server round trip.
    if (r.theme && !new URLSearchParams(location.search).get("theme")) applyTheme(r.theme as Theme);
  } catch { /* the control stays optimistic until the next load */ }
}

const AUTONOMY_NOTE: Record<string, string> = {
  ask: "Every change will ask first.",
  auto: "Routine work runs; anything risky still asks.",
  full: "Nothing will ask. Best inside a repo you can revert.",
};

export async function setAutonomy(autonomy: "ask" | "auto" | "full") {
  const previous = state.autonomy;
  set({ autonomy });
  try {
    await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ autonomy, autoApprove: autonomy === "full" }),
    });
    notice("info", AUTONOMY_NOTE[autonomy]);
  } catch {
    set({ autonomy: previous });
  }
}

export async function loadCheckpoints(sessionId?: string) {
  try {
    const r = await fetch(`/api/checkpoints${sessionId ? `?session=${sessionId}` : ""}`).then((x) => x.json());
    set({ checkpoints: r.checkpoints ?? [] });
  } catch { /* panel simply stays empty */ }
}

/** Pull the current model list after provider changes. */
export async function refreshModels() {
  try {
    const r = await fetch("/api/models").then((x) => x.json());
    set({ models: r.models ?? [] });
  } catch { /* the socket will resync on reconnect */ }
}

/* ------------------------------------------------------------------ */
/* Commands the UI calls                                               */
/* ------------------------------------------------------------------ */

export const actions = {
  prompt(text: string) {
    const s = state.session;
    if (!s || !text.trim()) return;
    send({ type: "prompt", sessionId: s.id, text });
  },
  cancel() {
    if (state.session) send({ type: "cancel", sessionId: state.session.id });
  },
  newSession() {
    send({ type: "new_session", modelId: state.session?.modelId, mode: state.session?.mode });
  },
  open(id: string) {
    send({ type: "open_session", sessionId: id });
  },
  remove(id: string) {
    send({ type: "delete_session", sessionId: id });
  },
  setModel(modelId: string) {
    if (state.session) send({ type: "set_model", sessionId: state.session.id, modelId });
  },
  setMode(mode: SessionState["mode"]) {
    if (state.session) send({ type: "set_mode", sessionId: state.session.id, mode });
  },
  setEffort(effort: Effort) {
    if (state.session) send({ type: "set_effort", sessionId: state.session.id, effort });
  },
  setContextLimit(limit: number) {
    if (state.session) send({ type: "set_context_limit", sessionId: state.session.id, limit });
  },
  setCwd(cwd: string) {
    if (state.session) send({ type: "set_cwd", sessionId: state.session.id, cwd });
  },
  answerPermission(decision: "allow" | "allow_always" | "deny") {
    const p = state.permission;
    if (!p) return;
    send({ type: "permission_reply", requestId: p.requestId, decision });
    set({ permission: null });
  },
  rewind(messageId: string) {
    if (state.session) send({ type: "rewind", sessionId: state.session.id, messageId });
  },
  restoreCheckpoint(checkpointId: string) {
    if (state.session) send({ type: "restore_checkpoint", sessionId: state.session.id, checkpointId });
  },
};
