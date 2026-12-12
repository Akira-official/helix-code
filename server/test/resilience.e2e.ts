/**
 * The five ways a turn used to fail the user quietly.
 *
 * Each looked the same to the user — the agent "finished", with nothing done or
 * something false claimed — for an unrelated reason, so each gets a fixture
 * that reproduces it exactly.
 *
 *   1. The model hit its output ceiling mid-tool-call. The partial call is
 *      never delivered, so the loop saw a turn with no calls and returned.
 *   2. The model spent the whole turn thinking and emitted nothing else.
 *   3. The provider refused on quota. Three retries against a wall, then an
 *      error that ended the run with the plan half-executed.
 *   4. The answer claimed work the transcript does not support. The grounding
 *      checker written for exactly this was never called.
 *   5. A Gemini history lost a thought signature and every later turn 400d.
 *
 * No API keys, no network beyond a local fixture server.
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-resilience-"));
const home = path.join(tmp, "home");
const work = path.join(tmp, "workspace");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });
process.env.HELIX_HOME = home;
// Only the fixture models may take part, or the router quietly falls through to
// whatever the developer happens to have configured.
for (const k of Object.keys(process.env)) if (/_API_KEY$|^OLLAMA_/.test(k)) delete process.env[k];

const spec = (id: string, label: string) => ({
  id, label, provider: "custom", model: id.split("/")[1],
  contextWindow: 32_000, maxOutput: 4_096, supportsTools: true,
});
const PRIMARY = spec("mock/primary", "Primary");
const BACKUP = spec("mock/backup", "Backup");

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

/* ------------------------------------------------------------------ */
/* Fixture endpoint                                                    */
/* ------------------------------------------------------------------ */

const sse = (res: http.ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
};
const text = (content: string, finish = "stop") => [
  { choices: [{ delta: { content } }] },
  { choices: [{ delta: {}, finish_reason: finish }], usage: { prompt_tokens: 50, completion_tokens: 10 } },
];
const toolCall = (name: string, args: unknown) => [
  {
    choices: [{
      delta: { tool_calls: [{ index: 0, id: `c_${Math.random().toString(36).slice(2, 7)}`, function: { name, arguments: JSON.stringify(args) } }] },
    }],
  },
  { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 60, completion_tokens: 20 } },
];

/** Which fixture the next request should get, set by each scenario. */
let scenario: "truncate" | "empty" | "quota" | "grounding" = "truncate";
let hits = 0;

const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    hits++;
    const isBackup = body.includes('"backup"');

    if (scenario === "truncate") {
      // First call is cut off by the output limit with nothing usable in it —
      // exactly what a half-written write_file looks like on the wire.
      if (hits === 1) return sse(res, text("<!doctype html><html>", "length"));
      if (hits === 2) return sse(res, toolCall("write_file", { path: "page.html", content: "<!doctype html>\n" }));
      return sse(res, text("Wrote page.html in one piece."));
    }

    if (scenario === "grounding") {
      // Claims a file it never touched, then corrects itself when told.
      if (hits === 1) return sse(res, text("Done — I updated src/nowhere/missing.ts and verified it."));
      return sse(res, text("Correction: I did not touch any file. Nothing was changed."));
    }

    if (scenario === "empty") {
      if (hits === 1) return sse(res, [{ choices: [{ delta: {}, finish_reason: "stop" }] }]);
      return sse(res, text("Right — here is the answer."));
    }

    // quota: the primary refuses, the backup works.
    if (!isBackup) {
      res.writeHead(429, { "content-type": "application/json" });
      return res.end(JSON.stringify({
        error: { message: "You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 20. Please retry in 3.05s" },
      }));
    }
    return sse(res, text("Backup model picked it up."));
  });
});

await new Promise<void>((r) => mock.listen(0, r));
const PORT = (mock.address() as any).port as number;

fs.writeFileSync(
  path.join(home, "config.json"),
  JSON.stringify({
    providers: [{
      kind: "custom", id: "mock", label: "Mock", apiKey: "x",
      baseUrl: `http://127.0.0.1:${PORT}/v1`, enabled: true, models: [PRIMARY, BACKUP],
    }, { kind: "ollama", id: "ollama", label: "Ollama", enabled: false }],
    defaultModelId: PRIMARY.id,
    autonomy: "full",
    allowedTools: [],
    allowedCommands: [],
    theme: "light",
  }),
);

const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");
const { clearCooldown, coolingFor } = await import("../src/util/rateLimit.js");

const run = async (modelId: string, prompt: string) => {
  const events: any[] = [];
  const session = createSession(work, modelId, "build");
  const runner = new AgentRunner(session, { emit: (ev) => events.push(ev), requestPermission: async () => "allow" });
  await runner.run(prompt);
  const notices = events.filter((e) => e.type === "notice").map((e) => e.message);
  const said = session.messages
    .filter((m) => m.role === "assistant")
    .flatMap((m) => m.blocks.filter((b: any) => b.type === "text").map((b: any) => b.text))
    .join(" ");
  return { session, events, notices, said };
};

console.log("\nHelix resilience — the silent failures\n");

/* ---- 1. truncated turn ---- */
{
  scenario = "truncate";
  hits = 0;
  const { session, notices, said } = await run(PRIMARY.id, "Build a page.");

  check("a truncated turn is not treated as finished", hits >= 3, `only ${hits} request(s)`);
  check("the user is told the output limit was hit", notices.some((n) => /output limit/i.test(n)), notices.join(" | "));
  check(
    "the model is told to build the file in pieces",
    session.messages.some((m) => m.role === "user" && m.blocks.some((b: any) => b.type === "text" && /append_file/.test(b.text))),
  );
  check("the retry actually wrote the file", fs.existsSync(path.join(work, "page.html")));
  check("the run reached a real answer", /one piece/.test(said), said);
}

