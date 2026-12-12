import fs from "node:fs";
import path from "node:path";
import type { SessionMeta, SessionState, AgentMode } from "../types.js";
import { DEFAULT_CONTEXT_LIMIT } from "../types.js";
import { ensureDir, projectDir, readJson, uid, writeJson } from "./paths.js";
import { loadConfig } from "./config.js";
import { allModels } from "../providers/index.js";

const cache = new Map<string, SessionState>();

const dirFor = (cwd: string) => ensureDir(path.join(projectDir(cwd), "sessions"));
const fileFor = (cwd: string, id: string) => path.join(dirFor(cwd), `${id}.json`);

export function createSession(cwd: string, modelId?: string, mode?: AgentMode): SessionState {
  const now = Date.now();
  const cfg = loadConfig();
  const s: SessionState = {
    id: uid("s_"),
    title: "New session",
    cwd: path.resolve(cwd),
    modelId: modelId || pickDefaultModel(),
    mode: mode ?? cfg.defaultMode ?? "build",
    effort: cfg.defaultEffort ?? "standard",
    contextLimit: cfg.defaultContextLimit || DEFAULT_CONTEXT_LIMIT,
    createdAt: now,
    updatedAt: now,
    totals: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
    messages: [],
    todos: [],
  };
  cache.set(s.id, s);
  saveSession(s);
  return s;
}

/** The configured default if it is usable, otherwise the first model that is. */
function pickDefaultModel(): string {
  const cfg = loadConfig();
  const models = allModels();
  const preferred = models.find((mm) => mm.id === cfg.defaultModelId && mm.available !== false && !mm.live);
  if (preferred) return preferred.id;
  const usable = models.find((mm) => mm.available !== false && !mm.live && mm.supportsTools);
  return usable?.id ?? cfg.defaultModelId;
}

/**
 * Session writes are debounced.
 *
 * A turn calls saveSession several times, and with a million-token window the
 * transcript is megabytes — rewriting it per step made every tool call pay for
 * the whole history. The in-memory cache is authoritative between writes, and
 * flushSessions() forces everything to disk on shutdown.
 */
const pendingWrites = new Map<string, NodeJS.Timeout>();
const SAVE_DEBOUNCE_MS = 400;

export function saveSession(s: SessionState, immediate = false) {
  s.updatedAt = Date.now();
  cache.set(s.id, s);

  const write = () => {
    pendingWrites.delete(s.id);
    writeJson(fileFor(s.cwd, s.id), s);
  };

  if (immediate) {
    clearTimeout(pendingWrites.get(s.id));
    return write();
  }
  if (pendingWrites.has(s.id)) return;
  pendingWrites.set(s.id, setTimeout(write, SAVE_DEBOUNCE_MS));
}

/** Force every pending write to disk — on shutdown, or before reading a file. */
export function flushSessions() {
  for (const [id, timer] of pendingWrites) {
    clearTimeout(timer);
    pendingWrites.delete(id);
    const s = cache.get(id);
    if (s) writeJson(fileFor(s.cwd, s.id), s);
  }
}

export function getSession(cwd: string, id: string): SessionState | undefined {
  const hit = cache.get(id);
  if (hit) return hit;
  const f = fileFor(cwd, id);
  if (!fs.existsSync(f)) return undefined;
  const s = readJson<SessionState | null>(f, null);
  if (s) {
    s.effort ??= "standard";
    s.contextLimit ??= DEFAULT_CONTEXT_LIMIT;
    // A session saved against a model whose key has since gone away would fail
    // on its next turn; move it to something that actually runs.
    if (!allModels().some((mm) => mm.id === s.modelId && mm.available !== false)) s.modelId = pickDefaultModel();
    cache.set(id, s);
  }
  return s ?? undefined;
}

export function listSessions(cwd: string): SessionMeta[] {
  flushSessions();
  const dir = dirFor(cwd);
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => readJson<SessionState | null>(path.join(dir, f), null))
    .filter((s): s is SessionState => Boolean(s) && !s!.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 200)
    .map(({ messages, todos, ...meta }) => meta);
}

export function deleteSession(cwd: string, id: string) {
  cache.delete(id);
  const f = fileFor(cwd, id);
  if (fs.existsSync(f)) fs.unlinkSync(f);
}

/** First real sentence of the first prompt makes a better title than "New session". */
export function titleFrom(text: string) {
  const line = text.trim().split("\n").find((l) => l.trim().length > 0) ?? "Session";
  return line.replace(/\s+/g, " ").slice(0, 60) + (line.length > 60 ? "…" : "");
}
