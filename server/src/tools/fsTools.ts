import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import { createTwoFilesPatch } from "diff";
import type { ToolContext, ToolDef } from "../types.js";
import { recordOriginal } from "../store/checkpoints.js";

const MAX_READ_BYTES = 400_000;
const MAX_LINES = 2000;

export function resolveInside(cwd: string, p: string) {
  const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(cwd, p);
  const root = path.resolve(cwd);
  const rel = path.relative(root, abs);
  if (rel.startsWith("..") || path.isAbsolute(rel) && path.parse(rel).root !== "")
    throw new Error(`Refusing to touch "${p}" — it is outside the workspace (${root}).`);
  return abs;
}

export const rel = (cwd: string, abs: string) => path.relative(cwd, abs).replace(/\\/g, "/") || ".";

/** Files the agent has read this session — enforced before blind overwrites. */
const readLedger = new Map<string, Set<string>>();
const ledger = (s: string) => readLedger.get(s) ?? (readLedger.set(s, new Set()), readLedger.get(s)!);
export const markRead = (s: string, abs: string) => ledger(s).add(abs);
export const hasRead = (s: string, abs: string) => ledger(s).has(abs);

const IGNORE = ["**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/.next/**", "**/.helix/**", "**/coverage/**", "**/.venv/**", "**/__pycache__/**"];

function isBinary(buf: Buffer) {
  const n = Math.min(buf.length, 4096);
  for (let i = 0; i < n; i++) if (buf[i] === 0) return true;
  return false;
}

export const readFile: ToolDef<{ path: string; offset?: number; limit?: number }> = {
  name: "read_file",
  description: "Read a UTF-8 text file from the workspace with line numbers. Use before editing.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Path relative to the workspace root." },
      offset: { type: "number", description: "1-based first line to read." },
      limit: { type: "number", description: "How many lines to read (default 2000)." },
    },
    required: ["path"],
  },
  summarize: (i) => `Read ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    const stat = await fsp.stat(abs).catch(() => null);
    if (!stat) throw new Error(`File not found: ${input.path}`);
    if (stat.isDirectory()) throw new Error(`${input.path} is a directory — use list_dir.`);
    const buf = await fsp.readFile(abs);
    if (isBinary(buf)) return { output: `[binary file, ${stat.size} bytes]` };
    const text = buf.subarray(0, MAX_READ_BYTES).toString("utf8");
    const lines = text.split("\n");
    const start = Math.max(0, (input.offset ?? 1) - 1);
    const end = Math.min(lines.length, start + (input.limit ?? MAX_LINES));
    const body = lines.slice(start, end).map((l, i) => `${String(start + i + 1).padStart(5)}│${l}`).join("\n");
    markRead(ctx.sessionId, abs);
    const truncated = end < lines.length;
    return {
      output: body + (truncated ? `\n\n[truncated: showing ${end}/${lines.length} lines. Read again with offset=${end + 1}]` : ""),
      detail: { kind: "file", path: rel(ctx.cwd, abs), lines: lines.length, bytes: stat.size },
    };
  },
};

export const writeFile: ToolDef<{ path: string; content: string }> = {
  name: "write_file",
  description: "Create a file, or replace an existing file's entire contents. Read the file first if it already exists.",
  mutating: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  summarize: (i) => `Write ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    const existed = fs.existsSync(abs);
    recordOriginal(ctx.cwd, ctx.sessionId, abs);
    const before = existed ? await fsp.readFile(abs, "utf8") : "";
    if (existed && !hasRead(ctx.sessionId, abs))
      throw new Error(`${input.path} already exists and you have not read it in this session. Call read_file first so you do not destroy work.`);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.writeFile(abs, input.content, "utf8");
    markRead(ctx.sessionId, abs);
    const p = rel(ctx.cwd, abs);
    return {
      output: `${existed ? "Overwrote" : "Created"} ${p} (${input.content.split("\n").length} lines)`,
      detail: { kind: "diff", path: p, patch: createTwoFilesPatch(p, p, before, input.content, "", "", { context: 3 }) },
    };
  },
};

interface EditIn { path: string; old_string: string; new_string: string; replace_all?: boolean }

