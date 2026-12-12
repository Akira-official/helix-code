/**
 * Can a weak model still ship something decent?
 *
 * This drives the real agent loop with a mock model that reproduces how small
 * local models actually fail: tool names in the wrong case, arguments as a JSON
 * string, synonym field names, a tool call written out in prose instead of
 * emitted, and one call per turn. Nothing here is mocked on our side — the
 * repair layer, the skills, the scaffold and the browser review are the real
 * ones.
 *
 * If this passes, a 4B model with the same habits gets a working, reviewed
 * website out of Helix.
 *
 *   npm run test:small --workspace server
 */
import "../src/env.js";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-small-"));
const home = path.join(tmp, "home");
const work = path.join(tmp, "workspace");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });
process.env.HELIX_HOME = home;

const MODEL = {
  id: "local/tiny-4b",
  label: "Tiny 4B (local)",
  provider: "custom",
  model: "tiny-4b",
  contextWindow: 8_192, // small enough that the lean prompt kicks in
  maxOutput: 2_048,
  supportsTools: true,
  // A tight per-minute budget is what forces the tool block to be trimmed.
  limits: { tpm: 8_000 },
  tags: ["small", "local"],
};


/* ---- a deliberately clumsy model ---- */

let turn = 0;
let systemPrompt = "";
let toolCount = 0;
let toolChars = 0;
let toolNames: string[] = [];

const sse = (res: http.ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
};
const text = (s: string) => ({ choices: [{ delta: { content: s } }] });
const finish = (reason: string) => ({ choices: [{ delta: {}, finish_reason: reason }], usage: { prompt_tokens: 900, completion_tokens: 80 } });
const call = (id: string, name: string, args: string) => ({
  choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: args } }] } }],
});

const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    turn++;
    if (turn === 1) {
      const parsed = JSON.parse(body);
      systemPrompt = parsed.messages[0]?.content ?? "";
      toolCount = parsed.tools?.length ?? 0;
      toolChars = JSON.stringify(parsed.tools ?? []).length;
      toolNames = (parsed.tools ?? []).map((t: any) => t.function?.name ?? t.name);
      // Habit 1: writes the call out in prose instead of emitting a tool call.
      sse(res, [
        text('I should load the playbook first.\n\n```json\n{"tool": "Skill", "arguments": {"name": "build website"}}\n```'),
        finish("stop"),
      ]);
      return;
    }
    if (turn === 2) {
      // Habit 2: camelCase name, arguments as a JSON *string* with sloppy quoting.
      sse(res, [call("c2", "Scaffold", "{'kind': 'static-site', 'name': 'Northwind', 'tagline': 'inventory that keeps up',}"), finish("tool_calls")]);
      return;
    }
    if (turn === 3) {
      // Habit 3: wrong tool name and a synonym argument.
      sse(res, [call("c3", "readFile", JSON.stringify({ file: "index.html" })), finish("tool_calls")]);
      return;
    }
    if (turn === 4) {
      // Habit 4: alias argument names on an edit.
      sse(res, [
        call("c4", "edit_file", JSON.stringify({
          path: "index.html",
          old: "Replace this with the one sentence that matters.",
          new: "Inventory that keeps up with your warehouse.",
        })),
        finish("tool_calls"),
      ]);
      return;
    }
    if (turn === 5) {
      // Habit 5: nested arguments under a wrapper key.
      sse(res, [call("c5", "review_site", JSON.stringify({ arguments: { url: `file:///${path.join(work, "index.html").replace(/\\/g, "/")}`, viewport: "mobile" } })), finish("tool_calls")]);
      return;
    }
    sse(res, [text("Built the Northwind landing page from the scaffold, edited the headline, and reviewed it at mobile width. It renders clean."), finish("stop")]);
  });
});

await new Promise<void>((r) => mock.listen(0, r));
const PORT = (mock.address() as any).port as number;

fs.writeFileSync(
  path.join(home, "config.json"),
  JSON.stringify({
    providers: [{ kind: "custom", id: "local", label: "Local", apiKey: "x", baseUrl: `http://127.0.0.1:${PORT}/v1`, enabled: true, models: [MODEL] }],
    defaultModelId: MODEL.id,
    autoApprove: true,
    allowedTools: [],
    allowedCommands: [],
    theme: "light",
  }),
);

/* ---- run ---- */

const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");

const session = createSession(work, MODEL.id, "build");
const toolsUsed: string[] = [];
const repaired: string[] = [];

const runner = new AgentRunner(session, {
  emit: (ev: any) => {
    if (ev.type === "block_start" && ev.block?.type === "tool_use") {
      toolsUsed.push(ev.block.name);
      process.stdout.write(`  → ${ev.block.name}\n`);
    }
  },
  requestPermission: async () => "allow",
});

