import path from "node:path";
import type { ToolDef } from "../types.js";
import {
  NO_PLAYWRIGHT,
  ensureBrowserSession,
  getBrowserSession,
  setColorScheme,
  type BrowserSession,
  type ColorScheme,
} from "../browser/session.js";
import { listSites, serveDirectory, stopSite } from "../browser/staticServer.js";
import { resolveInside, rel } from "./fsTools.js";

/**
 * The devtools half of the browser.
 *
 * `browser_open` and `browser_act` drive the page; these read what the page is
 * actually doing — the requests it made and what came back, the state it kept,
 * where an element really is — which is what turns "it looks fine" into a
 * diagnosis. They exist because the failures that matter in a real app are
 * invisible in a screenshot: a 200 carrying the wrong JSON, a cart that never
 * reached localStorage, a click handler bound to an element that moved.
 */

const need = (ctx: { sessionId: string }): BrowserSession => {
  const s = getBrowserSession(ctx.sessionId);
  if (!s) throw new Error("No page open — call browser_open first.");
  return s;
};

const shortUrl = (u: string, n = 90) => (u.length > n ? `${u.slice(0, n - 1)}…` : u);
const kb = (n: number) => (n >= 1024 ? `${(n / 1024).toFixed(1)}kB` : `${n}B`);

/* ------------------------------------------------------------------ */
/* Serving what was built                                              */
/* ------------------------------------------------------------------ */

export const browserServe: ToolDef<{ dir?: string; spa?: boolean; stop?: boolean }> = {
  name: "browser_serve",
  description: "Serve a directory over http://127.0.0.1 and return its URL, so a static site can be opened properly instead of over file://.",
  guidance:
    "Use this for anything without its own dev server — a plain index.html, a built dist/ folder. Pages opened over file:// silently lose fetch, ES modules, localStorage and history, so a page 'verified' that way can still be broken for every real user. For a project that has its own dev server (Vite, Next), use shell_background instead. Pass spa: true when the app routes on the client and every unknown path should return index.html.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      dir: { type: "string", description: "Directory to serve, relative to the workspace. Defaults to the workspace root." },
      spa: { type: "boolean", description: "Serve index.html for unknown paths (client-side routing)." },
      stop: { type: "boolean", description: "Stop the server for this directory instead of starting one." },
    },
  },
  summarize: (i) => `${i.stop ? "Stop serving" : "Serve"} ${i.dir ?? "."}`,
  async run(input, ctx) {
    const abs = resolveInside(ctx.cwd, input.dir ?? ".");

    if (input.stop) {
      return { output: stopSite(abs) ? `Stopped serving ${rel(ctx.cwd, abs)}.` : `Nothing was serving ${rel(ctx.cwd, abs)}.` };
    }

    const site = await serveDirectory(abs, { spa: input.spa });
    const others = listSites().filter((s) => s.dir !== site.dir);
    return {
      output: [
        `Serving ${rel(ctx.cwd, abs)} at ${site.url}${site.spa ? " (SPA fallback on)" : ""}`,
        `Open it with browser_open("${site.url}").`,
        others.length ? `Also running: ${others.map((s) => `${path.basename(s.dir)} → ${s.url}`).join(", ")}` : "",
      ].filter(Boolean).join("\n"),
      detail: { kind: "serve", dir: rel(ctx.cwd, abs), url: site.url, port: site.port },
    };
  },
};

/* ------------------------------------------------------------------ */
/* Network                                                             */
/* ------------------------------------------------------------------ */