/* ---- 2. empty turn ---- */
{
  scenario = "empty";
  hits = 0;
  const { notices, said } = await run(PRIMARY.id, "Answer me.");

  check("an empty turn is retried, not accepted", hits >= 2, `only ${hits} request(s)`);
  check("the user is told the turn was empty", notices.some((n) => /empty turn/i.test(n)), notices.join(" | "));
  check("the retry produced the answer", /here is the answer/i.test(said), said);
}

/* ---- 3. quota failover ---- */
{
  scenario = "quota";
  hits = 0;
  clearCooldown(PRIMARY.id);
  const { notices, said } = await run(PRIMARY.id, "Keep going.");

  check("a spent quota moves the work to another model", /Backup model picked it up/.test(said), said);
  check("the user is told which model took over", notices.some((n) => /out of quota.*Backup/i.test(n)), notices.join(" | "));
  check("the refused model is stood down, not retried", coolingFor(PRIMARY.id) > 0);
  check(
    "a daily quota stands the model down for hours, not a minute",
    coolingFor(PRIMARY.id) > 60 * 60_000,
    `${Math.round(coolingFor(PRIMARY.id) / 60_000)} min`,
  );
  check("the refusal was not retried three times first", hits <= 3, `${hits} requests`);

  // A daily quota does not reset because the process did.
  const usage = JSON.parse(fs.readFileSync(path.join(home, "usage.json"), "utf8"));
  check("the cooldown survives a restart", Boolean(usage.cooldowns?.[PRIMARY.id]?.until > Date.now()), JSON.stringify(usage.cooldowns));
}

/* ---- 4. grounding is wired, not just implemented ---- */
{
  scenario = "grounding";
  hits = 0;
  clearCooldown(PRIMARY.id);
  const { session, notices, said } = await run(PRIMARY.id, "Fix the thing.");

  check("a final answer is checked against the record", hits >= 2, `only ${hits} request(s) — the grounding check never ran`);
  check("the user is told a claim did not hold up", notices.some((n) => /grounding check/i.test(n)), notices.join(" | "));
  check(
    "the correction reaches the model",
    session.messages.some((m) => m.role === "user" && m.blocks.some((b: any) => b.type === "text" && /grounding check — automatic/.test(b.text))),
  );
  check("the corrected answer is what the user ends on", /did not touch any file/.test(said), said);
  check("the check does not loop", hits <= 3, `${hits} requests`);
}

/* ---- 5. Gemini thought signatures ---- */
{
  // Gemini 3.x rejects the *next* turn when a function call comes back without
  // the signature it issued, and it does not always put that signature on the
  // functionCall part — an empty text part immediately before it is common.
  // Losing it there ended the whole run with a 400.
  let sawStrippedRetry = false;

  const gem = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => (raw += d));
    req.on("end", () => {
      const asked = JSON.parse(raw || "{}");
      const missing = JSON.stringify(asked.contents ?? []).includes("NEEDS_SIGNATURE");
      const thinking = Boolean(asked.generationConfig?.thinkingConfig);

      if (missing && thinking) {
        res.writeHead(400, { "content-type": "application/json" });
        return res.end(JSON.stringify({ error: { message: "Function call is missing a thought_signature in functionCall parts, position 58." } }));
      }
      if (missing) sawStrippedRetry = true;

      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({
        candidates: [{ content: { parts: [
          { text: "", thoughtSignature: "SIG-FROM-TEXT-PART" },
          { functionCall: { name: "read_file", args: { path: "a.txt" }, id: "fc1" } },
        ] } }],
        usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 5 },
      })}\r\n\r\n`);
      res.end();
    });
  });
  await new Promise<void>((r) => gem.listen(0, r));
  const gport = (gem.address() as any).port as number;

  const { GeminiProvider } = await import("../src/providers/gemini.js");
  const provider = new GeminiProvider({ kind: "gemini", id: "g", label: "G", apiKey: "k", baseUrl: `http://127.0.0.1:${gport}`, enabled: true });
  const model: any = { ...PRIMARY, provider: "gemini", model: "gemini-3.5-flash", supportsThinking: true };
  const ac = new AbortController();

  const collect = async (messages: any[]) => {
    const out: any[] = [];
    for await (const ev of provider.stream({ model, system: "s", messages, tools: [], thinkingBudget: 1000 }, ac.signal)) out.push(ev);
    return out;
  };

  const clean = await collect([{ id: "m", role: "user", createdAt: 1, blocks: [{ type: "text", text: "hello" }] }]);
  const call = clean.find((e) => e.type === "tool_call");
  check("a signature on a preceding text part is carried onto the call", call?.signature === "SIG-FROM-TEXT-PART", JSON.stringify(call));

  const stale = await collect([
    { id: "m", role: "user", createdAt: 1, blocks: [{ type: "text", text: "NEEDS_SIGNATURE" }] },
  ]);
  check("a history missing a signature is retried without thinking, not abandoned", sawStrippedRetry && stale.some((e) => e.type === "tool_call"), JSON.stringify(stale.map((e) => e.type)));

  await new Promise<void>((r) => gem.close(() => r()));
}

await new Promise<void>((r) => mock.close(() => r()));
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");
process.exitCode = failures ? 1 : 0;