async function applyEdit(abs: string, e: EditIn) {
  const before = await fsp.readFile(abs, "utf8");
  if (e.old_string === e.new_string) throw new Error("old_string and new_string are identical.");
  const count = before.split(e.old_string).length - 1;
  if (count === 0) throw new Error(`old_string not found in ${path.basename(abs)}. Re-read the file — whitespace must match exactly.`);
  if (count > 1 && !e.replace_all)
    throw new Error(`old_string appears ${count} times. Add more surrounding context to make it unique, or pass replace_all: true.`);
  const after = e.replace_all ? before.split(e.old_string).join(e.new_string) : before.replace(e.old_string, e.new_string);
  await fsp.writeFile(abs, after, "utf8");
  return { before, after, count };
}

export const editFile: ToolDef<EditIn> = {
  name: "edit_file",
  description: "Replace an exact string in a file. Fails loudly if the match is missing or ambiguous.",
  guidance: "old_string must be copied verbatim from read_file output (without the line-number gutter) and must uniquely identify the spot.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      old_string: { type: "string", description: "Exact text to find, including indentation." },
      new_string: { type: "string", description: "Replacement text." },
      replace_all: { type: "boolean", description: "Replace every occurrence." },
    },
    required: ["path", "old_string", "new_string"],
  },
  summarize: (i) => `Edit ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    if (!fs.existsSync(abs)) throw new Error(`File not found: ${input.path}`);
    recordOriginal(ctx.cwd, ctx.sessionId, abs);
    if (!hasRead(ctx.sessionId, abs)) {
      await readFile.run({ path: input.path }, ctx); // auto-read so the model never stalls on ceremony
    }
    const { before, after, count } = await applyEdit(abs, input);
    const p = rel(ctx.cwd, abs);
    return {
      output: `Edited ${p} (${input.replace_all ? `${count} occurrences` : "1 occurrence"})`,
      detail: { kind: "diff", path: p, patch: createTwoFilesPatch(p, p, before, after, "", "", { context: 3 }) },
    };
  },
};

export const multiEdit: ToolDef<{ path: string; edits: EditIn[] }> = {
  name: "multi_edit",
  description: "Apply several exact-string edits to one file atomically, in order. All must succeed or none are written.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      edits: {
        type: "array",
        items: {
          type: "object",
          properties: {
            old_string: { type: "string" },
            new_string: { type: "string" },
            replace_all: { type: "boolean" },
          },
          required: ["old_string", "new_string"],
        },
      },
    },
    required: ["path", "edits"],
  },
  summarize: (i) => `Edit ${i.path} (${i.edits?.length ?? 0} changes)`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    recordOriginal(ctx.cwd, ctx.sessionId, abs);
    const before = await fsp.readFile(abs, "utf8");
    let cur = before;
    input.edits.forEach((e, i) => {
      const n = cur.split(e.old_string).length - 1;
      if (n === 0) throw new Error(`Edit #${i + 1}: old_string not found (nothing was written).`);
      if (n > 1 && !e.replace_all) throw new Error(`Edit #${i + 1}: ambiguous, ${n} matches (nothing was written).`);
      cur = e.replace_all ? cur.split(e.old_string).join(e.new_string) : cur.replace(e.old_string, e.new_string);
    });
    await fsp.writeFile(abs, cur, "utf8");
    markRead(ctx.sessionId, abs);
    const p = rel(ctx.cwd, abs);
    return {
      output: `Applied ${input.edits.length} edits to ${p}`,
      detail: { kind: "diff", path: p, patch: createTwoFilesPatch(p, p, before, cur, "", "", { context: 3 }) },
    };
  },
};

export const listDir: ToolDef<{ path?: string; depth?: number }> = {
  name: "list_dir",
  description: "List a directory as a tree (skips node_modules, .git, dist).",
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, depth: { type: "number", description: "Levels to descend, default 2." } },
  },
  summarize: (i) => `List ${i.path || "."}`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const depth = Math.min(input.depth ?? 2, 6);
    const lines: string[] = [];
    const skip = new Set(["node_modules", ".git", "dist", "build", ".next", ".helix", "coverage", ".venv"]);
    const walk = async (dir: string, prefix: string, level: number) => {
      if (level > depth) return;
      const entries = (await fsp.readdir(dir, { withFileTypes: true }))
        .filter((e) => !skip.has(e.name))
        .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name));
      for (const e of entries.slice(0, 300)) {
        const isDir = e.isDirectory();
        lines.push(`${prefix}${isDir ? "" : ""}${e.name}${isDir ? "/" : ""}`);
        if (isDir) await walk(path.join(dir, e.name), prefix + "  ", level + 1);
      }
    };
    await walk(root, "", 1);
    return { output: `${rel(ctx.cwd, root)}/\n${lines.join("\n") || "(empty)"}`, detail: { kind: "tree", path: rel(ctx.cwd, root), count: lines.length } };
  },
};

