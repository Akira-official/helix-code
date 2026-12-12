import type { ToolContext } from "../types.js";
import { loadConfig } from "../store/config.js";

/**
 * One isolated browser per Helix session.
 *
 * The agent drives it through the browser_* tools, and the Preview panel in the
 * UI attaches to the *same* page — so what you watch is literally what the
 * agent sees, not a second copy that might disagree. Frames come from Chrome's
 * own screencast (the protocol devtools uses), which only emits on repaint.
 *
 * "Isolated" is the point: this is a separate Chromium context with no access
 * to the user's profile, cookies or extensions.
 */

export type Viewport = "desktop" | "tablet" | "mobile";

export const VIEWPORTS: Record<Viewport, { width: number; height: number; mobile: boolean }> = {
  desktop: { width: 1440, height: 900, mobile: false },
  tablet: { width: 834, height: 1112, mobile: true },
  mobile: { width: 390, height: 844, mobile: true },
};

export interface ConsoleLine { type: string; text: string; at: number }
export interface NetLine { status: number; method: string; url: string; at: number }

/**
 * Every request the page made, not only the ones that failed.
 *
 * "Why is the cart empty after reload?" is answered by the 200 that returned
 * the wrong JSON far more often than by a 404, so the whole conversation is
 * kept and bodies are held for the text-ish responses that are cheap to store.
 */
export interface NetEntry {
  id: number;
  method: string;
  url: string;
  status: number;
  type: string;
  bytes: number;
  ms: number;
  at: number;
  /** Response body, kept for text/JSON responses under the size cap. */
  body?: string;
  error?: string;
}

export type ColorScheme = "light" | "dark";

export interface BrowserSession {
  browser: any;
  context: any;
  page: any;
  viewport: Viewport;
  colorScheme: ColorScheme;
  console: ConsoleLine[];
  network: NetLine[];
  /** full request log, newest last */
  requests: NetEntry[];
  /** live screencast listeners (the UI panel) */
  watchers: Set<(frame: { data: string; url: string; title: string }) => void>;
  cdp?: any;
  casting: boolean;
  /** last observed document title, refreshed on navigation and input */
  lastTitle?: string;
}

const sessions = new Map<string, BrowserSession>();

let chromiumPromise: Promise<any | null> | null = null;
export function loadChromium(): Promise<any | null> {
  chromiumPromise ??= (async () => {
    try {
      const spec = "play" + "wright";
      const mod: any = await import(spec);
      return mod.chromium;
    } catch {
      return null;
    }
  })();
  return chromiumPromise;
}

export const NO_PLAYWRIGHT =
  "The browser is not installed. Run this once, then retry:\n  npm i -D playwright --workspace server && npx playwright install chromium";

export const getBrowserSession = (sessionId: string) => {
  const s = sessions.get(sessionId);
  return s && !s.page.isClosed() ? s : undefined;
};

export async function ensureBrowserSession(sessionId: string, viewport: Viewport = "desktop"): Promise<BrowserSession | null> {
  const existing = getBrowserSession(sessionId);
  if (existing) return existing;

  const chromium = await loadChromium();
  if (!chromium) return null;

  const browser = await chromium.launch({ headless: !loadConfig().browserHeadful, args: ["--disable-dev-shm-usage"] });
  const size = VIEWPORTS[viewport];
  const context = await browser.newContext({
    viewport: { width: size.width, height: size.height },
    isMobile: size.mobile,
    hasTouch: size.mobile,
    deviceScaleFactor: 1,
  });
  const page = await context.newPage();

  const s: BrowserSession = {
    browser, context, page, viewport,
    colorScheme: "light",
    console: [], network: [], requests: [], watchers: new Set(), casting: false,
  };

  // Playwright surfaces `pageerror` for a thrown Error, but an unhandled
  // promise rejection — the usual shape of a broken fetch — reaches neither
  // that event nor console.error. Catch it in the page itself.
  await page.addInitScript(`
    addEventListener('unhandledrejection', (e) => {
      const r = e.reason;
      console.error('Unhandled rejection: ' + (r && r.stack ? r.stack : String(r)));
    });
  `).catch(() => { /* older builds */ });

  page.on("console", (m: any) => push(s.console, { type: m.type(), text: m.text().slice(0, 500), at: Date.now() }));
  page.on("pageerror", (e: any) => push(s.console, { type: "error", text: `Uncaught ${e.message}`.slice(0, 500), at: Date.now() }));

  const started = new Map<any, number>();
  page.on("request", (req: any) => started.set(req, Date.now()));
  page.on("response", (r: any) => {
    const req = r.request();
    const at = started.get(req) ?? Date.now();
    started.delete(req);
    const type = (r.headers()["content-type"] ?? "").split(";")[0];
    const entry: NetEntry = {
      id: ++netId,
      method: req.method(),
      url: r.url(),
      status: r.status(),
      type,
      bytes: Number(r.headers()["content-length"] ?? 0),
      ms: Date.now() - at,
      at: Date.now(),
    };
    push(s.requests, entry, 400);
    if (r.status() >= 400) push(s.network, { status: r.status(), method: req.method(), url: r.url().slice(0, 220), at: Date.now() });

    // Bodies are read lazily and only for text — a screenshot-sized PNG in the
    // transcript helps nobody, and reading a body can outlive the response.
    if (BODY_TYPES.test(type)) {
      r.text()
        .then((t: string) => { entry.body = t.slice(0, BODY_CAP); if (!entry.bytes) entry.bytes = t.length; })
        .catch(() => { /* response already discarded */ });
    }
  });
  // This event carries the Request, not a Response.
  page.on("requestfailed", (req: any) => {
    const why = req.failure()?.errorText ?? "failed";
    push(s.network, { status: 0, method: req.method(), url: `${req.url().slice(0, 180)} — ${why}`, at: Date.now() });
    push(s.requests, { id: ++netId, method: req.method(), url: req.url(), status: 0, type: "", bytes: 0, ms: 0, at: Date.now(), error: why }, 400);
  });

  sessions.set(sessionId, s);
  return s;
}

