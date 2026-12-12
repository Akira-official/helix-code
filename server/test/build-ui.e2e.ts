/**
 * The hardest end-to-end check: can Helix design something, look at it with a
 * real browser, and act on what it sees?
 *
 * Gives a live model an empty folder and a UI task, then verifies independently
 * that the page exists, that it renders, that it uses a design system rather
 * than ad-hoc values, and that the agent actually opened it.
 *
 *   npm run test:ui --workspace server [model-id]
 */
import "../src/env.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-ui-"));
const home = path.join(tmp, "home");
const work = path.join(tmp, "workspace");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });
process.env.HELIX_HOME = home;

const { loadConfig } = await import("../src/store/config.js");
const cfg = loadConfig();
if (!cfg.providers.find((p) => p.kind === "gemini")?.apiKey) {
  console.log("No GEMINI_API_KEY configured — skipping the UI build test.");
  process.exit(0);
}
cfg.autoApprove = true;

const modelId = process.argv[2] || "gemini/gemini-3.5-flash-lite";
const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");

const session = createSession(work, modelId, "build");
session.effort = "deep";

const toolCalls: string[] = [];
const runner = new AgentRunner(session, {
  emit: (ev: any) => {
    if (ev.type === "block_start" && ev.block?.type === "tool_use") {
      toolCalls.push(ev.block.name);
      process.stdout.write(`  → ${ev.block.name}\n`);
    }
    if (ev.type === "notice" && ev.level === "error") process.stdout.write(`  ! ${ev.message}\n`);
  },
  requestPermission: async () => "allow",
});

console.log(`\nHelix UI build test — ${modelId} (effort: deep)\nworkspace: ${work}\n`);
const started = Date.now();
await runner.run(
  [
    "Build a single self-contained pricing page at index.html for a developer tool called Nimbus.",
    "Three tiers: Free, Pro at $19, Team at $49. Each with a name, price, four features and a call-to-action button.",
    "Requirements: define CSS custom properties for colours, spacing and type at :root and compose everything from them;",
    "a clear type hierarchy; accessible contrast; a visible focus state on the buttons; and it must not scroll sideways at 390px wide.",
    "When it is written, open it with review_site (use a file:/// URL) at desktop AND mobile, and fix everything the audit reports.",
    "Do not stop until the audit is clean.",
  ].join(" "),
);
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

/* ---- independent verification ---- */

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

const file = path.join(work, "index.html");
const html = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";

console.log("");
check("it produced index.html", html.length > 400, `${html.length} bytes`);
check("all three tiers are present", /free/i.test(html) && /pro/i.test(html) && /team/i.test(html));
check("the prices are right", html.includes("19") && html.includes("49"));
check("it used design tokens, not ad-hoc values", (html.match(/--[a-z-]+:/g) ?? []).length >= 6, `${(html.match(/--[a-z-]+:/g) ?? []).length} custom properties`);
check("it defined a focus state", /:focus(-visible)?/.test(html));
check("it reviewed its own work in a browser", toolCalls.includes("review_site") || toolCalls.includes("browser_open"));

// Render it ourselves rather than trusting the transcript.
let audit: any = null;
try {
  const { reviewSite } = await import("../src/tools/reviewTools.js");
  const ctx: any = { cwd: work, sessionId: "verify", modelId, mode: "build", signal: new AbortController().signal, progress: () => {}, log: () => {}, spawn: async () => "", consult: async () => "" };
  const url = "file:///" + file.replace(/\\/g, "/");
  const desktop = await reviewSite.run({ url, viewport: "desktop" }, ctx);
  const mobile = await reviewSite.run({ url, viewport: "mobile" }, ctx);
  const errors = (d: any) => (d.detail?.issues ?? []).filter((i: any) => i.severity === "error");
  audit = { desktop: errors(desktop), mobile: errors(mobile), console: desktop.detail?.consoleErrors ?? [] };

  if (desktop.output.includes("not installed")) {
    console.log("  SKIP  independent render (Playwright not installed)");
  } else {
    check("renders with no console errors", audit.console.length === 0, audit.console.slice(0, 2).join(" | "));
    check("no layout errors at 1440px", audit.desktop.length === 0, audit.desktop.slice(0, 2).map((i: any) => i.message).join(" | "));
    check("no layout errors at 390px", audit.mobile.length === 0, audit.mobile.slice(0, 2).map((i: any) => i.message).join(" | "));
  }
} catch (err: any) {
  console.log(`  SKIP  independent render (${err.message})`);
}

console.log(`\n  tools: ${toolCalls.length}   time: ${elapsed}s   tokens: ${session.totals.inputTokens}/${session.totals.outputTokens}`);
if (html) fs.copyFileSync(file, path.join(process.cwd(), "last-ui-test.html"));
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");

fs.rmSync(tmp, { recursive: true, force: true });
process.exitCode = failures ? 1 : 0;
