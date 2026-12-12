import { spawn, type ChildProcess } from "node:child_process";
import path from "node:path";
import type { ToolDef } from "../types.js";
import { helixDir, readJson, writeJson } from "../store/paths.js";
import { pluginMcpServers } from "../plugins/index.js";

/**
 * Model Context Protocol client (stdio transport).
 *
 * Any MCP server the user configures — filesystem, Postgres, Linear, Sentry,
 * Puppeteer, their own — becomes a first-class Helix tool named
 * `mcp__<server>__<tool>`. Servers are launched lazily and shut down with the
 * harness. A server that fails to start disables itself with a readable reason
 * instead of taking the session down with it.
 */

export interface McpServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  /** working directory — plugin servers run from the plugin folder */
  cwd?: string;
  enabled?: boolean;
  /** seconds to wait for the handshake before giving up */
  timeout?: number;
}

export interface McpFile {
  servers: Record<string, McpServerConfig>;
}

const configPath = () => path.join(helixDir(), "mcp.json");

export const readMcpConfig = (): McpFile => readJson<McpFile>(configPath(), { servers: {} });
export const writeMcpConfig = (f: McpFile) => writeJson(configPath(), f);

interface Pending {
  resolve: (v: any) => void;
  reject: (e: Error) => void;
  timer: NodeJS.Timeout;
}

class McpConnection {
  private child?: ChildProcess;
  private buf = "";
  private nextId = 1;
  private pending = new Map<number, Pending>();
  tools: { name: string; description?: string; inputSchema?: any }[] = [];
  status: "idle" | "starting" | "ready" | "failed" = "idle";
  error?: string;

  constructor(public name: string, private cfg: McpServerConfig) {}

  private send(method: string, params?: unknown, timeoutMs = 30_000): Promise<any> {
    const id = this.nextId++;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin?.writable) return reject(new Error(`MCP server "${this.name}" is not running`));
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP "${this.name}" did not answer ${method} within ${timeoutMs / 1000}s`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(payload);
    });
  }

  private notify(method: string, params?: unknown) {
    this.child?.stdin?.write(JSON.stringify({ jsonrpc: "2.0", method, params }) + "\n");
  }

  private onData = (chunk: Buffer) => {
    this.buf += chunk.toString();
    let i: number;
    while ((i = this.buf.indexOf("\n")) !== -1) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      let msg: any;
      try { msg = JSON.parse(line); } catch { continue; }
      if (msg.id != null && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!;
        this.pending.delete(msg.id);
        clearTimeout(p.timer);
        if (msg.error) p.reject(new Error(msg.error.message ?? JSON.stringify(msg.error)));
        else p.resolve(msg.result);
      }
    }
  };

  async start(): Promise<void> {
    if (this.status === "ready" || this.status === "starting") return;
    this.status = "starting";
    try {
      this.child = spawn(this.cfg.command, this.cfg.args ?? [], {
        stdio: ["pipe", "pipe", "pipe"],
        cwd: this.cfg.cwd,
        env: { ...process.env, ...(this.cfg.env ?? {}) },
        shell: process.platform === "win32",
        windowsHide: true,
      });
      this.child.stdout?.on("data", this.onData);
      this.child.stderr?.on("data", () => {}); // servers log freely on stderr
      this.child.on("exit", (code) => {
        this.status = "failed";
        this.error = `exited with code ${code}`;
        for (const [, p] of this.pending) { clearTimeout(p.timer); p.reject(new Error(this.error!)); }
        this.pending.clear();
      });

      const init = await this.send(
        "initialize",
        {
          protocolVersion: "2024-11-05",
          capabilities: { tools: {} },
          clientInfo: { name: "helix", version: "0.1.0" },
        },
        (this.cfg.timeout ?? 20) * 1000,
      );
      this.notify("notifications/initialized");
      const list = await this.send("tools/list", {});
      this.tools = list?.tools ?? [];
      this.status = "ready";
      void init;
    } catch (err: any) {
      this.status = "failed";
      this.error = err?.message ?? String(err);
      this.stop();
      throw err;
    }
  }

  call(tool: string, args: unknown) {
    return this.send("tools/call", { name: tool, arguments: args ?? {} }, 120_000);
  }

  stop() {
    try { this.child?.kill(); } catch { /* already gone */ }
    this.child = undefined;
    if (this.status !== "failed") this.status = "idle";
  }
}

const connections = new Map<string, McpConnection>();

/** The user's own servers plus everything enabled plugins contribute. */
export function allMcpServers(): Record<string, McpServerConfig> {
  return { ...pluginMcpServers(), ...readMcpConfig().servers };
}

export function mcpStatus() {
  return Object.entries(allMcpServers()).map(([name, s]) => {
    const c = connections.get(name);
    return {
      name,
      command: `${s.command} ${(s.args ?? []).join(" ")}`.trim(),
      enabled: s.enabled !== false,
      status: c?.status ?? "idle",
      tools: c?.tools.length ?? 0,
      error: c?.error,
    };
  });
}

/** Connect every enabled server and return them as Helix tools. */
export async function loadMcpTools(): Promise<ToolDef[]> {
  const out: ToolDef[] = [];

  for (const [name, server] of Object.entries(allMcpServers())) {
    if (server.enabled === false) continue;
    let conn = connections.get(name);
    if (!conn) {
      conn = new McpConnection(name, server);
      connections.set(name, conn);
    }
    if (conn.status !== "ready") {
      try { await conn.start(); } catch { continue; }
    }

    for (const t of conn.tools) {
      const toolName = `mcp__${name}__${t.name}`.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 64);
      out.push({
        name: toolName,
        description: `[${name}] ${t.description ?? t.name}`,
        parameters: t.inputSchema ?? { type: "object", properties: {} },
        mutating: true, // an external server's side effects are unknown to us
        summarize: () => `${name}: ${t.name}`,
        async run(input) {
          const res = await conn!.call(t.name, input);
          const parts: string[] = [];
          const images: { mediaType: string; data: string }[] = [];
          for (const c of res?.content ?? []) {
            if (c.type === "text") parts.push(c.text);
            else if (c.type === "image" && c.data) images.push({ mediaType: c.mimeType ?? "image/png", data: c.data });
            else if (c.type === "resource" && c.resource?.text) parts.push(c.resource.text);
            else parts.push(JSON.stringify(c).slice(0, 2000));
          }
          return {
            output: parts.join("\n") || (images.length ? `(${images.length} image(s) returned)` : "(no content)"),
            images: images.length ? images : undefined,
            isError: Boolean(res?.isError),
            detail: { kind: "mcp", server: name, tool: t.name },
          };
        },
      });
    }
  }
  return out;
}

export function stopAllMcp() {
  for (const c of connections.values()) c.stop();
  connections.clear();
}
