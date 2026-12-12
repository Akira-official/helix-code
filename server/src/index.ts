import "./env.js";
import http from "node:http";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { WebSocketServer, type WebSocket } from "ws";
import type { ClientCommand, ServerEvent, SessionState, ProviderConfig } from "./types.js";
import { loadConfig, redactProviders, saveConfig } from "./store/config.js";
import { createSession, deleteSession, flushSessions, getSession, listSessions, saveSession } from "./store/sessions.js";
import { allModels, makeProvider, resolveModel } from "./providers/index.js";
import { AgentRunner } from "./agent/loop.js";
import { killAllBackground } from "./tools/shellTools.js";
import { closeAllBrowsers } from "./browser/session.js";
import { onTodos } from "./tools/taskTools.js";
import { BUILTIN_TOOLS, refreshMcpTools, allTools } from "./tools/index.js";
import { mcpStatus, readMcpConfig, writeMcpConfig, stopAllMcp } from "./tools/mcp.js";
import { readMemory } from "./tools/memoryTools.js";
import { deleteUserSkill, listSkills, setSkillEnabled, writeUserSkill } from "./skills/index.js";
import { installPlugin, listPlugins, removePlugin, setPluginEnabled } from "./plugins/index.js";
import { clearCooldown, cooldownReport, quotaReport } from "./util/rateLimit.js";
import { LiveSession } from "./live/session.js";
import {
  ensureBrowserSession, getBrowserSession, sendInput, setColorScheme, setViewport, startCast, stopCast, still,
  NO_PLAYWRIGHT, VIEWPORTS, type Viewport,
} from "./browser/session.js";
import { configPath, helixDir, uid } from "./store/paths.js";
import { listSites, stopAllSites } from "./browser/staticServer.js";
import { browserState, installBrowser, isInstalling } from "./browser/install.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.HELIX_PORT || 7777);
const WEB_DIST = path.resolve(__dirname, "../../web/dist");

/**
 * Where to open.
 *
 * A packaged build starts in its own installation directory, which is never
 * the project the user meant, so the last workspace is remembered. An explicit
 * HELIX_CWD always wins.
 */
let currentCwd = path.resolve(process.env.HELIX_CWD || loadConfig().lastCwd || process.cwd());
if (!fs.existsSync(currentCwd)) currentCwd = os.homedir();

const runners = new Map<string, AgentRunner>();
const clients = new Set<WebSocket>();
const pendingPermissions = new Map<string, (d: "allow" | "allow_always" | "deny") => void>();

function broadcast(ev: ServerEvent) {
  const data = JSON.stringify(ev);
  for (const ws of clients) if (ws.readyState === 1) ws.send(data);
}

onTodos((sessionId, todos) => broadcast({ type: "todos", sessionId, todos }));

/* ------------------------------------------------------------------ */
/* HTTP                                                                */
/* ------------------------------------------------------------------ */

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".woff2": "font/woff2", ".ico": "image/x-icon", ".map": "application/json",
};

const json = (res: http.ServerResponse, code: number, body: unknown) => {
  const s = JSON.stringify(body);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(s) });
  res.end(s);
};

