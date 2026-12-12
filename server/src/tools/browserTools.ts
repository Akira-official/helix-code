import type { ToolDef, ToolContext } from "../types.js";
import {
  NO_PLAYWRIGHT,
  VIEWPORTS,
  closeBrowserSession,
  closeAllBrowsers,
  ensureBrowserSession,
  getBrowserSession,
  setViewport,
  type BrowserSession,
  type Viewport,
} from "../browser/session.js";

/**
 * A real, persistent browser the agent drives — not just a screenshotter.
 * Open a page, read its interactive elements, click and type, watch the console,
 * take a screenshot the model can actually see.
 *
 * The session is shared with the Preview panel in the UI, so the user watches
 * the same page the agent is working on rather than a second copy.
 */

/** Tags every interactive element with a stable ref and returns a readable index. */
const SNAPSHOT = `() => {
  document.querySelectorAll('[data-helix-ref]').forEach(e => e.removeAttribute('data-helix-ref'));
  const sel = 'a[href],button,input,select,textarea,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[role="menuitem"],[contenteditable="true"],[onclick],summary';
  const rows = [];
  let n = 0;
  for (const el of document.querySelectorAll(sel)) {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.05) continue;
    if (++n > 120) break;
    el.setAttribute('data-helix-ref', String(n));
    const tag = el.tagName.toLowerCase();
    const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.value || el.innerText || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 70);
    const state = [
      el.disabled ? 'disabled' : '',
      el.checked ? 'checked' : '',
      el.getAttribute('aria-selected') === 'true' ? 'selected' : '',
      el.getAttribute('aria-expanded') ? 'expanded=' + el.getAttribute('aria-expanded') : '',
      tag === 'input' ? 'type=' + (el.type || 'text') : '',
      el.href ? 'href=' + el.getAttribute('href').slice(0, 60) : '',
    ].filter(Boolean).join(' ');
    const offscreen = r.bottom < 0 || r.top > innerHeight ? ' (offscreen)' : '';
    rows.push('  [' + n + '] <' + tag + '> ' + (label || '(no label)') + (state ? '  {' + state + '}' : '') + offscreen);
  }
  const headings = [...document.querySelectorAll('h1,h2,h3')].slice(0, 25).map(h => '  ' + h.tagName.toLowerCase() + ': ' + (h.innerText || '').replace(/\\s+/g,' ').trim().slice(0, 80));
  return {
    title: document.title,
    url: location.href,
    elements: rows,
    headings,
    text: (document.body.innerText || '').replace(/\\n{3,}/g, '\\n\\n').slice(0, 6000),
    scroll: Math.round(scrollY) + '/' + Math.round(document.body.scrollHeight),
  };
}`;

async function snapshot(s: BrowserSession, withImage: boolean) {
  const snap = await s.page.evaluate(`(${SNAPSHOT})()`);
  let image: { mediaType: string; data: string; label?: string } | undefined;
  if (withImage) {
    const buf = await s.page.screenshot({ type: "png" });
    image = { mediaType: "image/png", data: buf.toString("base64"), label: snap.url };
  }
  return { snap, image };
}

function describe(snap: any, s: BrowserSession) {
  const errors = s.console.filter((c) => c.type === "error").slice(-6);
  return [
    `${snap.title || "(untitled)"} — ${snap.url}`,
    `viewport ${s.viewport} · scroll ${snap.scroll}`,
    snap.headings.length ? `\nHEADINGS\n${snap.headings.join("\n")}` : "",
    snap.elements.length ? `\nINTERACTIVE (use the [n] with browser_act)\n${snap.elements.join("\n")}` : "\nNo interactive elements found.",
    errors.length ? `\nCONSOLE ERRORS\n${errors.map((e) => "  " + e.text).join("\n")}` : "",
    s.network.length ? `\nFAILED REQUESTS\n${s.network.slice(-6).map((n) => `  ${n.status || "ERR"} ${n.method} ${n.url}`).join("\n")}` : "",
    `\nTEXT\n${snap.text.slice(0, 2500)}`,
  ].filter(Boolean).join("\n");
}

