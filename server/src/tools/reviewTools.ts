import fs from "node:fs";
import path from "node:path";
import type { ToolDef } from "../types.js";
import { projectDir } from "../store/paths.js";

/**
 * Self-review: Helix opens what it built, looks at it, and reports concrete
 * defects — console errors, failed requests, contrast failures, overflow,
 * tap-target sizes, heading order, and font/colour sprawl.
 *
 * Playwright is an optional dependency. Without it we degrade to a static
 * fetch + HTML audit instead of failing.
 */

const AUDIT = `() => {
  const out = { title: document.title, url: location.href, issues: [], stats: {} };
  const px = (v) => parseFloat(v) || 0;
  const seenFonts = new Set(), seenColors = new Set(), seenSizes = new Set();
  // color(srgb 1 1 1 / .92) reports channels 0-1; rgb() reports 0-255.
  const parseColor = (c) => {
    const m = (c || '').match(/-?\\d*\\.?\\d+/g);
    if (!m) return null;
    let [r, g, b] = m.slice(0, 3).map(Number);
    const a = m.length > 3 ? Number(m[3]) : 1;
    if (/color\\(/.test(c) && r <= 1 && g <= 1 && b <= 1) { r *= 255; g *= 255; b *= 255; }
    return { r, g, b, a };
  };
  const lum = (c) => {
    const p = parseColor(c);
    if (!p) return null;
    const [r, g, b] = [p.r, p.g, p.b].map(v => { v /= 255; return v <= .03928 ? v/12.92 : Math.pow((v+.055)/1.055, 2.4); });
    return .2126*r + .7152*g + .0722*b;
  };
  // Composite every translucent layer down to what the eye actually sees —
  // treating a 92%-opaque white bar as the whole background reports black text
  // on it as 1.1:1, which is nonsense.
  const bgOf = (el) => {
    const stack = [];
    let n = el;
    while (n && n !== document.documentElement) {
      const c = parseColor(getComputedStyle(n).backgroundColor);
      if (c && c.a > 0.001) { stack.push(c); if (c.a >= 0.999) break; }
      n = n.parentElement;
    }
    let out = { r: 255, g: 255, b: 255 };
    for (let i = stack.length - 1; i >= 0; i--) {
      const c = stack[i];
      out = {
        r: c.r * c.a + out.r * (1 - c.a),
        g: c.g * c.a + out.g * (1 - c.a),
        b: c.b * c.a + out.b * (1 - c.a),
      };
    }
    return 'rgb(' + Math.round(out.r) + ', ' + Math.round(out.g) + ', ' + Math.round(out.b) + ')';
  };
  const add = (severity, kind, message, el) => {
    if (out.issues.length > 60) return;
    let sel = '';
    if (el) {
      sel = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\\s+/).slice(0,2).join('.') : '');
    }
    out.issues.push({ severity, kind, message, selector: sel, text: el ? (el.innerText||'').trim().slice(0,60) : undefined });
  };

  const els = [...document.querySelectorAll('body *')].slice(0, 3000);
  for (const el of els) {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || !el.getClientRects().length) continue;
    const r = el.getBoundingClientRect();
    seenFonts.add(cs.fontFamily.split(',')[0].replace(/["']/g,'').trim());
    const txt = (el.textContent || '').trim();
    const leaf = txt && ![...el.children].some(c => (c.textContent||'').trim().length > 0);

    if (leaf) {
      seenColors.add(cs.color);
      seenSizes.add(Math.round(px(cs.fontSize)));
      const fg = lum(cs.color), bg = lum(bgOf(el));
      if (fg != null && bg != null) {
        const ratio = (Math.max(fg,bg) + .05) / (Math.min(fg,bg) + .05);
        const big = px(cs.fontSize) >= 24 || (px(cs.fontSize) >= 18.66 && px(cs.fontWeight) >= 700);
        const need = big ? 3 : 4.5;
        if (ratio < need) add(ratio < need - 1.5 ? 'error' : 'warning', 'contrast',
          'Contrast ' + ratio.toFixed(2) + ':1 (needs ' + need + ':1) — ' + cs.color + ' on ' + bgOf(el), el);
      }
      if (px(cs.fontSize) < 12) add('warning', 'type-size', 'Font size ' + cs.fontSize + ' is below the 12px legibility floor', el);
      const mono = /mono|consolas|courier/i.test(cs.fontFamily) || el.closest('pre,code');
      if (!mono && r.width > 40 && txt.length > 60) {
        const chars = r.width / (px(cs.fontSize) * 0.5);
        if (chars > 95) add('warning', 'measure', 'Line length ~' + Math.round(chars) + ' characters (aim 45-85)', el);
      }
    }
    // Judge only the outermost interactive element — an icon inside a button is
    // not its own target — and hold touch widths to a stricter floor than mice.
    const tag = el.tagName.toLowerCase();
    const interactive = /^(button|a|input|select|textarea)$/.test(tag) || el.getAttribute('role') === 'button';
    // A control wrapped in a <label> inherits the label's whole click area, so
    // the label is the real target, not the 18px box inside it.
    if (interactive && !el.parentElement?.closest('button,a,label,[role="button"]')) {
      const floor = window.innerWidth < 900 ? 44 : 28;
      if (r.width > 0 && r.height > 0 && (r.height < floor || r.width < floor))
        add('warning', 'tap-target', 'Target is ' + Math.round(r.width) + 'x' + Math.round(r.height) + 'px (min ' + floor + 'px here)', el);
    }
    if (el.tagName === 'IMG' && !el.getAttribute('alt')) add('warning', 'a11y', 'Image without alt text', el);
    // A hotlinked photo that 404s renders as alt text and a broken-image icon,
    // which looks like a bug to every visitor and shows up in no other check.
    if (el.tagName === 'IMG' && el.complete && el.naturalWidth === 0)
      add('error', 'broken-image', 'Image failed to load: ' + (el.currentSrc || el.src || '(no src)').slice(0, 120), el);
    // A box that reserves no space collapses the layout around it the moment
    // the picture does arrive.
    if (el.tagName === 'IMG' && !el.getAttribute('width') && !el.getAttribute('height') && getComputedStyle(el).aspectRatio === 'auto')
      add('info', 'layout-shift', 'Image has no width/height or aspect-ratio, so the layout jumps when it loads', el);
    // Content inside a deliberate horizontal scroller (a tab strip, a wide
    // table) is not overflowing the page — that is what the scroller is for.
    if (r.right > document.documentElement.clientWidth + 2) {
      let scrollable = false;
      for (let n = el.parentElement; n && n !== document.documentElement; n = n.parentElement) {
        const ox = getComputedStyle(n).overflowX;
        if (ox === 'auto' || ox === 'scroll') { scrollable = true; break; }
      }
      if (!scrollable)
        add('error', 'overflow', 'Element overflows the viewport by ' + Math.round(r.right - document.documentElement.clientWidth) + 'px', el);
    }
  }

  const hs = [...document.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(h => +h.tagName[1]);
  if (hs.length && hs[0] !== 1) out.issues.push({ severity: 'warning', kind: 'semantics', message: 'First heading is h' + hs[0] + ', not h1' });
  for (let i = 1; i < hs.length; i++)
    if (hs[i] - hs[i-1] > 1) { out.issues.push({ severity: 'info', kind: 'semantics', message: 'Heading jumps h' + hs[i-1] + ' -> h' + hs[i] }); break; }
  if (document.documentElement.scrollWidth > document.documentElement.clientWidth + 2)
    out.issues.push({ severity: 'error', kind: 'overflow', message: 'Page scrolls horizontally (' + document.documentElement.scrollWidth + 'px > ' + document.documentElement.clientWidth + 'px)' });

  out.stats = {
    elements: els.length,
    fontFamilies: [...seenFonts].slice(0, 12),
    textColors: [...seenColors].length,
    fontSizes: [...seenSizes].sort((a,b)=>a-b),
    headings: hs.length,
  };
  if (seenFonts.size > 3) out.issues.push({ severity: 'warning', kind: 'type-system', message: seenFonts.size + ' font families on one page (' + [...seenFonts].join(', ') + ') — premium UIs use 1-2' });
  if (seenSizes.size > 9) out.issues.push({ severity: 'info', kind: 'type-system', message: seenSizes.size + ' distinct font sizes — collapse into a scale' });
  return out;
}`;

