import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { applyPatch, parsePatch, createTwoFilesPatch } from "diff";
import type { ToolDef } from "../types.js";
import { markRead, rel, resolveInside } from "./fsTools.js";
import { recordOriginal } from "../store/checkpoints.js";

/**
 * Second tier of filesystem work: batch reads, structural moves, and patch
 * application. Everything stays inside the workspace and reports a diff so the
 * Changes panel keeps a complete picture of what the agent did.
 */

export const readMany: ToolDef<{ paths: string[]; max_lines_each?: number }> = {
  name: "read_many",
  description: "Read several files in one call. Cheaper and faster than one read_file per file when you are orienting in a new area.",
  parameters: {
    type: "object",
    properties: {
      paths: { type: "array", items: { type: "string" } },
      max_lines_each: { type: "number", description: "Cap per file (default 400)." },
    },
    required: ["paths"],
  },
  summarize: (i) => `Read ${i.paths?.length ?? 0} files`,
  async run(input, ctx) {
    const cap = Math.min(input.max_lines_each ?? 400, 2000);
    const parts: string[] = [];
    for (const p of input.paths.slice(0, 40)) {
      try {
        const abs = resolveInside(ctx.cwd, p);
        const text = await fsp.readFile(abs, "utf8");
        const lines = text.split("\n");
        markRead(ctx.sessionId, abs);
        parts.push(
          `───── ${rel(ctx.cwd, abs)} (${lines.length} lines) ─────\n` +
            lines.slice(0, cap).map((l, i) => `${String(i + 1).padStart(4)}│${l}`).join("\n") +
            (lines.length > cap ? `\n… ${lines.length - cap} more lines` : ""),
        );
      } catch (err: any) {
        parts.push(`───── ${p} ─────\n[unreadable: ${err.message}]`);
      }
    }
    return { output: parts.join("\n\n"), detail: { kind: "list", count: input.paths.length } };
  },
};

export const moveFile: ToolDef<{ from: string; to: string }> = {
  name: "move_file",
  description: "Move or rename a file or directory, creating parent directories as needed.",
  mutating: true,
  parameters: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
  summarize: (i) => `Move ${i.from} → ${i.to}`,
  async run(input, ctx) {
    const from = resolveInside(ctx.cwd, input.from);
    const to = resolveInside(ctx.cwd, input.to);
    if (!fs.existsSync(from)) return { output: `No such path: ${input.from}`, isError: true };
    if (fs.existsSync(to)) return { output: `${input.to} already exists — delete it first if you mean to replace it.`, isError: true };
    recordOriginal(ctx.cwd, ctx.sessionId, from);
    recordOriginal(ctx.cwd, ctx.sessionId, to);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.rename(from, to);
    return { output: `Moved ${rel(ctx.cwd, from)} → ${rel(ctx.cwd, to)}`, detail: { kind: "fileop", from: input.from, to: input.to } };
  },
};

export const copyFile: ToolDef<{ from: string; to: string }> = {
  name: "copy_file",
  description: "Copy a file or directory tree.",
  mutating: true,
  parameters: { type: "object", properties: { from: { type: "string" }, to: { type: "string" } }, required: ["from", "to"] },
  summarize: (i) => `Copy ${i.from} → ${i.to}`,
  async run(input, ctx) {
    const from = resolveInside(ctx.cwd, input.from);
    const to = resolveInside(ctx.cwd, input.to);
    recordOriginal(ctx.cwd, ctx.sessionId, to);
    await fsp.mkdir(path.dirname(to), { recursive: true });
    await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false });
    return { output: `Copied ${rel(ctx.cwd, from)} → ${rel(ctx.cwd, to)}`, detail: { kind: "fileop" } };
  },
};

export const deleteFile: ToolDef<{ path: string; recursive?: boolean }> = {
  name: "delete_file",
  description: "Delete a file, or a directory with recursive:true. Irreversible outside git — prefer moving to a scratch location if unsure.",
  mutating: true,
  parameters: {
    type: "object",
    properties: { path: { type: "string" }, recursive: { type: "boolean" } },
    required: ["path"],
  },
  summarize: (i) => `Delete ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    const stat = await fsp.stat(abs).catch(() => null);
    if (!stat) return { output: `No such path: ${input.path}`, isError: true };
    if (stat.isDirectory() && !input.recursive)
      return { output: `${input.path} is a directory — pass recursive:true if you really mean it.`, isError: true };
    const preview = stat.isDirectory() ? `${(await fsp.readdir(abs)).length} entries` : `${stat.size} bytes`;
    recordOriginal(ctx.cwd, ctx.sessionId, abs);
    await fsp.rm(abs, { recursive: Boolean(input.recursive), force: false });
    return { output: `Deleted ${rel(ctx.cwd, abs)} (${preview})`, detail: { kind: "fileop" } };
  },
};

export const makeDir: ToolDef<{ path: string }> = {
  name: "make_dir",
  description: "Create a directory, including any missing parents.",
  mutating: true,
  parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  summarize: (i) => `mkdir ${i.path}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.path);
    await fsp.mkdir(abs, { recursive: true });
    return { output: `Created ${rel(ctx.cwd, abs)}/` };
  },
};

export const applyPatchTool: ToolDef<{ patch: string }> = {
  name: "apply_patch",
  description: "Apply a unified diff across one or more files. Use when you already have a patch; for a single targeted change edit_file is safer.",
  guidance: "The patch must use real workspace-relative paths in its ---/+++ headers and correct @@ hunk offsets. Any hunk that does not apply cleanly aborts the whole patch.",
  mutating: true,
  parameters: { type: "object", properties: { patch: { type: "string" } }, required: ["patch"] },
  summarize: () => "Apply patch",
  async run(input, ctx) {
    const files = parsePatch(input.patch);
    if (!files.length) return { output: "No hunks found in that patch.", isError: true };

    const staged: { abs: string; before: string; after: string; label: string }[] = [];
    for (const f of files) {
      const target = (f.newFileName ?? f.oldFileName ?? "").replace(/^[ab]\//, "");
      if (!target || target === "/dev/null") continue;
      const abs = resolveInside(ctx.cwd, target);
      const before = fs.existsSync(abs) ? await fsp.readFile(abs, "utf8") : "";
      const after = applyPatch(before, f);
      if (after === false)
        return { output: `Hunk did not apply to ${target}. Re-read the file and rebuild the patch against its current contents.`, isError: true };
      staged.push({ abs, before, after, label: target });
    }
    if (!staged.length) return { output: "Patch touched no files.", isError: true };

    for (const s of staged) {
      recordOriginal(ctx.cwd, ctx.sessionId, s.abs);
      await fsp.mkdir(path.dirname(s.abs), { recursive: true });
      await fsp.writeFile(s.abs, s.after, "utf8");
      markRead(ctx.sessionId, s.abs);
    }
    const combined = staged
      .map((s) => createTwoFilesPatch(s.label, s.label, s.before, s.after, "", "", { context: 3 }))
      .join("\n");
    return {
      output: `Applied patch to ${staged.length} file(s): ${staged.map((s) => s.label).join(", ")}`,
      detail: { kind: "diff", path: staged.map((s) => s.label).join(", "), patch: combined },
    };
  },
};

export const fileOpsTools = [readMany, moveFile, copyFile, deleteFile, makeDir, applyPatchTool];