async function readBody(req: http.IncomingMessage) {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"); } catch { return {}; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || "/", `http://${req.headers.host}`);
  res.setHeader("access-control-allow-origin", "*");
  res.setHeader("access-control-allow-headers", "content-type");
  if (req.method === "OPTIONS") { res.writeHead(204); return res.end(); }

  try {
    if (url.pathname === "/api/health")
      return json(res, 200, { ok: true, cwd: currentCwd, platform: os.platform(), tools: allTools().length });

    if (url.pathname === "/api/models") return json(res, 200, { models: allModels() });

    if (url.pathname === "/api/tools")
      return json(res, 200, {
        tools: allTools().map((t) => ({ name: t.name, description: t.description, mutating: Boolean(t.mutating) })),
        builtin: BUILTIN_TOOLS.length,
      });

    if (url.pathname === "/api/quota" && req.method === "GET")
      return json(res, 200, { ...quotaReport(), cooldowns: cooldownReport(), models: allModels().map((mm) => ({ id: mm.id, label: mm.label, limits: mm.limits, available: mm.available })) });

    if (url.pathname === "/api/quota" && req.method === "POST") {
      const { modelId } = await readBody(req);
      // A user who has just topped up should not have to wait out our guess.
      clearCooldown(String(modelId));
      return json(res, 200, { cooldowns: cooldownReport() });
    }

    if (url.pathname === "/api/plugins" && req.method === "GET")
      return json(res, 200, { plugins: listPlugins() });

    if (url.pathname === "/api/plugins" && req.method === "POST") {
      const b = await readBody(req);
      let result: { ok: boolean; message: string } = { ok: false, message: "Nothing to do." };
      if (b.install) result = installPlugin(String(b.install));
      else if (b.remove) result = removePlugin(String(b.remove));
      else if (b.toggle) { setPluginEnabled(String(b.toggle), Boolean(b.enabled)); result = { ok: true, message: `${b.toggle} ${b.enabled ? "enabled" : "disabled"}.` }; }
      // Skills and MCP servers both come from plugins, so reconnect after a change.
      const mcp = await refreshMcpTools();
      broadcast({ type: "notice", level: result.ok ? "info" : "error", message: result.message });
      return json(res, result.ok ? 200 : 400, { ...result, plugins: listPlugins(), tools: mcp.count });
    }

    if (url.pathname === "/api/skills" && req.method === "GET")
      return json(res, 200, {
        skills: listSkills(currentCwd).map(({ body, ...rest }) => ({ ...rest, size: body.length })),
      });

    if (url.pathname === "/api/skills" && req.method === "POST") {
      const b = await readBody(req);
      if (b.toggle) {
        setSkillEnabled(b.toggle, Boolean(b.enabled));
      } else if (b.remove) {
        deleteUserSkill(b.remove);
      } else if (b.name && b.body) {
        writeUserSkill(b.name, b.description ?? "", b.when ?? "", b.body);
      }
      return json(res, 200, { skills: listSkills(currentCwd).map(({ body, ...rest }) => ({ ...rest, size: body.length })) });
    }

    if (url.pathname === "/api/skill" && req.method === "GET") {
      const found = listSkills(currentCwd).find((sk) => sk.name === url.searchParams.get("name"));
      return found ? json(res, 200, found) : json(res, 404, { error: "no such skill" });
    }

    if (url.pathname === "/api/memory") return json(res, 200, { notes: readMemory(currentCwd) });

    if (url.pathname === "/api/checkpoints") {
      const { listCheckpoints } = await import("./store/checkpoints.js");
      return json(res, 200, { checkpoints: listCheckpoints(currentCwd, url.searchParams.get("session") ?? undefined) });
    }

    if (url.pathname === "/api/providers" && req.method === "GET")
      return json(res, 200, { providers: redactProviders(loadConfig().providers) });

    if (url.pathname === "/api/providers" && req.method === "POST") {
      const body = await readBody(req);
      const cur = loadConfig().providers;
      const next: ProviderConfig[] = (body.providers ?? []).map((p: ProviderConfig) => {
        const old = cur.find((c) => c.id === p.id);
        // A redacted key means "unchanged" — never write bullets to disk.
        const apiKey = !p.apiKey || p.apiKey.startsWith("••") ? old?.apiKey ?? "" : p.apiKey;
        return { ...old, ...p, apiKey };
      });
      saveConfig({ providers: next });
      broadcast({ type: "notice", level: "info", message: "Providers saved." });
      return json(res, 200, { providers: redactProviders(loadConfig().providers), models: allModels() });
    }

    if (url.pathname === "/api/providers/models" && req.method === "POST") {
      const { id } = await readBody(req);
      const cfg = loadConfig().providers.find((p) => p.id === id);
      if (!cfg) return json(res, 404, { error: "unknown provider" });
      const prov = makeProvider(cfg);
      if (!prov.listModels) return json(res, 200, { models: [] });
      try {
        const models = await prov.listModels();
        saveConfig({ providers: loadConfig().providers.map((p) => (p.id === id ? { ...p, models } : p)) });
        return json(res, 200, { models });
      } catch (err: any) {
        return json(res, 502, { error: err?.message ?? String(err) });
      }
    }

    /* ---- MCP ---- */
    if (url.pathname === "/api/mcp" && req.method === "GET")
      return json(res, 200, { servers: mcpStatus(), config: readMcpConfig() });

    if (url.pathname === "/api/mcp" && req.method === "POST") {
      const body = await readBody(req);
      writeMcpConfig({ servers: body.servers ?? {} });
      const r = await refreshMcpTools();
      broadcast({ type: "notice", level: "info", message: `MCP reloaded — ${r.count} tool(s) available.` });
      return json(res, 200, { servers: mcpStatus(), tools: r.count });
    }

    if (url.pathname === "/api/settings" && (req.method === "POST" || req.method === "GET")) {
      // Never let the browser write a providers array through this route — keys
      // travel redacted, and a round trip would overwrite real ones with bullets.
      if (req.method === "POST") {
        const { providers: _ignored, ...patch } = await readBody(req);
        // The key comes back redacted when the field was not retyped; writing
        // the bullets would destroy the real one.
        if (typeof patch.braveApiKey === "string" && patch.braveApiKey.startsWith("••")) delete patch.braveApiKey;
        saveConfig(patch);
      }
      const cfg = loadConfig();
      return json(res, 200, {
        autonomy: cfg.autonomy ?? "auto",
        autoApprove: cfg.autoApprove,
        allowedTools: cfg.allowedTools,
        allowedCommands: cfg.allowedCommands,
        defaultModelId: cfg.defaultModelId,
        defaultMode: cfg.defaultMode ?? "build",
        defaultEffort: cfg.defaultEffort ?? "standard",
        defaultContextLimit: cfg.defaultContextLimit ?? 1_000_000,
        browserViewport: cfg.browserViewport ?? "desktop",
        browserHeadful: Boolean(cfg.browserHeadful),
        braveApiKey: cfg.braveApiKey ? `••••••••${cfg.braveApiKey.slice(-4)}` : "",
        theme: cfg.theme ?? "system",
        configPath: configPath(),
      });
    }

    /* ---- environment: what is actually installed and running ---- */
    if (url.pathname === "/api/environment") {
      return json(res, 200, {
        cwd: currentCwd,
        platform: `${os.platform()} ${os.release()} (${os.arch()})`,
        node: process.version,
        uptimeSec: Math.round(process.uptime()),
        tools: allTools().length,
        builtinTools: BUILTIN_TOOLS.length,
        sessions: listSessions(currentCwd).length,
        browser: await browserState(),
        browserInstalling: isInstalling(),
        sites: listSites().map((site) => ({ dir: site.dir, url: site.url, hits: site.hits })),
        helixHome: helixDir(),
      });
    }

    /* ---- fetch Chromium for a machine that has none ---- */
    if (url.pathname === "/api/browser/install" && req.method === "POST") {
      const result = await installBrowser((line) =>
        broadcast({ type: "notice", level: "info", message: line.slice(0, 200) }),
      );
      broadcast({ type: "notice", level: result.ok ? "info" : "error", message: result.message });
      return json(res, result.ok ? 200 : 500, { ...result, browser: await browserState() });
    }

    /* ---- test a provider key without leaving Settings ---- */
    if (url.pathname === "/api/providers/test" && req.method === "POST") {
      const { id } = await readBody(req);
      const cfg = loadConfig().providers.find((pp) => pp.id === id);
      if (!cfg) return json(res, 404, { ok: false, error: "unknown provider" });
      if (!cfg.apiKey && cfg.kind !== "ollama") return json(res, 200, { ok: false, error: "No API key saved for this provider." });
      const prov = makeProvider(cfg);
      if (!prov.listModels) return json(res, 200, { ok: true, message: "No model listing to test against; the key is used as configured." });
      try {
        const models = await prov.listModels();
        return json(res, 200, { ok: true, message: `Connected — ${models.length} model(s) visible.` });
      } catch (err: any) {
        return json(res, 200, { ok: false, error: String(err?.message ?? err).slice(0, 300) });
      }
    }

    if (url.pathname === "/api/dir") {
      const dir = path.resolve(url.searchParams.get("path") || currentCwd);
      const entries = await fsp.readdir(dir, { withFileTypes: true });
      return json(res, 200, {
        path: dir,
        parent: path.dirname(dir),
        entries: entries
          .filter((e) => !e.name.startsWith(".") || e.name === ".env.example")
          .map((e) => ({ name: e.name, dir: e.isDirectory() }))
          .sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)),
      });
    }

    if (url.pathname === "/api/file") {
      const p = path.resolve(url.searchParams.get("path") || "");
      if (!p.startsWith(currentCwd)) return json(res, 403, { error: "outside workspace" });
      const stat = await fsp.stat(p);
      if (stat.size > 2_000_000) return json(res, 413, { error: "file too large" });
      return json(res, 200, { path: p, content: await fsp.readFile(p, "utf8") });
    }

    if (url.pathname === "/api/screenshot") {
      const p = path.resolve(url.searchParams.get("path") || "");
      if (!p.endsWith(".png") || !fs.existsSync(p)) return json(res, 404, { error: "not found" });
      const buf = await fsp.readFile(p);
      res.writeHead(200, { "content-type": "image/png", "cache-control": "max-age=3600" });
      return res.end(buf);
    }

    /* ---- static web app ---- */
    if (fs.existsSync(WEB_DIST)) {
      let file = path.join(WEB_DIST, url.pathname === "/" ? "index.html" : url.pathname.slice(1));
      if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(WEB_DIST, "index.html");
      const buf = await fsp.readFile(file);
      res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream" });
      return res.end(buf);
    }

    json(res, 404, { error: "not found — run `npm run dev` for the Vite dev server on :5173" });
  } catch (err: any) {
    json(res, 500, { error: err?.message ?? String(err) });
  }
});

