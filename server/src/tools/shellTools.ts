import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import os from "node:os";
import type { ToolDef } from "../types.js";
import { resolveInside } from "./fsTools.js";

const isWin = os.platform() === "win32";

export interface BgProc {
  id: string;
  command: string;
  child: ChildProcess;
  log: string[];
  startedAt: number;
  exitCode: number | null;
  port?: number;
  url?: string;
}

export const background = new Map<string, BgProc>();

function shellFor(pref?: string): { file: string; args: (cmd: string) => string[] } {
  if (!isWin || pref === "bash") return { file: "bash", args: (c) => ["-lc", c] };
  if (pref === "cmd") return { file: "cmd.exe", args: (c) => ["/d", "/s", "/c", c] };
  // PowerShell -Command exits 0 even when the program it ran failed, which would
  // let the agent "verify" a broken build. Forward the real exit code.
  return {
    file: "powershell.exe",
    args: (c) => [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$global:LASTEXITCODE = 0\n${c}\n$__code = $LASTEXITCODE\nif ($null -eq $__code) { $__code = 0 }\nif (-not $? -and $__code -eq 0) { $__code = 1 }\nexit $__code`,
    ],
  };
}

const BANNED = [
  /\brm\s+-rf\s+[\/~]\s*$/,
  /\bformat\s+[a-z]:/i,
  /Remove-Item\s+.*-Recurse.*\s+[cC]:\\?\s*$/,
  /\bmkfs\b/,
  /:\(\)\s*\{.*\}\s*;\s*:/, // fork bomb
  /\bshutdown\b/i,
];

export function screenCommand(cmd: string) {
  for (const re of BANNED) if (re.test(cmd)) throw new Error(`Refused: "${cmd}" looks destructive to the machine, not the project.`);
}

/**
 * Kill the whole tree, not just the shell we spawned.
 *
 * `npm run dev` is a shell that starts node that starts a bundler. Killing the
 * shell leaves the server holding the port, so the agent believes it stopped
 * something that is still running — and the next start fails on a busy port.
 */
export function killTree(child: ChildProcess) {
  const pid = child.pid;
  if (!pid) return;
  if (isWin) {
    try {
      spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    } catch { /* fall through to the plain kill below */ }
  } else {
    // Started detached, so the negative pid addresses the whole process group.
    try { process.kill(-pid, "SIGTERM"); } catch { /* group already gone */ }
  }
  try { child.kill(); } catch { /* already dead */ }
}

export const shell: ToolDef<{ command: string; timeout_ms?: number; shell?: string; cwd?: string; env?: Record<string, string> }> = {
  name: "shell",
  description: "Run a shell command in the workspace and stream its output. Use for builds, tests, installs, git, and CLIs.",
  guidance: isWin
    ? "This machine is Windows: the default shell is PowerShell. Pass shell:\"bash\" for POSIX syntax (git-bash is installed)."
    : "Default shell is bash.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      timeout_ms: { type: "number", description: "Default 120000, max 600000." },
      shell: { type: "string", enum: ["powershell", "bash", "cmd"] },
      cwd: { type: "string", description: "Subdirectory to run in." },
    },
    required: ["command"],
  },
  summarize: (i) => i.command.split("\n")[0].slice(0, 80),
  run(input, ctx) {
    screenCommand(input.command);
    const { file, args } = shellFor(input.shell);
    const timeout = Math.min(input.timeout_ms ?? 120_000, 600_000);
    return new Promise((resolve) => {
      const child = spawn(file, args(input.command), {
        cwd: resolveInside(ctx.cwd, input.cwd || "."),
        env: { ...process.env, FORCE_COLOR: "0", NO_COLOR: "1", CI: "1", ...(input.env ?? {}) },
        windowsHide: true,
      });
      let out = "";
      let killed = false;
      const push = (s: string) => {
        out += s;
        ctx.progress(s);
        if (out.length > 200_000) { out = out.slice(-200_000); }
      };
      child.stdout?.on("data", (d) => push(d.toString()));
      child.stderr?.on("data", (d) => push(d.toString()));
      const timer = setTimeout(() => { killed = true; child.kill("SIGKILL"); }, timeout);
      const abort = () => { killed = true; child.kill("SIGKILL"); };
      ctx.signal.addEventListener("abort", abort, { once: true });
      child.on("error", (err) => {
        clearTimeout(timer);
        resolve({ output: `Failed to start: ${err.message}`, isError: true });
      });
      child.on("close", (code) => {
        clearTimeout(timer);
        ctx.signal.removeEventListener("abort", abort);
        const head = killed ? `[killed after ${timeout}ms]\n` : "";
        resolve({
          output: `${head}${out.trim() || "(no output)"}\n\n[exit ${code}]`,
          isError: killed || (code ?? 0) !== 0,
          detail: { kind: "shell", command: input.command, exitCode: code, killed },
        });
      });
    });
  },
};

export const shellBackground: ToolDef<{ command: string; label?: string; port?: number; url?: string; cwd?: string; shell?: string; env?: Record<string, string> }> = {
  name: "shell_background",
  description: "Start a long-running process (dev server, watcher) and return immediately with a handle.",
  guidance: "Pass `cwd` when the server lives in a subdirectory — the command runs there rather than at the workspace root.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string" },
      label: { type: "string" },
      port: { type: "number", description: "Port it will listen on, if known." },
      url: { type: "string", description: "URL to open for review, if known." },
      cwd: { type: "string", description: "Subdirectory to run in." },
      shell: { type: "string", enum: ["powershell", "bash", "cmd"] },
      env: { type: "object", description: "Extra environment variables, e.g. { \"PORT\": \"4000\" }." },
    },
    required: ["command"],
  },
  summarize: (i) => `Start ${i.label || i.command.slice(0, 60)}`,
  async run(input, ctx) {
    screenCommand(input.command);
    const { file, args } = shellFor(input.shell);
    const id = `bg_${Math.random().toString(36).slice(2, 8)}`;
    const cwd = resolveInside(ctx.cwd, input.cwd || ".");
    const child = spawn(file, args(input.command), { cwd, env: { ...process.env, NO_COLOR: "1", ...(input.env ?? {}) }, windowsHide: true, detached: !isWin });
    const proc: BgProc = { id, command: input.command, child, log: [], startedAt: Date.now(), exitCode: null, port: input.port, url: input.url };
    const cap = (d: Buffer) => {
      const s = d.toString();
      proc.log.push(s);
      if (proc.log.length > 500) proc.log.shift();
      ctx.progress(s);
    };
    child.stdout?.on("data", cap);
    child.stderr?.on("data", cap);
    child.on("close", (c) => { proc.exitCode = c; });
    background.set(id, proc);
    await new Promise((r) => setTimeout(r, 1500));
    return {
      output: `Started ${id}: ${input.command}\n\nEarly output:\n${proc.log.join("").slice(-2000) || "(none yet)"}\n\nUse process_logs("${id}") to read more, process_stop("${id}") to stop.`,
      detail: { kind: "process", id, command: input.command, url: input.url },
    };
  },
};

export const processLogs: ToolDef<{ id: string; lines?: number; grep?: string }> = {
  name: "process_logs",
  description: "Read output from a background process started with shell_background.",
  parameters: {
    type: "object",
    properties: { id: { type: "string" }, lines: { type: "number" }, grep: { type: "string" } },
    required: ["id"],
  },
  summarize: (i) => `Logs ${i.id}`,
  async run(input) {
    const p = background.get(input.id);
    if (!p) return { output: `No such process: ${input.id}. Running: ${[...background.keys()].join(", ") || "none"}`, isError: true };
    let text = p.log.join("");
    if (input.grep) {
      const re = new RegExp(input.grep, "i");
      text = text.split("\n").filter((l) => re.test(l)).join("\n");
    }
    const lines = text.split("\n").slice(-(input.lines ?? 120)).join("\n");
    return { output: `[${input.id}] ${p.exitCode == null ? "running" : `exited ${p.exitCode}`}\n${lines || "(no output)"}` };
  },
};

export const processStop: ToolDef<{ id: string }> = {
  name: "process_stop",
  description: "Stop a background process.",
  mutating: true,
  parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  summarize: (i) => `Stop ${i.id}`,
  async run(input) {
    const p = background.get(input.id);
    if (!p) return { output: `No such process: ${input.id}`, isError: true };
    killTree(p.child);
    background.delete(input.id);
    // Give the OS a moment to release the port before the agent restarts it.
    await new Promise((r) => setTimeout(r, 250));
    return { output: `Stopped ${input.id} (${p.command.slice(0, 60)})` };
  },
};

export function killAllBackground() {
  for (const p of background.values()) killTree(p.child);
  background.clear();
}

export const shellTools = [shell, shellBackground, processLogs, processStop];
