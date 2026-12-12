import fs from "node:fs";
import path from "node:path";
import type { ToolDef } from "../types.js";
import { ensureDir, projectDir } from "../store/paths.js";

/**
 * Durable project memory. Sessions are disposable; what the agent learned about
 * a codebase should not be. Notes live as plain markdown under
 * ~/.helix/projects/<project>/memory/ and a digest is injected into the system
 * prompt of every future session in the same workspace.
 */

export interface MemoryNote {
  key: string;
  kind: "architecture" | "convention" | "gotcha" | "decision" | "task" | "reference";
  text: string;
  updatedAt: number;
}

const dir = (cwd: string) => ensureDir(path.join(projectDir(cwd), "memory"));
const fileFor = (cwd: string, key: string) => path.join(dir(cwd), `${key.replace(/[^a-zA-Z0-9._-]/g, "-").slice(0, 60)}.md`);

export function readMemory(cwd: string): MemoryNote[] {
  try {
    return fs
      .readdirSync(dir(cwd))
      .filter((f) => f.endsWith(".md"))
      .map((f) => {
        const raw = fs.readFileSync(path.join(dir(cwd), f), "utf8");
        const kind = (/^kind:\s*(\w+)/m.exec(raw)?.[1] ?? "reference") as MemoryNote["kind"];
        return {
          key: f.replace(/\.md$/, ""),
          kind,
          text: raw.replace(/^---[\s\S]*?---\n/, "").trim(),
          updatedAt: fs.statSync(path.join(dir(cwd), f)).mtimeMs,
        };
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  } catch {
    return [];
  }
}

/** Compact digest for the system prompt — capped so memory can never eat the window. */
export function memoryDigest(cwd: string, limit = 4000): string {
  const notes = readMemory(cwd);
  if (!notes.length) return "";
  let out = "";
  for (const n of notes) {
    const entry = `- [${n.kind}] ${n.key}: ${n.text.replace(/\s+/g, " ").slice(0, 400)}\n`;
    if (out.length + entry.length > limit) break;
    out += entry;
  }
  return out;
}

export const memoryWrite: ToolDef<{ key: string; kind?: MemoryNote["kind"]; text: string }> = {
  name: "memory_write",
  description: "Save something about this project that will still matter next week — architecture, a convention, a gotcha, a decision and its reason.",
  guidance:
    "Write memory when you learn something the code does not state plainly: why a thing is built the way it is, a trap that cost you time, a convention the team follows, a decision the user made. Do not store transient task state, and do not duplicate what a file already says. One idea per key; writing an existing key replaces it.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      key: { type: "string", description: "Short kebab-case identifier, e.g. auth-token-refresh." },
      kind: { type: "string", enum: ["architecture", "convention", "gotcha", "decision", "task", "reference"] },
      text: { type: "string", description: "The note itself. Include the why." },
    },
    required: ["key", "text"],
  },
  summarize: (i) => `Remember "${i.key}"`,
  async run(input, ctx) {
    const f = fileFor(ctx.cwd, input.key);
    const existed = fs.existsSync(f);
    fs.writeFileSync(
      f,
      `---\nkind: ${input.kind ?? "reference"}\nupdated: ${new Date().toISOString()}\n---\n\n${input.text.trim()}\n`,
      "utf8",
    );
    return {
      output: `${existed ? "Updated" : "Saved"} memory "${input.key}". It will be in context for every future session in this workspace.`,
      detail: { kind: "memory", key: input.key, note: input.text.slice(0, 400) },
    };
  },
};

export const memoryRead: ToolDef<{ key?: string; search?: string }> = {
  name: "memory_read",
  description: "Read project memory in full — one note by key, notes matching a search, or the whole set.",
  parameters: {
    type: "object",
    properties: { key: { type: "string" }, search: { type: "string" } },
  },
  summarize: (i) => `Recall ${i.key || i.search || "everything"}`,
  async run(input, ctx) {
    let notes = readMemory(ctx.cwd);
    if (input.key) notes = notes.filter((n) => n.key === input.key);
    if (input.search) {
      const q = input.search.toLowerCase();
      notes = notes.filter((n) => (n.key + n.text).toLowerCase().includes(q));
    }
    if (!notes.length) return { output: "No matching memory yet." };
    return {
      output: notes.map((n) => `### ${n.key}  [${n.kind}]\n${n.text}`).join("\n\n"),
      detail: { kind: "memory", count: notes.length },
    };
  },
};

export const memoryForget: ToolDef<{ key: string }> = {
  name: "memory_forget",
  description: "Delete a memory note that turned out to be wrong or obsolete.",
  mutating: true,
  parameters: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
  summarize: (i) => `Forget "${i.key}"`,
  async run(input, ctx) {
    const f = fileFor(ctx.cwd, input.key);
    if (!fs.existsSync(f)) return { output: `No memory named "${input.key}".`, isError: true };
    fs.unlinkSync(f);
    return { output: `Forgot "${input.key}".` };
  },
};

export const memoryTools = [memoryWrite, memoryRead, memoryForget];