/* ------------------------------------------------------------------ */
/* WebSockets: /ws for the app, /live for voice                        */
/* ------------------------------------------------------------------ */

const wssApp = new WebSocketServer({ noServer: true });
const wssLive = new WebSocketServer({ noServer: true });
const wssPreview = new WebSocketServer({ noServer: true });

server.on("upgrade", (req, socket, head) => {
  const { pathname } = new URL(req.url || "/", `http://${req.headers.host}`);
  if (pathname === "/ws") wssApp.handleUpgrade(req, socket, head, (ws) => wssApp.emit("connection", ws, req));
  else if (pathname === "/live") wssLive.handleUpgrade(req, socket, head, (ws) => wssLive.emit("connection", ws, req));
  else if (pathname === "/preview") wssPreview.handleUpgrade(req, socket, head, (ws) => wssPreview.emit("connection", ws, req));
  else socket.destroy();
});

function runnerFor(session: SessionState) {
  const existing = runners.get(session.id);
  if (existing) return existing;
  const r = new AgentRunner(session, {
    emit: (ev) => broadcast(ev),
    requestPermission: ({ tool, summary, input, risk, reason }) =>
      new Promise((resolve) => {
        const requestId = uid("p_");
        pendingPermissions.set(requestId, resolve);
        broadcast({ type: "permission_request", sessionId: session.id, requestId, tool, summary, input, risk: risk as any, reason });
        setTimeout(() => {
          if (pendingPermissions.delete(requestId)) resolve("deny");
        }, 5 * 60_000);
      }),
  });
  runners.set(session.id, r);
  return r;
}

