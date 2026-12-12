/** Drives the in-app browser exactly as the UI does: attach, navigate, watch frames, click. */
import "../src/env.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import WebSocket from "ws";

const PORT = process.env.HELIX_PORT || 7777;
const page = path.join(os.tmpdir(), "helix-preview-fixture.html");
fs.writeFileSync(page, `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Fixture</title></head>
<body style="margin:0;font:16px system-ui;padding:40px">
  <h1 id="h">Preview fixture</h1>
  <button id="go" style="position:fixed;top:0;left:0;width:320px;height:90px;font:16px system-ui">Click me</button>
  <p id="out">idle</p>
  <script>
    localStorage.setItem('cart', '1');
    document.getElementById('go').onclick = () => { document.getElementById('out').textContent = 'clicked'; document.title = 'clicked'; };
    setInterval(() => { document.getElementById('h').style.opacity = String(0.6 + Math.random() * 0.4); }, 100);
  </script>
</body></html>`);

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/preview`);
let frames = 0;
let bytes = 0;
let state: any = null;
let unavailable = false;
const sizes = new Set<string>();
let net: any = null;
let store: any = null;
let bodyMsg: any = null;
let consoleMsg: any = null;

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const toFileUrl = (p: string) => p.split(String.fromCharCode(92)).join("/");

ws.on("open", () => ws.send(JSON.stringify({ type: "attach", sessionId: "preview-test", viewport: "desktop" })));
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === "frame") { frames++; bytes += m.data.length; }
  if (m.type === "state") { state = m; if (m.size) sizes.add(`${m.size.width}x${m.size.height}`); }
  if (m.type === "unavailable") unavailable = true;
  if (m.type === "network") net = m;
  if (m.type === "storage") store = m;
  if (m.type === "body") bodyMsg = m;
  if (m.type === "console") consoleMsg = m;
});

await wait(1500);
if (unavailable) { console.log("SKIP  Playwright not installed"); process.exit(0); }

ws.send(JSON.stringify({ type: "navigate", url: "file:///" + toFileUrl(page) }));
await wait(2500);
const framesAfterLoad = frames;

ws.send(JSON.stringify({ type: "viewport", viewport: "mobile" }));
await wait(1500);

// The button sits around (60,120) at desktop; at mobile the layout is the same width-wise.
// The button covers the top-left corner, so this cannot miss.
ws.send(JSON.stringify({ type: "input", event: { kind: "click", x: 120, y: 45 } }));
await wait(1500);
// The browser lives in the server process, so the click is observed through
// the state message rather than by importing the session here.
const clicked = state?.title === "clicked";

// The devtools drawers are the difference between watching a page and
// debugging one, so exercise every message the panel can send.
ws.send(JSON.stringify({ type: "console" }));
ws.send(JSON.stringify({ type: "network" }));
ws.send(JSON.stringify({ type: "storage" }));
ws.send(JSON.stringify({ type: "scheme", scheme: "dark" }));
await wait(1200);
const firstWithBody = (net?.rows ?? []).find((r: any) => r.hasBody);
if (firstWithBody) ws.send(JSON.stringify({ type: "body", id: firstWithBody.id }));
await wait(900);

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

console.log("\nHelix in-app browser\n");
check("the panel attaches and receives frames", frames > 0, `${frames} frames`);
check("navigation streams new frames", framesAfterLoad > 1, `${framesAfterLoad} by load`);
check("frames keep coming as the page animates", frames > framesAfterLoad, `${frames} total`);
check("frames are a sane size", bytes / Math.max(1, frames) < 400_000, `${Math.round(bytes / Math.max(1, frames) / 1024)}KB avg`);
check("state reports the current url", String(state?.url ?? "").includes("helix-preview-fixture"), state?.url);
check("the viewport switches to mobile", state?.viewport === "mobile" && sizes.has("390x844"), [...sizes].join(","));
check("clicks reach the real page", clicked);
check("the console drawer is served", Array.isArray(consoleMsg?.lines));
check("the network drawer lists requests", (net?.rows?.length ?? 0) > 0, JSON.stringify(net?.rows?.slice(0, 2)));
check("the storage drawer reads what the page kept", store?.local?.cart === "1", JSON.stringify(store));
check("a response body can be read back", !firstWithBody || String(bodyMsg?.body ?? "").includes("Preview fixture"), String(bodyMsg?.body ?? "").slice(0, 80));
check("the colour scheme can be emulated", state?.scheme === "dark", state?.scheme);

console.log(`\n  ${frames} frames · ${Math.round(bytes / 1024)}KB total · ${Math.round(bytes / Math.max(1, frames) / 1024)}KB per frame\n`);
console.log(failures ? `${failures} failing check(s)\n` : "All checks passed.\n");
ws.close();
fs.rmSync(page, { force: true });
process.exitCode = failures ? 1 : 0;