export const browserNetwork: ToolDef<{ filter?: string; status?: "all" | "failed" | "error"; body?: number; limit?: number }> = {
  name: "browser_network",
  description: "List every request the open page made — method, status, type, size, timing — and read back the response body of any one of them.",
  guidance:
    "The request that breaks a page is usually a 200 with the wrong payload, not a 404. List first, then pass body: <id> to read exactly what came back. Requests accumulate across navigations until the next browser_open.",
  parameters: {
    type: "object",
    properties: {
      filter: { type: "string", description: "Substring or regex matched against the URL." },
      status: { type: "string", enum: ["all", "failed", "error"], description: "failed = 4xx/5xx and network errors; error = network errors only." },
      body: { type: "number", description: "Request id from a previous listing: return that response's body." },
      limit: { type: "number", description: "How many rows to show (default 40, newest last)." },
    },
  },
  summarize: (i) => (i.body ? `Read response #${i.body}` : `Network${i.filter ? ` ~ ${i.filter}` : ""}`),
  async run(input, ctx) {
    const s = need(ctx);

    if (input.body != null) {
      const hit = s.requests.find((r) => r.id === input.body);
      if (!hit) return { output: `No request #${input.body}. List them first with browser_network.`, isError: true };
      if (hit.error) return { output: `#${hit.id} ${hit.method} ${hit.url}\nFailed before any response: ${hit.error}`, isError: true };
      if (hit.body == null)
        return {
          output: `#${hit.id} ${hit.status} ${hit.method} ${hit.url} (${hit.type || "unknown type"})\nNo body was captured — Helix only keeps text, JSON, JavaScript and XML responses.`,
        };
      return {
        output: `#${hit.id} ${hit.status} ${hit.method} ${hit.url}\ncontent-type: ${hit.type}  ·  ${kb(hit.bytes)}  ·  ${hit.ms}ms\n\n${hit.body}`,
        isError: hit.status >= 400,
      };
    }

    let rows = s.requests;
    if (input.filter) {
      let re: RegExp;
      try { re = new RegExp(input.filter, "i"); } catch { re = new RegExp(input.filter.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i"); }
      rows = rows.filter((r) => re.test(r.url));
    }
    if (input.status === "failed") rows = rows.filter((r) => r.status >= 400 || r.error);
    if (input.status === "error") rows = rows.filter((r) => Boolean(r.error));

    const limit = Math.min(input.limit ?? 40, 200);
    const shown = rows.slice(-limit);
    if (!shown.length) return { output: rows.length ? "No requests match." : "The page has made no requests yet." };

    const bad = shown.filter((r) => r.status >= 400 || r.error).length;
    const lines = shown.map((r) => {
      const code = r.error ? "ERR" : String(r.status);
      const tail = r.error ? `  ${r.error}` : `  ${r.type || "?"}  ${kb(r.bytes)}  ${r.ms}ms`;
      return `  #${String(r.id).padStart(3)}  ${code.padStart(3)}  ${r.method.padEnd(6)} ${shortUrl(r.url, 100)}${tail}`;
    });

    return {
      output: [
        `${shown.length} request(s)${rows.length > shown.length ? ` (of ${rows.length})` : ""}${bad ? `, ${bad} failed` : ", all succeeded"}`,
        ...lines,
        "\nPass body: <id> to read a response.",
      ].join("\n"),
      isError: bad > 0,
      detail: { kind: "network", total: rows.length, failed: bad },
    };
  },
};

/* ------------------------------------------------------------------ */
/* Storage                                                             */
/* ------------------------------------------------------------------ */

const STORAGE_READ = `(which) => {
  const dump = (s) => { const o = {}; for (let i = 0; i < s.length; i++) { const k = s.key(i); o[k] = String(s.getItem(k) ?? '').slice(0, 4000); } return o; };
  return {
    local: which === 'session' ? null : dump(localStorage),
    session: which === 'local' ? null : dump(sessionStorage),
  };
}`;

export const browserStorage: ToolDef<{ action?: "read" | "set" | "remove" | "clear"; store?: "local" | "session" | "cookies"; key?: string; value?: string }> = {
  name: "browser_storage",
  description: "Read, set, remove or clear the open page's localStorage, sessionStorage and cookies.",
  guidance:
    "This is how you prove a cart, a session or a preference really persists: add an item, read the store, reload, read it again. It is also how you set up a state that would take ten clicks to reach, and how you clear one to test the empty case.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["read", "set", "remove", "clear"] },
      store: { type: "string", enum: ["local", "session", "cookies"] },
      key: { type: "string" },
      value: { type: "string", description: "For set. JSON must be passed as a string, exactly as the page would store it." },
    },
  },
  summarize: (i) => `${i.action ?? "read"} ${i.store ?? "storage"}${i.key ? ` ${i.key}` : ""}`,
  async run(input, ctx) {
    const s = need(ctx);
    const action = input.action ?? "read";
    const store = input.store ?? "local";

    if (store === "cookies") {
      if (action === "clear") { await s.context.clearCookies(); return { output: "Cookies cleared." }; }
      if (action !== "read") return { output: "browser_storage only reads and clears cookies. Set them from the page itself.", isError: true };
      const cookies = await s.context.cookies();
      return {
        output: cookies.length
          ? cookies.map((c: any) => `  ${c.name} = ${String(c.value).slice(0, 200)}   [${c.domain}${c.path}${c.httpOnly ? " httpOnly" : ""}${c.secure ? " secure" : ""}]`).join("\n")
          : "No cookies.",
        detail: { kind: "storage", store: "cookies", count: cookies.length },
      };
    }

    const target = store === "session" ? "sessionStorage" : "localStorage";

    if (action === "set") {
      if (!input.key) return { output: "Pass a key to set.", isError: true };
      await s.page.evaluate(`([k, v]) => ${target}.setItem(k, v)`, [input.key, input.value ?? ""]);
      return { output: `${target}["${input.key}"] set (${(input.value ?? "").length} chars). Reload the page if it reads this at startup.` };
    }
    if (action === "remove") {
      if (!input.key) return { output: "Pass a key to remove.", isError: true };
      await s.page.evaluate(`(k) => ${target}.removeItem(k)`, input.key);
      return { output: `${target}["${input.key}"] removed.` };
    }
    if (action === "clear") {
      await s.page.evaluate(`() => ${target}.clear()`);
      return { output: `${target} cleared.` };
    }

    const data: any = await s.page.evaluate(`(${STORAGE_READ})(${JSON.stringify(store)})`);
    const render = (label: string, obj: Record<string, string> | null) => {
      if (!obj) return "";
      const keys = Object.keys(obj);
      if (!keys.length) return `${label}: empty`;
      return `${label} (${keys.length}):\n${keys.map((k) => `  ${k} = ${obj[k].length > 600 ? `${obj[k].slice(0, 600)}… [${obj[k].length} chars]` : obj[k]}`).join("\n")}`;
    };
    const body = [render("localStorage", data.local), render("sessionStorage", data.session)].filter(Boolean).join("\n\n");
    return { output: body || "Nothing stored.", detail: { kind: "storage", store } };
  },
};

