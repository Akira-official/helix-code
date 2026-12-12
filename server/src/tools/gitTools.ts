import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { ToolDef } from "../types.js";

const run = promisify(execFile);

async function git(cwd: string, args: string[], maxBuffer = 8_000_000) {
  try {
    const { stdout, stderr } = await run("git", args, { cwd, maxBuffer, windowsHide: true });
    return { ok: true, out: (stdout || stderr || "").trimEnd() };
  } catch (err: any) {
    return { ok: false, out: `${err?.stdout ?? ""}${err?.stderr ?? err?.message ?? String(err)}`.trim() };
  }
}

export const gitStatus: ToolDef<{ untracked?: boolean }> = {
  name: "git_status",
  description: "Show the working tree state: current branch, staged, modified and untracked files, and how far ahead/behind the remote.",
  parameters: { type: "object", properties: { untracked: { type: "boolean", description: "Include untracked files (default true)." } } },
  summarize: () => "git status",
  async run(input, ctx) {
    const branch = await git(ctx.cwd, ["rev-parse", "--abbrev-ref", "HEAD"]);
    if (!branch.ok) return { output: "Not a git repository.", isError: true };
    const status = await git(ctx.cwd, ["status", "--porcelain=v1", "--branch", input.untracked === false ? "--untracked-files=no" : "--untracked-files=all"]);
    const stat = await git(ctx.cwd, ["diff", "--stat", "HEAD"]);
    const lines = status.out.split("\n");
    const head = lines[0] ?? "";
    const files = lines.slice(1).filter(Boolean);
    return {
      output: [
        `branch: ${branch.out}`,
        head.replace(/^## /, "tracking: "),
        files.length ? `\n${files.length} changed file(s):\n${files.slice(0, 200).join("\n")}` : "\nworking tree clean",
        stat.out ? `\n${stat.out}` : "",
      ].join("\n"),
      detail: { kind: "git", branch: branch.out, changed: files.length },
    };
  },
};

export const gitDiff: ToolDef<{ path?: string; staged?: boolean; base?: string; stat_only?: boolean }> = {
  name: "git_diff",
  description: "Show the actual diff of uncommitted work, a path, or a comparison against another ref. Read this before reviewing or committing.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Limit to one file or directory." },
      staged: { type: "boolean", description: "Show the staged diff instead of the unstaged one." },
      base: { type: "string", description: "Compare against a ref, e.g. main or HEAD~3." },
      stat_only: { type: "boolean", description: "Just the file/line summary." },
    },
  },
  summarize: (i) => `git diff${i.path ? ` ${i.path}` : ""}`,
  async run(input, ctx) {
    const args = ["diff", "--no-color"];
    if (input.stat_only) args.push("--stat");
    if (input.staged) args.push("--cached");
    if (input.base) args.push(input.base);
    if (input.path) args.push("--", input.path);
    const r = await git(ctx.cwd, args);
    const out = r.out || "(no differences)";
    return {
      output: out.length > 100_000 ? out.slice(0, 100_000) + "\n\n[diff truncated — narrow it with path or stat_only]" : out,
      detail: out.startsWith("diff ") ? { kind: "diff", path: input.path ?? "working tree", patch: out.slice(0, 60_000) } : { kind: "git" },
    };
  },
};

export const gitLog: ToolDef<{ count?: number; path?: string; author?: string; grep?: string }> = {
  name: "git_log",
  description: "Recent commit history, optionally for one path. Use it to learn why code looks the way it does before changing it.",
  parameters: {
    type: "object",
    properties: {
      count: { type: "number", description: "How many commits (default 15)." },
      path: { type: "string" },
      author: { type: "string" },
      grep: { type: "string", description: "Only commits whose message matches." },
    },
  },
  summarize: (i) => `git log${i.path ? ` ${i.path}` : ""}`,
  async run(input, ctx) {
    const args = ["log", `-n${Math.min(input.count ?? 15, 100)}`, "--date=short", "--pretty=format:%h  %ad  %an  %s"];
    if (input.author) args.push(`--author=${input.author}`);
    if (input.grep) args.push(`--grep=${input.grep}`);
    if (input.path) args.push("--", input.path);
    const r = await git(ctx.cwd, args);
    return { output: r.out || "(no commits)", isError: !r.ok, detail: { kind: "git" } };
  },
};

export const gitCommit: ToolDef<{ message: string; paths?: string[]; all?: boolean }> = {
  name: "git_commit",
  description: "Stage and commit. Only commit when the user asked for it.",
  guidance: "Write a real commit message: a short imperative subject line, then a blank line and the why if it is not obvious. Never use --no-verify.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      message: { type: "string" },
      paths: { type: "array", items: { type: "string" }, description: "Specific paths to stage. Omit with all:true to stage every tracked change." },
      all: { type: "boolean" },
    },
    required: ["message"],
  },
  summarize: (i) => `git commit -m "${i.message.split("\n")[0].slice(0, 60)}"`,
  async run(input, ctx) {
    if (input.paths?.length) {
      const add = await git(ctx.cwd, ["add", "--", ...input.paths]);
      if (!add.ok) return { output: add.out, isError: true };
    } else if (input.all) {
      const add = await git(ctx.cwd, ["add", "-A"]);
      if (!add.ok) return { output: add.out, isError: true };
    }
    const staged = await git(ctx.cwd, ["diff", "--cached", "--name-only"]);
    if (!staged.out.trim()) return { output: "Nothing staged — pass paths or all:true.", isError: true };
    const r = await git(ctx.cwd, ["commit", "-m", input.message]);
    return { output: r.out, isError: !r.ok, detail: { kind: "git", files: staged.out.split("\n").length } };
  },
};

export const gitBranch: ToolDef<{ action?: "list" | "create" | "switch"; name?: string; from?: string }> = {
  name: "git_branch",
  description: "List, create or switch branches.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "create", "switch"] },
      name: { type: "string" },
      from: { type: "string", description: "Base ref when creating." },
    },
  },
  summarize: (i) => `git branch ${i.action ?? "list"}${i.name ? ` ${i.name}` : ""}`,
  async run(input, ctx) {
    const action = input.action ?? "list";
    if (action === "list") {
      const r = await git(ctx.cwd, ["branch", "-vv", "--sort=-committerdate"]);
      return { output: r.out || "(no branches)", isError: !r.ok };
    }
    if (!input.name) return { output: "name is required.", isError: true };
    const args = action === "create" ? ["switch", "-c", input.name, ...(input.from ? [input.from] : [])] : ["switch", input.name];
    const r = await git(ctx.cwd, args);
    return { output: r.out || `on ${input.name}`, isError: !r.ok };
  },
};

export const gitRestore: ToolDef<{ paths: string[] }> = {
  name: "git_restore",
  description: "Throw away uncommitted changes to specific files, returning them to their last committed state. Destructive — only on request or to undo your own bad edit.",
  mutating: true,
  parameters: { type: "object", properties: { paths: { type: "array", items: { type: "string" } } }, required: ["paths"] },
  summarize: (i) => `git restore ${i.paths?.join(" ").slice(0, 60)}`,
  async run(input, ctx) {
    const r = await git(ctx.cwd, ["restore", "--source=HEAD", "--staged", "--worktree", "--", ...input.paths]);
    return { output: r.ok ? `Restored ${input.paths.join(", ")} to HEAD.` : r.out, isError: !r.ok };
  },
};

export const gitTools = [gitStatus, gitDiff, gitLog, gitCommit, gitBranch, gitRestore];