const fmtK = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`);

function requireSession(id: string): SessionState {
  const s = getSession(currentCwd, id);
  if (!s) throw new Error(`Session ${id} not found.`);
  return s;
}

wssApp.on("connection", (ws) => {
  clients.add(ws);
  const cfg = loadConfig();
  ws.send(JSON.stringify({
    type: "hello",
    sessions: listSessions(currentCwd),
    models: allModels(),
    providers: redactProviders(cfg.providers),
    cwd: currentCwd,
  } satisfies ServerEvent));

  ws.on("message", async (raw) => {
    let cmd: ClientCommand;
    try { cmd = JSON.parse(raw.toString()); } catch { return; }
    try {
      switch (cmd.type) {
        case "new_session": {
          if (cmd.cwd) { currentCwd = path.resolve(cmd.cwd); saveConfig({ lastCwd: currentCwd }); }
          const blank = listSessions(currentCwd).find((m) => m.title === "New session");
          const existing = blank ? getSession(currentCwd, blank.id) : undefined;
          const s = existing && existing.messages.length === 0 ? existing : createSession(currentCwd, cmd.modelId, cmd.mode);
          if (existing === s) {
            if (cmd.modelId) s.modelId = cmd.modelId;
            if (cmd.mode) s.mode = cmd.mode;
            saveSession(s);
          }
          broadcast({ type: "session", session: s });
          broadcast({ type: "session_list", sessions: listSessions(currentCwd) });
          break;
        }
        case "open_session":
          ws.send(JSON.stringify({ type: "session", session: requireSession(cmd.sessionId) } satisfies ServerEvent));
          break;
        case "delete_session": {
          runners.get(cmd.sessionId)?.cancel();
          deleteSession(currentCwd, cmd.sessionId);
          runners.delete(cmd.sessionId);
          broadcast({ type: "session_list", sessions: listSessions(currentCwd) });
          break;
        }
        case "prompt": {
          const s = requireSession(cmd.sessionId);
          const runner = runnerFor(s);
          if (runner.busy) {
            // Do not make the user stop the agent to correct it.
            runner.steer(cmd.text);
            const guidance: any = {
              id: uid("m_"), role: "user", createdAt: Date.now(),
              blocks: [{ type: "text", text: cmd.text }],
            };
            broadcast({ type: "message_end", sessionId: s.id, message: guidance });
            break;
          }
          runner.run(cmd.text).then(() => broadcast({ type: "session_list", sessions: listSessions(currentCwd) }));
          break;
        }
        case "cancel":
          runners.get(cmd.sessionId)?.cancel();
          break;
        case "steer": {
          const runner = runners.get(cmd.sessionId);
          if (!runner?.busy) throw new Error("Nothing is running to steer.");
          runner.steer(cmd.text);
          break;
        }
        case "restore_checkpoint": {
          const s = requireSession(cmd.sessionId);
          const { restoreCheckpoint } = await import("./store/checkpoints.js");
          const r = restoreCheckpoint(s.cwd, cmd.checkpointId);
          broadcast({ type: "notice", level: r.ok ? "info" : "error", message: r.message });
          broadcast({ type: "checkpoints", sessionId: s.id, items: (await import("./store/checkpoints.js")).listCheckpoints(s.cwd, s.id) });
          break;
        }
        case "set_model": {
          const s = requireSession(cmd.sessionId);
          if (cmd.modelId !== "auto") resolveModel(cmd.modelId);
          s.modelId = cmd.modelId;
          saveSession(s);
          saveConfig({ defaultModelId: cmd.modelId });
          broadcast({ type: "session", session: s });
          break;
        }
        case "set_mode": {
          const s = requireSession(cmd.sessionId);
          s.mode = cmd.mode;
          saveSession(s);
          broadcast({ type: "session", session: s });
          break;
        }
        case "set_effort": {
          const s = requireSession(cmd.sessionId);
          s.effort = cmd.effort;
          saveSession(s);
          broadcast({ type: "session", session: s });
          break;
        }
        case "set_context_limit": {
          const s = requireSession(cmd.sessionId);
          const { spec } = resolveModel(s.modelId);
          const asked = Math.max(32_000, Math.floor(cmd.limit));
          s.contextLimit = asked;
          saveSession(s);
          broadcast({ type: "session", session: s });
          const real = Math.min(asked, spec.contextWindow);
          broadcast({
            type: "notice",
            level: "info",
            message:
              real < asked
                ? `Context set to ${fmtK(real)} — ${spec.label} cannot take more than that.`
                : `Context set to ${fmtK(real)} for this chat.`,
          });
          break;
        }
        case "set_cwd": {
          const next = path.resolve(cmd.cwd);
          if (!fs.existsSync(next)) throw new Error(`No such directory: ${next}`);
          currentCwd = next;
          saveConfig({ lastCwd: next });
          const s = getSession(currentCwd, cmd.sessionId);
          if (s) { s.cwd = next; saveSession(s); broadcast({ type: "session", session: s }); }
          broadcast({ type: "session_list", sessions: listSessions(currentCwd) });
          broadcast({ type: "notice", level: "info", message: `Workspace: ${next}` });
          break;
        }
        case "permission_reply": {
          const resolve = pendingPermissions.get(cmd.requestId);
          if (resolve) { pendingPermissions.delete(cmd.requestId); resolve(cmd.decision); }
          break;
        }
        case "rewind": {
          const s = requireSession(cmd.sessionId);
          const idx = s.messages.findIndex((m) => m.id === cmd.messageId);
          if (idx >= 0) {
            s.messages = s.messages.slice(0, idx);
            saveSession(s);
            broadcast({ type: "session", session: s });
          }
          break;
        }
        case "save_providers": {
          saveConfig({ providers: cmd.providers });
          broadcast({ type: "hello", sessions: listSessions(currentCwd), models: allModels(), providers: redactProviders(loadConfig().providers), cwd: currentCwd });
          break;
        }
      }
    } catch (err: any) {
      ws.send(JSON.stringify({ type: "notice", level: "error", message: err?.message ?? String(err) } satisfies ServerEvent));
    }
  });

  ws.on("close", () => clients.delete(ws));
});

/* ---- voice ---- */

wssLive.on("connection", (ws) => {
  let live: LiveSession | null = null;
  let sessionId = "";

  const send = (obj: unknown) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  const startAgent = (instruction: string) => {
    const s = sessionId ? getSession(currentCwd, sessionId) : undefined;
    if (!s) { live?.speak("I could not find an open session to work in."); return; }
    const runner = runnerFor(s);
    if (runner.busy) { live?.speak("I am still working on the previous task."); return; }
    send({ type: "delegated", instruction });
    runner.run(instruction).then(() => {
      const last = [...s.messages].reverse().find((m) => m.role === "assistant" && m.blocks.some((b) => b.type === "text"));
      const text = last?.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join(" ") ?? "Done.";
      live?.speak(text.slice(0, 2000));
      broadcast({ type: "session_list", sessions: listSessions(currentCwd) });
    });
  };

  ws.on("message", async (raw) => {
    let msg: any;
    try { msg = JSON.parse(raw.toString()); } catch { return; }

    try {
      if (msg.type === "start") {
        sessionId = msg.sessionId ?? "";
        live?.stop();
        live = new LiveSession({
          modelId: msg.modelId,
          voice: msg.voice,
          onEvent: (ev) => {
            if (ev.type === "delegate") startAgent(ev.instruction);
            send(ev);
          },
        });
        await live.start();
      } else if (msg.type === "audio" && live) {
        live.sendAudio(msg.data);
      } else if (msg.type === "audio_end" && live) {
        live.endAudioTurn();
      } else if (msg.type === "text" && live) {
        live.sendText(msg.text);
      } else if (msg.type === "stop") {
        live?.stop();
        live = null;
        send({ type: "closed" });
      }
    } catch (err: any) {
      send({ type: "error", message: err?.message ?? String(err) });
    }
  });

  ws.on("close", () => { live?.stop(); live = null; });
});

/* ---- preview: the in-app isolated browser ---- */

wssPreview.on("connection", (ws) => {
  let sessionId = "";
  let watcher: ((f: { data: string; url: string }) => void) | null = null;

  const send = (obj: unknown) => { if (ws.readyState === 1) ws.send(JSON.stringify(obj)); };

  const detach = async () => {
    const s = sessionId ? getBrowserSession(sessionId) : undefined;
    if (s && watcher) {
      s.watchers.delete(watcher);
      if (!s.watchers.size) await stopCast(s);
    }
    watcher = null;
  };

  const state = (s: any) => ({
    type: "state",
    url: s.page.url(),
    title: s.lastTitle,
    viewport: s.viewport,
    scheme: s.colorScheme,
    errors: s.console.filter((c: any) => c.type === "error").length,
    failed: s.requests.filter((r: any) => r.status >= 400 || r.error).length,
    requests: s.requests.length,
  });

  ws.on("message", async (raw) => {
    let m: any;
    try { m = JSON.parse(raw.toString()); } catch { return; }

    try {
      if (m.type === "attach") {
        sessionId = m.sessionId ?? "";
        const s = await ensureBrowserSession(sessionId, (m.viewport as Viewport) ?? "desktop");
        if (!s) return send({ type: "unavailable", message: NO_PLAYWRIGHT });

        await detach();
        watcher = (f) => send({ type: "frame", data: f.data, url: f.url });
        s.watchers.add(watcher);
        await startCast(s);

        // A page that is idle emits no repaints, so seed the panel with a still.
        const shot = await still(s);
        if (shot) send({ type: "frame", data: shot, url: s.page.url() });
        s.lastTitle = await s.page.title().catch(() => "");
        send({ ...state(s), size: VIEWPORTS[s.viewport] });
        return;
      }

      const s = getBrowserSession(sessionId);
      if (!s) return send({ type: "closed" });

      switch (m.type) {
        case "navigate": {
          const raw = String(m.url ?? "").trim();
          const url = /^(https?:|file:)/.test(raw) ? raw : `http://${raw}`;
          await s.page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 }).catch((e: any) =>
            send({ type: "error", message: String(e.message).split("\n")[0] }),
          );
          break;
        }
        case "back": await s.page.goBack({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
        case "forward": await s.page.goForward({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
        case "reload": await s.page.reload({ waitUntil: "domcontentloaded" }).catch(() => {}); break;
        case "viewport":
          await setViewport(s, m.viewport as Viewport);
          send({ ...state(s), size: VIEWPORTS[s.viewport] });
          break;
        case "input":
          await sendInput(s, m.event);
          // Let the page react before we report state back.
          await s.page.waitForTimeout(120);
          s.lastTitle = await s.page.title().catch(() => "");
          break;
        case "console":
          send({ type: "console", lines: s.console.slice(-120) });
          return;
        case "network":
          // Bodies stay on the server; the panel only needs the summary until
          // someone asks for one, and a 40kB body per row would flood the socket.
          send({
            type: "network",
            rows: s.requests.slice(-120).map(({ body, ...rest }: any) => ({ ...rest, hasBody: typeof body === "string" })),
          });
          return;
        case "body": {
          const hit = s.requests.find((r: any) => r.id === m.id);
          send({ type: "body", id: m.id, body: hit?.body ?? null, url: hit?.url ?? "" });
          return;
        }
        case "storage": {
          const data = await s.page
            .evaluate("(() => { const d = (st) => { const o = {}; for (let i = 0; i < st.length; i++) { const k = st.key(i); o[k] = String(st.getItem(k) ?? '').slice(0, 2000); } return o; }; return { local: d(localStorage), session: d(sessionStorage) }; })()")
            .catch(() => ({ local: {}, session: {} }));
          send({ type: "storage", ...data });
          return;
        }
        case "scheme":
          await setColorScheme(s, m.scheme === "dark" ? "dark" : "light");
          break;
        case "clear":
          s.console.length = 0;
          s.requests.length = 0;
          s.network.length = 0;
          break;
        case "detach": await detach(); return;
      }
      send({ ...state(s), size: VIEWPORTS[s.viewport] });
    } catch (err: any) {
      send({ type: "error", message: err?.message ?? String(err) });
    }
  });

  ws.on("close", () => { void detach(); });
});

