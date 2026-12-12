import fs from "node:fs";
import path from "node:path";
import { ensureDir, projectDir, readJson, uid, writeJson } from "./paths.js";

/**
 * Checkpoints: an undo button for everything the agent touches.
 *
 * A checkpoint opens at the start of each turn. The first time a tool modifies
 * a file, the *original* bytes are recorded — once, cheaply, and only for files
 * that actually change. Restoring writes those bytes back, recreates anything
 * deleted, and removes anything created.
 *
 * This is deliberately not git: it works in folders that are not repositories,
 * it never touches the user's index or stash, and it survives a restart.
 */

export interface FileSnapshot {
  path: string;
  /** null means the file did not exist when the checkpoint opened */
  before: string | null;
}

export interface Checkpoint {
  id: string;
  sessionId: string;
  label: string;
  createdAt: number;
  files: FileSnapshot[];
  restoredAt?: number;
}

interface Store {
  checkpoints: Checkpoint[];
}

const MAX_KEPT = 40;
const MAX_FILE_BYTES = 4_000_000;

const fileFor = (cwd: string) => path.join(ensureDir(path.join(projectDir(cwd), "checkpoints")), "index.json");
const load = (cwd: string): Store => readJson<Store>(fileFor(cwd), { checkpoints: [] });
const save = (cwd: string, s: Store) => writeJson(fileFor(cwd), s);

/** The checkpoint currently accepting snapshots, per session. */
const open = new Map<string, Checkpoint>();

export function openCheckpoint(cwd: string, sessionId: string, label: string): Checkpoint {
  const cp: Checkpoint = { id: uid("cp_"), sessionId, label: label.slice(0, 120), createdAt: Date.now(), files: [] };
  open.set(sessionId, cp);
  return cp;
}

/**
 * Record a file's original contents before it is modified. Safe to call on
 * every write: the first call for a path wins, the rest are no-ops.
 */
export function recordOriginal(cwd: string, sessionId: string, absPath: string) {
  const cp = open.get(sessionId);
  if (!cp) return;

  const rel = path.relative(cwd, absPath).replace(/\\/g, "/");
  if (!rel || rel.startsWith("..")) return;
  if (cp.files.some((f) => f.path === rel)) return;

  let before: string | null = null;
  try {
    const stat = fs.statSync(absPath);
    if (stat.isDirectory()) return;
    if (stat.size > MAX_FILE_BYTES) return; // too big to hold; not worth the memory
    before = fs.readFileSync(absPath, "utf8");
  } catch {
    before = null; // being created
  }
  cp.files.push({ path: rel, before });
}

/** Close the open checkpoint, keeping it only if something actually changed. */
export function commitCheckpoint(cwd: string, sessionId: string): Checkpoint | null {
  const cp = open.get(sessionId);
  open.delete(sessionId);
  if (!cp || !cp.files.length) return null;

  const store = load(cwd);
  store.checkpoints.unshift(cp);
  store.checkpoints = store.checkpoints.slice(0, MAX_KEPT);
  save(cwd, store);
  return cp;
}

export function listCheckpoints(cwd: string, sessionId?: string): Checkpoint[] {
  const all = load(cwd).checkpoints;
  return (sessionId ? all.filter((c) => c.sessionId === sessionId) : all).map((c) => ({
    ...c,
    // The list is for browsing; contents stay on disk until a restore asks.
    files: c.files.map((f) => ({ path: f.path, before: null })),
  }));
}

export interface RestoreResult {
  ok: boolean;
  message: string;
  restored: string[];
  removed: string[];
  failed: string[];
}

export function restoreCheckpoint(cwd: string, id: string): RestoreResult {
  const store = load(cwd);
  const cp = store.checkpoints.find((c) => c.id === id);
  if (!cp) return { ok: false, message: `No checkpoint ${id}.`, restored: [], removed: [], failed: [] };

  const restored: string[] = [];
  const removed: string[] = [];
  const failed: string[] = [];

  for (const f of cp.files) {
    const abs = path.resolve(cwd, f.path);
    // Never write outside the workspace, whatever the stored path claims.
    if (!abs.startsWith(path.resolve(cwd))) { failed.push(f.path); continue; }
    try {
      if (f.before === null) {
        if (fs.existsSync(abs)) { fs.rmSync(abs, { force: true }); removed.push(f.path); }
      } else {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, f.before, "utf8");
        restored.push(f.path);
      }
    } catch {
      failed.push(f.path);
    }
  }

  cp.restoredAt = Date.now();
  save(cwd, store);

  return {
    ok: failed.length === 0,
    message:
      `Restored "${cp.label}": ${restored.length} file(s) put back` +
      (removed.length ? `, ${removed.length} created file(s) removed` : "") +
      (failed.length ? `, ${failed.length} failed` : "") + ".",
    restored,
    removed,
    failed,
  };
}

/** Files changed so far in the open checkpoint — used for live UI state. */
export function pendingChanges(sessionId: string): string[] {
  return open.get(sessionId)?.files.map((f) => f.path) ?? [];
}
