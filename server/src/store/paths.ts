import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import crypto from "node:crypto";

export const HOME = os.homedir();
/**
 * Resolved on every call, never captured at import time: a test that sets
 * HELIX_HOME after this module loads would otherwise write into the real
 * ~/.helix and quietly pollute the user's skills, memory and quota counters.
 */
export const helixDir = () => process.env.HELIX_HOME || path.join(HOME, ".helix");

export function ensureDir(dir: string) {
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function projectDir(cwd: string) {
  const hash = crypto.createHash("sha1").update(path.resolve(cwd).toLowerCase()).digest("hex").slice(0, 10);
  const name = path.basename(path.resolve(cwd)).replace(/[^a-zA-Z0-9._-]/g, "_");
  return ensureDir(path.join(helixDir(), "projects", `${name}-${hash}`));
}

export const configPath = () => path.join(ensureDir(helixDir()), "config.json");

export function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}

export function writeJson(file: string, data: unknown) {
  ensureDir(path.dirname(file));
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2), "utf8");
  fs.renameSync(tmp, file);
}

export function uid(prefix = "") {
  return prefix + crypto.randomBytes(9).toString("base64url");
}
