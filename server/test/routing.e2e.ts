/**
 * Auto routing against the real provider list: the router must pick a model
 * that exists, is affordable, and can actually run the job — and the loop must
 * then drive it end to end.
 */
import "../src/env.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "helix-route-"));
const work = path.join(tmp, "workspace");
fs.mkdirSync(work, { recursive: true });
fs.writeFileSync(path.join(work, "notes.txt"), "alpha\nbeta\ngamma\n");

const { loadConfig } = await import("../src/store/config.js");
if (!loadConfig().providers.find((p) => p.kind === "gemini")?.apiKey) {
  console.log("No GEMINI_API_KEY configured — skipping the routing test.");
  process.exit(0);
}
loadConfig().autonomy = "full";

const { route, inferKind } = await import("../src/agent/router.js");
const { AgentRunner } = await import("../src/agent/loop.js");
const { createSession } = await import("../src/store/sessions.js");

let failures = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`${ok ? "  PASS" : "  FAIL"}  ${name}${ok || !detail ? "" : ` — ${detail}`}`);
  if (!ok) failures++;
};

console.log("\nHelix routing test\n");

const search = route("search");
const architect = route("architect");
const vision = route("vision", { requireVision: true });
console.log(`  search    -> ${search?.spec.label} (${search?.reason})`);
console.log(`  architect -> ${architect?.spec.label} (${architect?.reason})`);
console.log(`  vision    -> ${vision?.spec.label} (${vision?.reason})\n`);

check("routing returns a usable model for a search", Boolean(search?.spec.available !== false));
check("routing returns a model for architecture", Boolean(architect));
check("a vision request routes to a model that can see", vision?.spec.supportsVision === true, vision?.spec.label);
check("routing never returns the auto pseudo-model", ![search, architect, vision].some((r) => r?.spec.id === "auto"));
check("routing never returns a live/voice model", ![search, architect, vision].some((r) => r?.spec.live));

// And the loop must actually run with modelId "auto".
const session = createSession(work, "auto", "ask");
const used: string[] = [];
const runner = new AgentRunner(session, {
  emit: (ev: any) => {
    if (ev.type === "message_end" && ev.message.role === "assistant" && ev.message.model) used.push(ev.message.model);
    if (ev.type === "notice" && ev.level !== "info") console.log("  ! " + ev.message);
    if (ev.type === "status" && ev.state === "error") console.log("  ! status error: " + (ev.detail ?? ""));
  },
  requestPermission: async () => "allow",
});

await runner.run("Read notes.txt and reply with its three words on one line. Use one tool call.");
const answer = [...session.messages].reverse().find((m) => m.role === "assistant" && m.blocks.some((b) => b.type === "text"));
const text = answer?.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("") ?? "";

check("the loop ran a turn on auto", used.length > 0, used.join(", "));
check("it resolved to a concrete model, not 'auto'", used.every((m) => m !== "auto"), used.join(", "));
check("it read the file and answered", /alpha/i.test(text) && /gamma/i.test(text), text.slice(0, 120));
check("usage was attributed", (session.totals.inputTokens ?? 0) > 0);

console.log(`\n  model used: ${[...new Set(used)].join(", ")}\n  answer: ${text.trim().slice(0, 160)}`);
fs.rmSync(tmp, { recursive: true, force: true });
console.log(failures ? `\n${failures} failing check(s)\n` : "\nAll checks passed.\n");
process.exitCode = failures ? 1 : 0;
