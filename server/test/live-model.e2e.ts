/**
 * End-to-end test against a REAL model over the network.
 *
 * Uses whatever Gemini key is configured (free tier is enough) and gives the
 * agent a genuine multi-step task in a throwaway workspace: read a broken file,
 * find the bug, fix it, and run the test that proves it. Nothing is mocked —
 * this exercises the provider, the thought-signature round trip, the tool
 * dispatch, the rate limiter and the verification loop together.
 *
 *   npm run test:live --workspace server [model-id]
 */
import "../src/env.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-live-"));
const home = path.join(tmp, "home");
const work = path.join(tmp, "workspace");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });
process.env.HELIX_HOME = home;

// A small, genuinely broken project: an off-by-one that its own test catches.
fs.writeFileSync(
  path.join(work, "package.json"),
  JSON.stringify({ name: "scratch", version: "1.0.0", type: "module", scripts: { test: "node discount.test.js" } }, null, 2),
);
fs.writeFileSync(
  path.join(work, "discount.js"),
  `export function applyDiscount(price, percent) {
  if (percent < 0 || percent > 100) throw new Error("percent out of range");
  // BUG: this subtracts the percentage as if it were an absolute amount.
  return price - percent;
}
`,
);
fs.writeFileSync(
  path.join(work, "discount.test.js"),
  `import { applyDiscount } from "./discount.js";
import assert from "node:assert/strict";

assert.equal(applyDiscount(200, 10), 180, "10% off 200 should be 180");
assert.equal(applyDiscount(50, 50), 25, "50% off 50 should be 25");
assert.equal(applyDiscount(99, 0), 99, "0% off should not change the price");
console.log("all discount tests passed");
`,
);

const { loadConfig } = await import("../src/store/config.js");
const cfg = loadConfig();
const gemini = cfg.providers.find((p) => p.kind === "gemini");
if (!gemini?.apiKey) {
  console.log("No GEMINI_API_KEY configured — skipping the live model test.");
  process.exit(0);
}
cfg.autoApprove = true;

const modelId = process.argv[2] || "gemini/gemma-4-31b-it";
const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");

const session = createSession(work, modelId, "build");
session.effort = "standard";

const toolCalls: string[] = [];
let sawThinking = false;
let lastStatus = "";

const runner = new AgentRunner(session, {
  emit: (ev: any) => {
    if (ev.type === "block_start" && ev.block?.type === "tool_use") {
      toolCalls.push(ev.block.name);
      process.stdout.write(`  → ${ev.block.name}\n`);
    }
    if (ev.type === "block_start" && ev.block?.type === "thinking") sawThinking = true;
    if (ev.type === "status") lastStatus = ev.state;
    if (ev.type === "notice" && ev.level !== "info") process.stdout.write(`  ! ${ev.message}\n`);
  },
  requestPermission: async () => "allow",
});

console.log(`\nHelix live model test — ${modelId}\nworkspace: ${work}\n`);
const started = Date.now();
await runner.run(
  "discount.js has a bug: `npm test` fails. Find it, fix it in the source (not the test), then run `npm test` again and confirm it passes. Keep the change minimal.",
);
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

/* ---- assertions ---- */

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

const source = fs.readFileSync(path.join(work, "discount.js"), "utf8");
const testFile = fs.readFileSync(path.join(work, "discount.test.js"), "utf8");
const finalText =
  [...session.messages].reverse().find((m) => m.role === "assistant" && m.blocks.some((b) => b.type === "text"))
    ?.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("") ?? "";

// The real proof: run the project's own test against whatever it wrote.
const { execFileSync } = await import("node:child_process");
let testsPass = false;
let testOutput = "";
try {
  testOutput = execFileSync("node", ["discount.test.js"], { cwd: work, encoding: "utf8" });
  testsPass = testOutput.includes("all discount tests passed");
} catch (err: any) {
  testOutput = String(err?.stdout ?? "") + String(err?.stderr ?? "");
}

console.log("");
check("the agent called tools", toolCalls.length > 0, JSON.stringify(toolCalls));
check("it read before editing", toolCalls.includes("read_file") || toolCalls.includes("read_many") || toolCalls.includes("codebase_map"));
check("it edited the source", toolCalls.some((t) => ["edit_file", "write_file", "multi_edit", "apply_patch"].includes(t)));
check("the fix is correct — project tests pass", testsPass, testOutput.trim().split("\n").slice(-3).join(" | "));
check("it did not cheat by editing the test", testFile.includes("180") && testFile.includes("should be 25"));
check("the source really changed", !source.includes("price - percent"));
check("it ran the tests itself", toolCalls.some((t) => ["shell", "check_project"].includes(t)));
check("it reported back in text", finalText.trim().length > 20, finalText.slice(0, 80));
check("thought signatures survived the round trip", !finalText.includes("thought_signature"));
check("session ended idle", lastStatus === "idle", lastStatus);
check("usage was recorded", (session.totals.inputTokens ?? 0) > 0, JSON.stringify(session.totals));

console.log(`\n  model: ${modelId}   tools: ${toolCalls.length}   thinking: ${sawThinking}   time: ${elapsed}s   tokens: ${session.totals.inputTokens}/${session.totals.outputTokens}`);
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");

fs.rmSync(tmp, { recursive: true, force: true });
process.exitCode = failures ? 1 : 0;
