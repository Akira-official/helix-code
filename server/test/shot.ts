/**
 * Dev aid: drive the running UI, audit it, and save a screenshot.
 *   npm run shot --workspace server -- "<selector>>>+<selector>" [viewport]
 */
import "../src/env.js";
import { reviewSite } from "../src/tools/reviewTools.js";

const ctx: any = {
  cwd: process.cwd(), sessionId: "shot", modelId: "gemini/gemma-4-31b-it", mode: "build",
  signal: new AbortController().signal, progress: () => {}, log: () => {}, spawn: async () => "", consult: async () => "",
};

const clicks = (process.argv[2] || "").split(">>").map((s) => s.trim()).filter(Boolean);
const r = await reviewSite.run(
  { url: process.env.SHOT_URL || "http://127.0.0.1:7777/", viewport: (process.argv[3] as any) || "desktop", wait_ms: 900, click: clicks[0], clicks: clicks.slice(1) } as any,
  ctx,
);
console.log(r.output);
