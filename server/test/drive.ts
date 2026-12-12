/**
 * Dev aid: drive the running Helix server over its own websocket and print a
 * readable transcript. Used to observe how the agent actually behaves on a
 * real task.
 *   npx tsx test/drive.ts <cwd> <modelId> <mode> "<prompt>"
 */
import WebSocket from "ws";

const [cwd, modelId, mode, prompt] = process.argv.slice(2);
const ws = new WebSocket("ws://127.0.0.1:7777/ws");
let sessionId = "";
let started = false;
const t0 = Date.now();
const el = () => `${((Date.now() - t0) / 1000).toFixed(1)}s`;

ws.on("open", () => {});
ws.on("message", (raw) => {
  const ev = JSON.parse(raw.toString());
  switch (ev.type) {
    case "hello":
      ws.send(JSON.stringify({ type: "new_session", cwd, modelId, mode }));
      break;
    case "session":
      if (started) break;
      sessionId = ev.session.id;
      started = true;
      console.log(`[session ${sessionId}] cwd=${ev.session.cwd} model=${ev.session.modelId}`);
      ws.send(JSON.stringify({ type: "prompt", sessionId, text: prompt }));
      break;
    case "block_end": {
      const b = ev.block;
      if (b.type === "text") console.log(`\n${el()} SAY  ${b.text.slice(0, 1200)}`);
      if (b.type === "thinking") console.log(`\n${el()} THINK ${b.text.slice(0, 400)}`);
      if (b.type === "tool_use") console.log(`${el()} CALL ${b.name} ${JSON.stringify(b.input).slice(0, 260)}`);
      if (b.type === "tool_result") console.log(`${el()} ${b.isError ? "ERR " : "OK  "} ${b.name}: ${String(b.output).replace(/\n/g, " ⏎ ").slice(0, 400)}`);
      break;
    }
    case "permission_request":
      console.log(`${el()} PERM ${ev.tool} — auto-allow`);
      ws.send(JSON.stringify({ type: "permission_reply", requestId: ev.requestId, decision: "allow_always" }));
      break;
    case "todos":
      console.log(`${el()} PLAN ${ev.todos.map((t: any) => `[${t.status[0]}] ${t.text}`).join(" | ")}`);
      break;
    case "notice":
      console.log(`${el()} NOTE (${ev.level}) ${ev.message}`);
      break;
    case "status":
      if (ev.state === "idle" && started) { console.log(`\n${el()} — idle —`); setTimeout(() => process.exit(0), 500); }
      if (ev.state === "error") console.log(`${el()} STATUS error ${ev.detail ?? ""}`);
      break;
    case "usage":
      if (ev.context) console.log(`${el()} CTX ${ev.context.used}/${ev.context.limit} · in ${ev.totals.inputTokens} out ${ev.totals.outputTokens}`);
      break;
  }
});
ws.on("error", (e) => { console.error("ws error", e.message); process.exit(1); });
setTimeout(() => { console.log("\n[driver timeout]"); process.exit(2); }, Number(process.env.DRIVE_TIMEOUT ?? 900_000));
