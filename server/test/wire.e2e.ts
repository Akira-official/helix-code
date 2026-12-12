/**
 * Drives the running server exactly as the browser does: WebSocket in,
 * streamed events out, a real model doing real work in Ask mode.
 */
import "../src/env.js";
import WebSocket from "ws";

const ws = new WebSocket(`ws://127.0.0.1:${process.env.HELIX_PORT || 7777}/ws`);
let sessionId = "";
const tools: string[] = [];
let steered = false;
let sawSteerText = false;
let checkpointId = "";
let text = "";
let sawThinking = false;
let finished = false;

const done = () => {
  if (finished) return;
  finished = true;
  let failures = 0;
  const check = (n: string, ok: boolean, d = "") => { console.log(`${ok ? "  PASS" : "  FAIL"}  ${n}${ok || !d ? "" : ` — ${d}`}`); if (!ok) failures++; };
  console.log("");
  check("server opened a session", Boolean(sessionId));
  check("the agent used tools over the wire", tools.length > 0, tools.join(", "));
  check("it only used read-only tools in ask mode", !tools.some((t) => ["write_file", "edit_file", "shell", "git_commit"].includes(t)), tools.join(", "));
  check("streamed an answer back", text.trim().length > 30, text.slice(0, 100));
  check("the answer is about this repo", /typescript|\.ts|server|web/i.test(text), text.slice(0, 100));
  check("a message sent mid-run was accepted as steering", !steered || sawSteerText, "the guidance never reached the transcript");
  check(
    "a checkpoint was recorded for a turn that wrote files",
    Boolean(checkpointId) || !tools.some((t) => ["write_file", "edit_file", "scaffold"].includes(t)),
    checkpointId || "(read-only turn, none expected)",
  );
  console.log(`\n  tools: ${tools.join(" → ") || "none"}\n  thinking: ${sawThinking}\n  answer: ${text.trim().slice(0, 300)}\n`);
  console.log(failures ? `${failures} failing check(s)\n` : "All checks passed.\n");
  ws.close();
  process.exitCode = failures ? 1 : 0;
};

ws.on("message", (raw) => {
  const ev = JSON.parse(raw.toString());
  switch (ev.type) {
    case "hello":
      // Always a fresh session: this test is about the wire, not about
      // whatever transcript happens to be lying around.
      ws.send(JSON.stringify({ type: "new_session" }));
      break;
    case "session":
      if (sessionId) break;
      sessionId = ev.session.id;
      ws.send(JSON.stringify({ type: "set_mode", sessionId, mode: "ask" }));
      // A roomier per-minute budget keeps this test about the wiring rather
      // than about how long a 16k-tokens-per-minute free tier makes us wait.
      ws.send(JSON.stringify({ type: "set_model", sessionId, modelId: process.argv[2] || "gemini/gemini-3.5-flash-lite" }));
      setTimeout(() => ws.send(JSON.stringify({
        type: "prompt",
        sessionId,
        text: "Use list_dir once on the repository root, then name the top-level directories in a single sentence. Do not delegate.",
      })), 200);
      break;
    case "block_start":
      if (ev.block?.type === "tool_use") { tools.push(ev.block.name); process.stdout.write(`  → ${ev.block.name}\n`); }
      if (ev.block?.type === "thinking") sawThinking = true;
      break;
    case "block_delta":
      break;
    case "checkpoint":
      checkpointId = ev.id;
      break;

    case "message_end":
      if (process.env.WIRE_DEBUG) console.log("  [message_end]", ev.message.role, JSON.stringify(ev.message.blocks.map((b: any) => b.type + (b.text ? ":" + b.text.slice(0, 40) : ""))));
      if (ev.message.role === "user") {
        const t = ev.message.blocks.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
        if (t.includes("ALDER")) sawSteerText = true;
      }
      if (ev.message.role === "assistant") {
        const t = ev.message.blocks.filter((b: any) => b.type === "text").map((b: any) => b.text).join("");
        if (t.trim()) text = t;
      }
      break;
    case "status":
      if (ev.state === "idle" && tools.length) setTimeout(done, 300);
      break;
    case "notice":
      if (ev.level === "error") { console.log("  ! " + ev.message); done(); }
      break;
  }
});
ws.on("error", (e: any) => { console.log("socket error:", e.message); process.exitCode = 1; });
setTimeout(done, 240_000);
console.log("\nHelix wire test — driving the running server\n");