export const globTool: ToolDef<{ pattern: string; path?: string }> = {
  name: "glob",
  description: "Find files by glob pattern (e.g. src/**/*.tsx), newest first.",
  parameters: {
    type: "object",
    properties: { pattern: { type: "string" }, path: { type: "string" } },
    required: ["pattern"],
  },
  summarize: (i) => `Glob ${i.pattern}`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const files = await fg(input.pattern, { cwd: root, ignore: IGNORE, dot: false, onlyFiles: true, absolute: true });
    const withTime = await Promise.all(files.slice(0, 500).map(async (f) => ({ f, t: (await fsp.stat(f)).mtimeMs })));
    withTime.sort((a, b) => b.t - a.t);
    const out = withTime.map((x) => rel(ctx.cwd, x.f));
    return { output: out.length ? out.join("\n") : "No files matched.", detail: { kind: "list", count: out.length } };
  },
};

export const grepTool: ToolDef<{ pattern: string; path?: string; glob?: string; ignore_case?: boolean; context?: number }> = {
  name: "grep",
  description: "Regex search across the workspace. Returns file:line matches with optional context.",
  parameters: {
    type: "object",
    properties: {
      pattern: { type: "string", description: "JavaScript regular expression." },
      path: { type: "string" },
      glob: { type: "string", description: "Restrict to files matching this glob." },
      ignore_case: { type: "boolean" },
      context: { type: "number", description: "Lines of context around each hit." },
    },
    required: ["pattern"],
  },
  summarize: (i) => `Grep "${i.pattern}"`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const re = new RegExp(input.pattern, input.ignore_case ? "i" : "");
    const files = await fg(input.glob || "**/*", { cwd: root, ignore: IGNORE, onlyFiles: true, absolute: true });
    const ctxN = Math.min(input.context ?? 0, 5);
    const hits: string[] = [];
    let matched = 0;
    for (const f of files) {
      if (hits.length > 400) break;
      let buf: Buffer;
      try { buf = await fsp.readFile(f); } catch { continue; }
      if (buf.length > 2_000_000 || isBinary(buf)) continue;
      const lines = buf.toString("utf8").split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        matched++;
        const p = rel(ctx.cwd, f);
        if (ctxN) {
          const from = Math.max(0, i - ctxN), to = Math.min(lines.length, i + ctxN + 1);
          hits.push(`${p}:${i + 1}\n` + lines.slice(from, to).map((l, k) => `  ${from + k + 1}| ${l}`).join("\n"));
        } else hits.push(`${p}:${i + 1}: ${lines[i].trim().slice(0, 240)}`);
        if (hits.length > 400) break;
      }
    }
    return {
      output: hits.length ? `${matched} matches\n\n${hits.join("\n")}` : "No matches.",
      detail: { kind: "list", count: matched },
    };
  },
};

/**
 * The other half of write_file.
 *
 * Every model has an output ceiling, and a single 1,500-line page blows
 * straight through it — the call is truncated, never delivered, and the work is
 * lost. Writing the first section then appending the rest turns one impossible
 * call into four easy ones.
 */
export const appendFile: ToolDef<{ path: string; content: string }> = {
  name: "append_file",
  description: "Append text to the end of a file, creating it if it does not exist. Use this to build a large file in sections instead of losing one oversized write_file to the output limit.",
  guidance:
    "Aim for 250-400 lines per call. Keep going until the file is complete, then read_file it to check the sections joined up. Content is appended byte for byte — include the leading newline you want.",
  mutating: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, content: { type: "string" } },
    required: ["path", "content"],
  },
  summarize: (i) => `Append to ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    const existed = fs.existsSync(abs);
    recordOriginal(ctx.cwd, ctx.sessionId, abs);
    await fsp.mkdir(path.dirname(abs), { recursive: true });
    await fsp.appendFile(abs, input.content, "utf8");
    markRead(ctx.sessionId, abs);
    const total = (await fsp.readFile(abs, "utf8")).split("\n").length;
    const added = input.content.split("\n").length;
    const p = rel(ctx.cwd, abs);
    return {
      output: `${existed ? "Appended" : "Created"} ${p}: +${added} lines, ${total} lines total.`,
      detail: { kind: "append", path: p, added, total },
    };
  },
};

export const fsTools = [readFile, writeFile, appendFile, editFile, multiEdit, listDir, globTool, grepTool];