async function loadPlaywright(): Promise<any | null> {
  try {
    // Indirect specifier: Playwright stays a genuinely optional dependency,
    // so the harness typechecks and runs without it installed.
    const spec = "play" + "wright";
    const mod: any = await import(spec);
    return mod.chromium;
  } catch {
    return null;
  }
}

export const reviewSite: ToolDef<{ url: string; viewport?: "desktop" | "laptop" | "tablet" | "mobile"; scheme?: "light" | "dark"; wait_ms?: number; click?: string; clicks?: string[] }> = {
  name: "review_site",
  description: "Open a running page in a real headless browser, screenshot it, and audit it for console errors, failed requests, contrast, overflow, tap targets and type-system sprawl.",
  guidance:
    "Use this after building or changing UI. Review at desktop AND mobile before claiming a page is done, and once more with scheme: \"dark\" if the page declares a dark colour scheme — contrast fails there far more often than in light.",
  parameters: {
    type: "object",
    properties: {
      url: { type: "string", description: "e.g. http://localhost:5173/" },
      viewport: { type: "string", enum: ["desktop", "laptop", "tablet", "mobile"] },
      scheme: { type: "string", enum: ["light", "dark"], description: "Emulated OS colour-scheme preference. Default light." },
      wait_ms: { type: "number", description: "Extra settle time after load." },
      click: { type: "string", description: "Optional CSS selector to click before auditing (to reach a state)." },
      clicks: { type: "array", items: { type: "string" }, description: "Further selectors to click in order, for a state that takes several steps." },
    },
    required: ["url"],
  },
  summarize: (i) => `Review ${i.url} (${i.viewport || "desktop"}${i.scheme === "dark" ? ", dark" : ""})`,
  async run(input, ctx) {
    const size =
      input.viewport === "mobile" ? { width: 390, height: 844 } :
      input.viewport === "tablet" ? { width: 834, height: 1112 } :
      input.viewport === "laptop" ? { width: 1366, height: 768 } :
      { width: 1440, height: 900 };
    const chromium = await loadPlaywright();
    if (!chromium) {
      const res = await fetch(input.url).catch((e) => { throw new Error(`Could not reach ${input.url}: ${e.message}`); });
      const html = await res.text();
      return {
        output:
          `Playwright is not installed, so this was a static check only.\n` +
          `Install the real reviewer once with:  npm i -D playwright && npx playwright install chromium\n\n` +
          `GET ${input.url} -> ${res.status}, ${html.length} bytes\n` +
          `<title>: ${/<title>(.*?)<\/title>/i.exec(html)?.[1] ?? "(none)"}\n` +
          `scripts: ${(html.match(/<script/g) || []).length}, images without alt: ${(html.match(/<img(?![^>]*alt=)/g) || []).length}`,
        detail: { kind: "review", degraded: true },
      };
    }

    const browser = await chromium.launch({ headless: true });
    const shotDir = path.join(projectDir(ctx.cwd), "screenshots");
    fs.mkdirSync(shotDir, { recursive: true });
    const file = path.join(shotDir, `${Date.now()}-${input.viewport || "desktop"}${input.scheme === "dark" ? "-dark" : ""}.png`);
    const consoleErrors: string[] = [];
    const failed: string[] = [];
    try {
      const page = await browser.newPage({ viewport: size, deviceScaleFactor: 2, colorScheme: input.scheme ?? "light" });
      page.on("console", (msg: any) => { if (msg.type() === "error") consoleErrors.push(msg.text().slice(0, 300)); });
      page.on("pageerror", (err: any) => consoleErrors.push(`Uncaught ${err.message}`.slice(0, 300)));
      page.on("requestfailed", (r: any) => failed.push(`${r.method()} ${r.url().slice(0, 120)} — ${r.failure()?.errorText}`));
      page.on("response", (r: any) => { if (r.status() >= 400) failed.push(`${r.status()} ${r.url().slice(0, 120)}`); });

      const resp = await page.goto(input.url, { waitUntil: "networkidle", timeout: 30_000 });
      for (const sel of [input.click, ...(input.clicks ?? [])].filter(Boolean) as string[]) {
        await page.click(sel, { timeout: 5000 }).catch(() => ctx.progress(`(could not click ${sel})\n`));
        await page.waitForTimeout(250);
      }
      if (input.wait_ms) await page.waitForTimeout(Math.min(input.wait_ms, 10_000));
      // Playwright evaluates a bare string as an expression, so invoke it.
      const audit = await page.evaluate(`(${AUDIT})()`);
      await page.screenshot({ path: file, fullPage: true });
      // A viewport-sized shot also goes back to the model itself, so a model
      // that can see judges the design rather than trusting the numbers alone.
      const visible = await page.screenshot({ type: "png" });

      const bySeverity = (s: string) => audit.issues.filter((i: any) => i.severity === s);
      const fmt = (i: any) => `  [${i.kind}] ${i.message}${i.selector ? `  <${i.selector}>` : ""}${i.text ? `  "${i.text}"` : ""}`;
      const lines = [
        `${input.url} — ${size.width}x${size.height} — ${input.scheme ?? "light"} — HTTP ${resp?.status() ?? "?"}`,
        `Title: ${audit.title || "(none)"}`,
        "",
        consoleErrors.length ? `CONSOLE ERRORS (${consoleErrors.length}):\n${consoleErrors.slice(0, 15).map((e) => "  " + e).join("\n")}` : "Console: clean",
        failed.length ? `FAILED REQUESTS (${failed.length}):\n${failed.slice(0, 15).map((e) => "  " + e).join("\n")}` : "Network: clean",
        "",
        `ERRORS (${bySeverity("error").length}):`, ...bySeverity("error").map(fmt),
        `WARNINGS (${bySeverity("warning").length}):`, ...bySeverity("warning").slice(0, 25).map(fmt),
        `NOTES (${bySeverity("info").length}):`, ...bySeverity("info").slice(0, 10).map(fmt),
        "",
        `Type system: ${audit.stats.fontFamilies.join(", ")} | sizes ${audit.stats.fontSizes.join("/")} | ${audit.stats.textColors} text colours | ${audit.stats.elements} elements`,
        `Screenshot: ${file}`,
      ];
      return {
        output: lines.join("\n"),
        images: [{ mediaType: "image/png", data: visible.toString("base64"), label: `${input.url} @ ${size.width}px` }],
        isError: consoleErrors.length > 0 || bySeverity("error").length > 0,
        detail: { kind: "review", screenshot: file, url: input.url, viewport: input.viewport || "desktop", issues: audit.issues, stats: audit.stats, consoleErrors, failed },
      };
    } finally {
      await browser.close().catch(() => {});
    }
  },
};

export const reviewTools = [reviewSite];
