/**
 * End-to-end smoke test for the agent loop.
 *
 * Spins up a fake OpenAI-compatible endpoint that asks for a tool call and then
 * answers, points Helix at it through a custom provider, and checks that the
 * whole chain works: streaming -> tool dispatch -> file written -> diff produced
 * -> result fed back -> final text -> session persisted.
 *
 * No API keys, no network. Run with: npm test --workspace server
 */
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-e2e-"));
const home = path.join(tmp, "home");
const work = path.join(tmp, "workspace");
fs.mkdirSync(home, { recursive: true });
fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, "greeting.txt"), "hello\n");
process.env.HELIX_HOME = home;

const MODEL = {
  id: "mock/m1",
  label: "Mock",
  provider: "custom",
  model: "m1",
  contextWindow: 32000,
  maxOutput: 4096,
  supportsTools: true,
};


/* ---- the fake model ---- */

let turn = 0;
const sse = (res: http.ServerResponse, chunks: unknown[]) => {
  res.writeHead(200, { "content-type": "text/event-stream" });
  for (const c of chunks) res.write(`data: ${JSON.stringify(c)}\n\n`);
  res.write("data: [DONE]\n\n");
  res.end();
};

const mock = http.createServer((req, res) => {
  let body = "";
  req.on("data", (d) => (body += d));
  req.on("end", () => {
    turn++;
    if (turn === 3) {
      // Second scenario: the user denies the write.
      sse(res, [
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call_2",
                function: { name: "write_file", arguments: JSON.stringify({ path: "denied.md", content: "should never exist" }) },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }] },
      ]);
      return;
    }
    if (turn === 4) {
      sse(res, [
        { choices: [{ delta: { content: "Understood — leaving it alone." } }] },
        { choices: [{ delta: {}, finish_reason: "stop" }] },
      ]);
      return;
    }
    if (turn === 1) {
      sse(res, [
        { choices: [{ delta: { content: "Writing the file." } }] },
        {
          choices: [{
            delta: {
              tool_calls: [{
                index: 0,
                id: "call_1",
                function: { name: "write_file", arguments: JSON.stringify({ path: "notes.md", content: "# Notes\n\nWritten by the harness.\n" }) },
              }],
            },
          }],
        },
        { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: { prompt_tokens: 120, completion_tokens: 40 } },
      ]);
      return;
    }
    // The second turn must be able to see the tool result in the transcript.
    const sawResult = body.includes("Created notes.md") || body.includes("notes.md");
    sse(res, [
      { choices: [{ delta: { content: sawResult ? "Done — notes.md created." : "ERROR: never saw the tool result." } }] },
      { choices: [{ delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 200, completion_tokens: 12 } },
    ]);
  });
});

await new Promise<void>((r) => mock.listen(0, r));
const PORT = (mock.address() as any).port as number;

fs.writeFileSync(
  path.join(home, "config.json"),
  JSON.stringify({
    providers: [{ kind: "custom", id: "mock", label: "Mock", apiKey: "x", baseUrl: `http://127.0.0.1:${PORT}/v1`, enabled: true, models: [MODEL] }],
    defaultModelId: MODEL.id,
    autoApprove: true,
    allowedTools: [],
    allowedCommands: [],
    theme: "light",
  }),
);

/* ---- run the real agent against it ---- */

const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");

const events: any[] = [];
const session = createSession(work, MODEL.id, "build");
const runner = new AgentRunner(session, {
  emit: (ev) => events.push(ev),
  requestPermission: async () => "allow",
});

await runner.run("Create notes.md with a heading.");

// Second scenario: permission denial must stop the write and tell the model why.
const { loadConfig } = await import("../src/store/config.js");
// "ask" is what makes every call go through the permission gate; on "auto" a
// write inside the workspace is routine and would not prompt at all.
loadConfig().autonomy = "ask";
loadConfig().autoApprove = false;
const denySession = createSession(work, MODEL.id, "build");
let permissionAsked = 0;
const denyRunner = new AgentRunner(denySession, {
  emit: () => {},
  requestPermission: async () => { permissionAsked++; return "deny"; },
});
await denyRunner.run("Now write denied.md.");

await new Promise<void>((r) => mock.close(() => r()));

/* ---- assertions ---- */

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

const written = path.join(work, "notes.md");
const final = session.messages.filter((m) => m.role === "assistant").at(-1);
const finalText = final?.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("") ?? "";
const toolResult = session.messages.flatMap((m) => m.blocks).find((b: any) => b.type === "tool_result") as any;
const diffEvent = toolResult?.detail;

console.log("\nHelix agent end-to-end\n");
check("file was actually written", fs.existsSync(written));
check("file content is correct", fs.existsSync(written) && fs.readFileSync(written, "utf8").includes("Written by the harness"));
check("tool result was recorded", Boolean(toolResult) && !toolResult.isError, toolResult?.output);
check("a diff was produced for the UI", diffEvent?.kind === "diff" && String(diffEvent.patch).includes("+# Notes"));
check("model saw the tool result and finished", finalText.includes("Done"), finalText);
check("usage was accumulated", session.totals.inputTokens > 0 && session.totals.outputTokens > 0, JSON.stringify(session.totals));
check("session persisted to disk", fs.readdirSync(path.join(home, "projects")).length > 0);
check("streaming events reached the UI layer", events.some((e) => e.type === "block_delta"));
const denyResult = denySession.messages.flatMap((m) => m.blocks).find((b: any) => b.type === "tool_result") as any;
check("ask mode routes the call through the permission gate", permissionAsked > 0, `asked ${permissionAsked} times`);
check("denied write did not touch the disk", !fs.existsSync(path.join(work, "denied.md")));
check("denial was reported back to the model", Boolean(denyResult?.isError) && /denied/i.test(denyResult?.output ?? ""), denyResult?.output);

check("status returned to idle", events.at(-1)?.type === "status" || events.some((e) => e.type === "status" && e.state === "idle"));

fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");
// Let the loop drain on its own — process.exit() here trips a libuv assertion on Windows.
process.exitCode = failures ? 1 : 0;