export const browserOpen: ToolDef<{ url: string; viewport?: Viewport; wait_ms?: number }> = {
  name: "browser_open",
  description: "Open a URL in a real browser session that stays alive across tool calls, and report the page: headings, interactive elements, text, console errors and a screenshot you can see.",
  guidance:
    "This is how you check your own work. Open what you built, drive it, and look at the result before you claim it works. The user watches this same page live in the Preview panel.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string" },
      viewport: { type: "string", enum: ["desktop", "tablet", "mobile"] },
      wait_ms: { type: "number", description: "Extra settle time after load." },
    },
    required: ["url"],
  },
  summarize: (i) => `Open ${i.url}`,
  async run(input, ctx) {
    const s = await ensureBrowserSession(ctx.sessionId, input.viewport ?? "desktop");
    if (!s) return { output: NO_PLAYWRIGHT, isError: true };
    if (input.viewport && input.viewport !== s.viewport) await setViewport(s, input.viewport);

    s.console.length = 0;
    s.network.length = 0;
    let status = 0;
    try {
      const res = await s.page.goto(input.url, { waitUntil: "domcontentloaded", timeout: 30_000 });
      status = res?.status() ?? 0;
      await s.page.waitForLoadState("networkidle", { timeout: 8000 }).catch(() => {});
    } catch (err: any) {
      return {
        output: `Could not open ${input.url}: ${err.message}\nIs the dev server running? Start it with shell_background first.`,
        isError: true,
      };
    }
    if (input.wait_ms) await s.page.waitForTimeout(Math.min(input.wait_ms, 10_000));

    const { snap, image } = await snapshot(s, true);
    return {
      output: `HTTP ${status}\n${describe(snap, s)}`,
      images: image ? [image] : undefined,
      detail: { kind: "browser", url: snap.url, title: snap.title, viewport: s.viewport },
    };
  },
};

export const browserAct: ToolDef<{
  action: "click" | "type" | "press" | "scroll" | "hover" | "select" | "clear" | "back" | "reload" | "viewport";
  ref?: number;
  selector?: string;
  text?: string;
  submit?: boolean;
  viewport?: Viewport;
}> = {
  name: "browser_act",
  description: "Interact with the open page: click, type, press a key, scroll, hover, pick a select option, go back, reload, or switch viewport. Returns the page state after the action.",
  guidance: "Prefer the [n] ref from the last snapshot over a CSS selector — refs are re-tagged on every snapshot and always point at something really there.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["click", "type", "press", "scroll", "hover", "select", "clear", "back", "reload", "viewport"] },
      ref: { type: "number", description: "Element number from the last browser snapshot." },
      selector: { type: "string", description: "CSS selector, if you have no ref." },
      text: { type: "string", description: "Text to type, key to press, option to select, or scroll amount in pixels." },
      submit: { type: "boolean", description: "Press Enter after typing." },
      viewport: { type: "string", enum: ["desktop", "tablet", "mobile"] },
    },
    required: ["action"],
  },
  summarize: (i) =>
    `${i.action}${i.viewport ? ` ${i.viewport}` : ""}${i.ref ? ` [${i.ref}]` : i.selector ? ` ${i.selector}` : ""}${i.text ? ` "${String(i.text).slice(0, 30)}"` : ""}`,
  async run(input, ctx) {
    const s = getBrowserSession(ctx.sessionId);
    if (!s) return { output: "No page open — call browser_open first.", isError: true };

    const target = input.ref != null ? `[data-helix-ref="${input.ref}"]` : input.selector;
    const need = () => {
      if (!target) throw new Error("Pass a ref or a selector for this action.");
      return target;
    };

    try {
      switch (input.action) {
        case "click": await s.page.click(need(), { timeout: 8000 }); break;
        case "hover": await s.page.hover(need(), { timeout: 8000 }); break;
        case "clear": await s.page.fill(need(), "", { timeout: 8000 }); break;
        case "type":
          await s.page.fill(need(), input.text ?? "", { timeout: 8000 });
          if (input.submit) await s.page.press(need(), "Enter");
          break;
        case "select": await s.page.selectOption(need(), input.text ?? "", { timeout: 8000 }); break;
        case "press": await s.page.keyboard.press(input.text || "Enter"); break;
        case "scroll": await s.page.mouse.wheel(0, Number(input.text) || 600); break;
        case "back": await s.page.goBack({ waitUntil: "domcontentloaded" }); break;
        case "reload": await s.page.reload({ waitUntil: "domcontentloaded" }); break;
        case "viewport": await setViewport(s, input.viewport ?? "desktop"); break;
      }
    } catch (err: any) {
      const { snap } = await snapshot(s, false);
      return {
        output: `${input.action} failed: ${err.message.split("\n")[0]}\n\nCurrent page state:\n${describe(snap, s)}`,
        isError: true,
      };
    }

    await s.page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {});
    await s.page.waitForTimeout(250);
    const { snap, image } = await snapshot(s, true);
    return {
      output: `Did: ${input.action}\n\n${describe(snap, s)}`,
      images: image ? [image] : undefined,
      detail: { kind: "browser", url: snap.url, title: snap.title, action: input.action, viewport: s.viewport },
    };
  },
};

