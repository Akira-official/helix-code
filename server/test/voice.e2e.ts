/**
 * Exercises the voice path end to end through the running server:
 * browser -> /live -> Gemini Live -> audio + transcripts back.
 * Requires `npm run dev` (or a built server) to be listening.
 */
import "../src/env.js";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import WebSocket from "ws";

const PORT = process.env.HELIX_PORT || 7777;

const projects = path.join(os.homedir(), ".helix", "projects");
const sessionFile = fs.existsSync(projects)
  ? fs.readdirSync(projects).flatMap((d) => {
      const dir = path.join(projects, d, "sessions");
      return fs.existsSync(dir) ? fs.readdirSync(dir).map((f) => path.join(dir, f)) : [];
    })[0]
  : undefined;
if (!sessionFile) { console.log("No session on disk — open the UI once, then rerun."); process.exit(0); }
const sessionId = JSON.parse(fs.readFileSync(sessionFile, "utf8")).id;

const ws = new WebSocket(`ws://127.0.0.1:${PORT}/live`);
let ready = false;
let audioChunks = 0;
let audioBytes = 0;
const transcript: string[] = [];

const done = (code: number) => { try { ws.close(); } catch {} process.exitCode = code; };

ws.on("open", () => ws.send(JSON.stringify({ type: "start", sessionId })));
ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString());
  if (m.type === "ready") {
    ready = true;
    console.log(`  ready — ${m.model} · voice ${m.voice}`);
    ws.send(JSON.stringify({ type: "text", text: "Say the words HELIX ONLINE and nothing else." }));
  }
  if (m.type === "audio") { audioChunks++; audioBytes += m.data.length; }
  if (m.type === "transcript" && m.who === "helix") transcript.push(m.text);
  if (m.type === "error") { console.log("  error:", m.message); finish(); }
  if (m.type === "turn_end") finish();
});
ws.on("error", (e: any) => { console.log("  socket error:", e.message); done(1); });

let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  let failures = 0;
  const check = (name: string, ok: boolean, detail = "") => {
    console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
    if (!ok) failures++;
  };
  const said = transcript.join("").trim();
  console.log("");
  check("live session established", ready);
  check("audio streamed back", audioChunks > 3, `${audioChunks} chunks`);
  check("audio is substantial", audioBytes > 20_000, `${audioBytes} b64 chars`);
  check("transcript produced", said.length > 0, said);
  check("model said what it was asked", /helix/i.test(said), said);
  console.log(`\n  chunks: ${audioChunks}  bytes(b64): ${audioBytes}  transcript: "${said}"`);
  console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");
  done(failures ? 1 : 0);
}

setTimeout(() => { console.log("  timed out"); finish(); }, 40_000);