/* ------------------------------------------------------------------ */

/**
 * Bind, stepping past a port someone else already holds.
 *
 * A desktop build must not fail to start because the user left a dev server
 * running, so the configured port is a preference rather than a requirement.
 */
async function listen(first: number, attempts = 20): Promise<number> {
  for (let i = 0; i < attempts; i++) {
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (err: NodeJS.ErrnoException) => { server.off("listening", onOk); reject(err); };
        const onOk = () => { server.off("error", onError); resolve(); };
        server.once("error", onError);
        server.once("listening", onOk);
        server.listen(first === 0 ? 0 : first + i, "127.0.0.1");
      });
      return (server.address() as { port: number }).port;
    } catch (err: any) {
      if (err?.code !== "EADDRINUSE") throw err;
    }
  }
  throw new Error(`No free port between ${first} and ${first + attempts}.`);
}

const boundPort = await listen(PORT);
{
  const cfg = loadConfig();
  const mcp = await refreshMcpTools();
  // The desktop shell forks this process and waits for the real port before it
  // opens a window; without this it would guess, and guess wrong on the day
  // 7777 was taken.
  process.send?.({ type: "ready", port: boundPort, url: `http://127.0.0.1:${boundPort}`, cwd: currentCwd });
  console.log([
    "",
    "  ┌────────────────────────────────────────────┐",
    "  │  HELIX  ·  code harness                    │",
    "  └────────────────────────────────────────────┘",
    `  workspace  ${currentCwd}`,
    `  api        http://127.0.0.1:${boundPort}`,
    fs.existsSync(WEB_DIST) ? `  ui         http://127.0.0.1:${boundPort}` : "  ui         http://127.0.0.1:5173  (vite dev)",
    `  providers  ${cfg.providers.filter((p) => p.enabled).map((p) => p.label).join(", ") || "none configured yet"}`,
    `  tools      ${BUILTIN_TOOLS.length} built-in${mcp.count ? ` + ${mcp.count} from MCP` : ""}`,
    "",
  ].join("\n"));
}

let shuttingDown = false;
for (const sig of ["SIGINT", "SIGTERM"] as const)
  process.on(sig, () => {
    if (shuttingDown) process.exit(0);
    shuttingDown = true;
    flushSessions();
    killAllBackground();
    closeAllBrowsers();
    stopAllSites();
    stopAllMcp();
    setTimeout(() => process.exit(0), 300);
  });