export const browserEval: ToolDef<{ expression: string }> = {
  name: "browser_eval",
  description: "Evaluate a JavaScript expression in the open page for inspection — read state, check a computed style, count elements. For debugging only; change the source, never the live DOM.",
  mutating: true,
  parameters: { type: "object", properties: { expression: { type: "string" } }, required: ["expression"] },
  summarize: (i) => `eval ${i.expression.slice(0, 50)}`,
  async run(input, ctx) {
    const s = getBrowserSession(ctx.sessionId);
    if (!s) return { output: "No page open — call browser_open first.", isError: true };
    try {
      const value = await s.page.evaluate(
        `(() => { const v = (${input.expression}); return typeof v === 'object' ? JSON.parse(JSON.stringify(v)) : v; })()`,
      );
      return { output: typeof value === "string" ? value : JSON.stringify(value, null, 2)?.slice(0, 20_000) ?? String(value) };
    } catch (err: any) {
      return { output: `Evaluation failed: ${err.message.split("\n")[0]}`, isError: true };
    }
  },
};

export const browserConsole: ToolDef<{ level?: "all" | "error"; limit?: number }> = {
  name: "browser_console",
  description: "Read everything the open page logged, including errors raised before you looked.",
  parameters: {
    type: "object",
    properties: { level: { type: "string", enum: ["all", "error"] }, limit: { type: "number" } },
  },
  summarize: () => "Read console",
  async run(input, ctx) {
    const s = getBrowserSession(ctx.sessionId);
    if (!s) return { output: "No page open — call browser_open first.", isError: true };
    const rows = s.console.filter((c) => (input.level === "error" ? c.type === "error" : true)).slice(-(input.limit ?? 60));
    return {
      output: rows.length ? rows.map((c) => `[${c.type}] ${c.text}`).join("\n") : "Console is clean.",
      isError: rows.some((c) => c.type === "error"),
      detail: { kind: "console", errors: rows.filter((c) => c.type === "error").length },
    };
  },
};

export const browserClose: ToolDef<Record<string, never>> = {
  name: "browser_close",
  description: "Close the browser session and free its memory.",
  mutating: true,
  parameters: { type: "object", properties: {} },
  summarize: () => "Close browser",
  async run(_input, ctx: ToolContext) {
    if (!getBrowserSession(ctx.sessionId)) return { output: "No browser session open." };
    await closeBrowserSession(ctx.sessionId);
    return { output: "Browser closed." };
  },
};

export { closeAllBrowsers, VIEWPORTS };
export const browserTools = [browserOpen, browserAct, browserEval, browserConsole, browserClose];