/* ------------------------------------------------------------------ */
/* Finding and waiting                                                 */
/* ------------------------------------------------------------------ */

const FIND = `(query) => {
  const q = String(query).toLowerCase().trim();
  const out = [];
  const all = document.querySelectorAll('body *');
  let n = 0;
  for (const el of all) {
    if (out.length >= 20) break;
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    const own = [...el.childNodes].filter(c => c.nodeType === 3).map(c => c.textContent).join(' ').trim();
    const hay = [own, el.getAttribute('aria-label'), el.getAttribute('placeholder'), el.getAttribute('title'), el.getAttribute('name'), el.id, el.value]
      .filter(Boolean).join(' ').toLowerCase();
    if (!hay || !hay.includes(q)) continue;
    el.setAttribute('data-helix-find', String(++n));
    out.push({
      find: n,
      tag: el.tagName.toLowerCase(),
      text: (own || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').replace(/\\s+/g, ' ').slice(0, 80),
      box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
      visible: r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight,
      selector: el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className.trim() ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : ''),
      clickable: Boolean(el.closest('a,button,[role="button"],[onclick],label,summary')),
    });
  }
  return out;
}`;

export const browserFind: ToolDef<{ text: string; wait_ms?: number }> = {
  name: "browser_find",
  description: "Find elements on the open page by their visible text, label or placeholder, and wait for one to appear if it has not yet.",
  guidance:
    "Use this instead of guessing a CSS selector, and instead of a fixed sleep after an action — pass wait_ms and it polls until the text shows up. Act on a result with browser_act using the selector it returns.",
  parameters: {
    type: "object",
    properties: {
      text: { type: "string", description: "Text, label or placeholder to look for. Case-insensitive substring." },
      wait_ms: { type: "number", description: "Keep looking for up to this long (max 20000). Use after an action that renders asynchronously." },
    },
    required: ["text"],
  },
  summarize: (i) => `Find "${i.text}"`,
  async run(input, ctx) {
    const s = need(ctx);
    const deadline = Date.now() + Math.min(input.wait_ms ?? 0, 20_000);
    let hits: any[] = [];

    do {
      hits = await s.page.evaluate(`(${FIND})(${JSON.stringify(input.text)})`);
      if (hits.length) break;
      if (Date.now() < deadline) await s.page.waitForTimeout(250);
    } while (Date.now() < deadline);

    if (!hits.length)
      return {
        output: `Nothing on the page matches "${input.text}".${input.wait_ms ? ` Waited ${input.wait_ms}ms.` : " If it renders after an action, pass wait_ms."}\nCurrent page: ${s.page.url()}`,
        isError: true,
      };

    const lines = hits.map(
      (h) =>
        `  ${h.tag} "${h.text}"  →  selector: ${h.selector}\n     ${h.box.w}×${h.box.h} at (${h.box.x},${h.box.y})${h.visible ? "" : "  [scrolled out of view]"}${h.clickable ? "  [clickable]" : ""}`,
    );
    return {
      output: `${hits.length} match(es) for "${input.text}":\n${lines.join("\n")}\n\nAct on one with browser_act using its selector.`,
      detail: { kind: "find", query: input.text, count: hits.length },
    };
  },
};

/* ------------------------------------------------------------------ */
/* Colour scheme                                                       */
/* ------------------------------------------------------------------ */

export const browserTheme: ToolDef<{ scheme: ColorScheme }> = {
  name: "browser_theme",
  description: "Switch the page's emulated OS colour-scheme preference between light and dark, then re-report the page.",
  guidance: "A design with a prefers-color-scheme block is only half tested until you have looked at both. Check contrast in dark mode too — it fails there far more often.",
  mutating: true,
  parameters: {
    type: "object",
    properties: { scheme: { type: "string", enum: ["light", "dark"] } },
    required: ["scheme"],
  },
  summarize: (i) => `${i.scheme} mode`,
  async run(input, ctx) {
    const s = need(ctx);
    await setColorScheme(s, input.scheme);
    await s.page.waitForTimeout(200);
    const buf = await s.page.screenshot({ type: "png" });
    return {
      output: `Now rendering in ${input.scheme} mode. Look at the screenshot: is every text/background pair still readable, and does anything still assume the other scheme?`,
      images: [{ mediaType: "image/png", data: buf.toString("base64"), label: `${s.page.url()} (${input.scheme})` }],
      detail: { kind: "browser", url: s.page.url(), scheme: input.scheme },
    };
  },
};

export const devtoolsTools = [browserServe, browserNetwork, browserStorage, browserFind, browserTheme];
export { ensureBrowserSession, NO_PLAYWRIGHT };
