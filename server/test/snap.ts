/** Dev aid: screenshot a URL at one or more viewports. npm run snap -- <url> <out> [w x h] */
import { chromium } from "playwright";
const url = process.argv[2] || "http://127.0.0.1:7777/";
const out = process.argv[3] || "shot.png";
const [w, h] = (process.argv[4] || "1440x900").split("x").map(Number);
const clicks = (process.argv[5] || "").split(">>").map((s) => s.trim()).filter(Boolean);
const b = await chromium.launch();
const p = await b.newPage({ viewport: { width: w, height: h } });
if (process.env.THEME) await p.addInitScript(`localStorage.setItem("helix.theme", ${JSON.stringify(process.env.THEME)})`);
await p.goto(url, { waitUntil: "domcontentloaded" });
await p.waitForTimeout(1500);
for (const c of clicks) { await p.click(c, { timeout: 5000 }).catch((e) => console.log("click fail", c, e.message.split("\n")[0])); await p.waitForTimeout(700); }
await p.screenshot({ path: out });
console.log("saved", out);
await b.close();