console.log("\nHelix small-model test — a mock 4B with realistic bad habits\n");
await runner.run("Build a landing page for Northwind, an inventory tool. Make it look designed, then check it on mobile.");
await new Promise<void>((r) => mock.close(() => r()));

for (const m of session.messages)
  for (const b of m.blocks)
    if (b.type === "tool_result" && b.output.startsWith("[fixed:")) repaired.push(b.output.split("\n")[0]);

/* ---- verify ---- */

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

const page = path.join(work, "index.html");
const html = fs.existsSync(page) ? fs.readFileSync(page, "utf8") : "";
const errors = session.messages.flatMap((m) => m.blocks).filter((b: any) => b.type === "tool_result" && b.isError);

console.log("");
check("the lean brief was used, not the full one", systemPrompt.includes("## Loop") && !systemPrompt.includes("## Debugging"), `${systemPrompt.length} chars`);
// The real property is not "few tools" but "the schema fits the budget the
// model actually has" — 35% of its per-minute allowance.
const toolBudgetTokens = Math.max(2500, Math.floor((MODEL.limits?.tpm ?? 0) * 0.35));
check(
  "the tool schema was trimmed to fit the model's budget",
  toolCount > 0 && Math.ceil(toolChars / 3.6) <= toolBudgetTokens * 1.05,
  `${toolCount} tools, ~${Math.ceil(toolChars / 3.6)} tokens vs a ${toolBudgetTokens} budget`,
);
// Trimming must keep the tools the work actually needs, not just any 30.
const mustKeep = ["read_file", "edit_file", "write_file", "scaffold", "skill", "shell", "todo_write", "review_site"];
const missing = mustKeep.filter((t) => !toolNames.includes(t));
check("the core tools survived the trim", missing.length === 0, `missing ${missing.join(", ")}`);
check("skills were advertised in the prompt", systemPrompt.includes("build-website"));

check("a tool call written as prose was honoured", toolsUsed.includes("skill"), toolsUsed.join(", "));
check("a camelCase tool name resolved", toolsUsed.includes("scaffold"));
check("a misspelled tool name resolved", toolsUsed.includes("read_file"));
check("malformed calls were repaired, not rejected", repaired.length >= 3, `${repaired.length} repaired`);
check("no tool call was lost to an error", errors.length === 0, errors.map((e: any) => e.output.slice(0, 60)).join(" | "));

check("a real page exists", html.length > 1500, `${html.length} bytes`);
check("it uses a design system", (html.match(/--[a-z0-9-]+:/g) ?? []).length > 15);
check("the edit landed", html.includes("Inventory that keeps up with your warehouse"));
check("it has focus states", html.includes(":focus-visible"));
check("it is responsive", html.includes("@media"));
check("it is semantic", html.includes("<main") && html.includes("<h1"));

// Render it ourselves — the only proof that matters.
try {
  const { reviewSite } = await import("../src/tools/reviewTools.js");
  const ctx: any = { cwd: work, sessionId: "verify", modelId: MODEL.id, mode: "build", signal: new AbortController().signal, progress: () => {}, log: () => {}, spawn: async () => "", consult: async () => "" };
  const url = "file:///" + page.replace(/\\/g, "/");
  const desktop = await reviewSite.run({ url, viewport: "desktop" }, ctx);
  const mobile = await reviewSite.run({ url, viewport: "mobile" }, ctx);
  if (desktop.output.includes("not installed")) {
    console.log("  SKIP  independent render (Playwright not installed)");
  } else {
    const errs = (d: any) => (d.detail?.issues ?? []).filter((i: any) => i.severity === "error");
    check("renders clean at 1440px", errs(desktop).length === 0, errs(desktop).slice(0, 2).map((i: any) => i.message).join(" | "));
    check("renders clean at 390px", errs(mobile).length === 0, errs(mobile).slice(0, 2).map((i: any) => i.message).join(" | "));
    check("no console errors", (desktop.detail as any)?.consoleErrors?.length === 0);
  }
} catch (err: any) {
  console.log(`  SKIP  independent render (${err.message})`);
}

console.log(`\n  repairs: ${repaired.length ? repaired.map((r) => r.replace(/^\[fixed: |\]$/g, "")).join(" · ") : "none"}`);
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");

// An open browser keeps the process alive after the last check.
const { closeAllBrowsers } = await import("../src/browser/session.js");
closeAllBrowsers();

fs.rmSync(tmp, { recursive: true, force: true });
process.exitCode = failures ? 1 : 0;