let netId = 0;
const BODY_CAP = 40_000;
const BODY_TYPES = /^(text\/|application\/(json|javascript|xml|xhtml))/i;

/** Emulate the OS colour-scheme preference so dark mode can actually be checked. */
export async function setColorScheme(s: BrowserSession, scheme: ColorScheme) {
  s.colorScheme = scheme;
  await s.page.emulateMedia({ colorScheme: scheme });
}

function push<T>(arr: T[], item: T, cap = 300) {
  arr.push(item);
  if (arr.length > cap) arr.shift();
}

export async function setViewport(s: BrowserSession, viewport: Viewport) {
  const size = VIEWPORTS[viewport];
  s.viewport = viewport;
  await s.page.setViewportSize({ width: size.width, height: size.height });
  if (s.casting) {
    // Restart the cast so its frame size matches the new viewport.
    await stopCast(s);
    await startCast(s);
  }
}

/** Begin streaming repaints to every watcher. Idempotent. */
export async function startCast(s: BrowserSession) {
  if (s.casting || !s.watchers.size) return;
  try {
    s.cdp ??= await s.context.newCDPSession(s.page);
    s.cdp.on("Page.screencastFrame", async (f: any) => {
      const frame = { data: f.data, url: s.page.url(), title: "" };
      for (const w of s.watchers) w(frame);
      try { await s.cdp.send("Page.screencastFrameAck", { sessionId: f.sessionId }); } catch { /* page navigated */ }
    });
    const size = VIEWPORTS[s.viewport];
    await s.cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality: 55,
      maxWidth: size.width,
      maxHeight: size.height,
      // Half the repaints is plenty for watching, and halves the bandwidth.
      everyNthFrame: 2,
    });
    s.casting = true;
  } catch {
    s.casting = false;
  }
}

export async function stopCast(s: BrowserSession) {
  if (!s.casting) return;
  s.casting = false;
  try { await s.cdp?.send("Page.stopScreencast"); } catch { /* already gone */ }
}

/** A single still, for a watcher that just attached and has no frame yet. */
export async function still(s: BrowserSession): Promise<string | null> {
  try {
    const buf = await s.page.screenshot({ type: "jpeg", quality: 60 });
    return buf.toString("base64");
  } catch {
    return null;
  }
}

export interface PreviewInput {
  kind: "click" | "move" | "wheel" | "key" | "text" | "dblclick";
  x?: number;
  y?: number;
  dx?: number;
  dy?: number;
  key?: string;
  text?: string;
  button?: "left" | "right" | "middle";
}

/** Forward a UI gesture into the page. Coordinates are already page-space. */
export async function sendInput(s: BrowserSession, ev: PreviewInput) {
  const page = s.page;
  switch (ev.kind) {
    case "move": await page.mouse.move(ev.x ?? 0, ev.y ?? 0); break;
    case "click":
      await page.mouse.move(ev.x ?? 0, ev.y ?? 0);
      await page.mouse.click(ev.x ?? 0, ev.y ?? 0, { button: ev.button ?? "left" });
      break;
    case "dblclick": await page.mouse.dblclick(ev.x ?? 0, ev.y ?? 0); break;
    case "wheel":
      await page.mouse.move(ev.x ?? 0, ev.y ?? 0);
      await page.mouse.wheel(ev.dx ?? 0, ev.dy ?? 0);
      break;
    case "key": await page.keyboard.press(ev.key || "Enter"); break;
    case "text": await page.keyboard.type(ev.text ?? ""); break;
  }
}

export async function closeBrowserSession(sessionId: string) {
  const s = sessions.get(sessionId);
  if (!s) return;
  await stopCast(s).catch(() => {});
  s.watchers.clear();
  await s.browser.close().catch(() => {});
  sessions.delete(sessionId);
}

export function closeAllBrowsers() {
  for (const [id] of sessions) void closeBrowserSession(id);
}

/** Convenience for tools that only have a ToolContext. */
export const sessionFor = (ctx: ToolContext) => getBrowserSession(ctx.sessionId);
