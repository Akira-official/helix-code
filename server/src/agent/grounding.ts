import fs from "node:fs";
import path from "node:path";
import type { Message } from "../types.js";

/**
 * Grounding: check what the agent *said* against what it actually *did*.
 *
 * Models finish a coding turn wrong in a handful of specific, checkable ways:
 * they cite a file that does not exist, claim verification they never ran,
 * describe an edit they never made, ship an interface they never rendered, or
 * render it only at the width they happen to be thinking in. Every one of those
 * is a fact — the transcript records each tool call and the filesystem is right
 * there — so a harness that can check them should.
 *
 * A finding is not a refusal. It is fed back as a correction so the model fixes
 * its own answer, once, before the user sees a confident falsehood.
 */

export interface Finding {
  kind: "phantom-path" | "unverified-claim" | "phantom-edit" | "unlooked-ui" | "desktop-only" | "stale-verification";
  detail: string;
}

/** Files whose defects are only visible when the thing is actually rendered. */
const UI_FILE = /\.(html?|css|jsx|tsx|vue|svelte|astro)$/i;

const WRITE_TOOLS = new Set(["write_file", "edit_file", "multi_edit", "apply_patch", "scaffold", "move_file", "copy_file", "delete_file", "make_dir"]);
const VERIFY_TOOLS = new Set(["check_project", "shell", "browser_open", "browser_act", "review_site", "process_logs", "browser_console"]);

/** Paths the model referenced, e.g. src/app.ts or web/src/App.tsx:42 */
function citedPaths(text: string): string[] {
  const out = new Set<string>();
  const re = /(?:^|[\s`("'[])([\w.-]+(?:\/[\w.-]+)+\.[a-zA-Z][\w]{0,9})(?::\d+)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const p = m[1];
    // Skip URLs, package specifiers and obvious non-paths.
    if (/^https?:/.test(p) || p.startsWith("@") || p.includes("://")) continue;
    if (/^(node_modules|https?)\//.test(p)) continue;
    out.add(p);
  }
  return [...out].slice(0, 25);
}

const CLAIMS_VERIFICATION =
  /\b(tests? (?:now )?pass|all tests pass|test suite passes|builds? (?:cleanly|successfully)|type ?checks? (?:cleanly|passes)|no errors|verified|confirmed working|works now|renders correctly|i (?:ran|checked|verified|tested))\b/i;

const CLAIMS_EDIT =
  /\b(i (?:updated|added|created|changed|fixed|removed|renamed|wrote|implemented|refactored)|(?:updated|added|created|fixed|removed) (?:the |a |an )?(?:file|function|component|test|route|method))\b/i;

export interface TurnFacts {
  toolsUsed: Set<string>;
  /** paths this turn created or deleted, which may legitimately not exist now */
  touched: Set<string>;
  /** step index of the last write and the last verification, to spot a stale check */
  lastWriteAt: number;
  lastVerifyAt: number;
  /** did this turn change something that has to be looked at to be judged? */
  touchedUi: boolean;
  /** viewports the page was actually rendered at */
  viewports: Set<string>;
}

/** What the agent did since the last user prompt. */
export function factsForTurn(messages: Message[]): TurnFacts {
  const toolsUsed = new Set<string>();
  const touched = new Set<string>();

  // Walk back to the most recent real user prompt (tool results are user-role too).
  let start = messages.length - 1;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    const isPrompt =
      m.role === "user" &&
      !m.synthetic &&
      m.blocks.some((b) => b.type === "text") &&
      !m.blocks.some((b) => b.type === "tool_result");
    if (isPrompt) { start = i; break; }
  }

  let lastWriteAt = -1;
  let lastVerifyAt = -1;
  let touchedUi = false;
  const viewports = new Set<string>();

  for (let i = start; i < messages.length; i++) {
    for (const b of messages[i].blocks) {
      if (b.type === "tool_use") {
        toolsUsed.add(b.name);
        const input: any = b.input ?? {};
        for (const key of ["path", "to", "from", "dir"]) {
          if (typeof input[key] !== "string") continue;
          touched.add(input[key]);
          if (WRITE_TOOLS.has(b.name) && UI_FILE.test(input[key])) touchedUi = true;
        }
        if (WRITE_TOOLS.has(b.name)) lastWriteAt = i;
        if (VERIFY_TOOLS.has(b.name)) lastVerifyAt = i;
        // review_site and browser_open default to desktop when nothing is asked
        // for, which is exactly how a page ships untested on a phone.
        if (b.name === "review_site" || b.name === "browser_open") viewports.add(String(input.viewport ?? "desktop"));
        if (b.name === "browser_act" && input.action === "viewport") viewports.add(String(input.viewport ?? "desktop"));
      }
      if (b.type === "tool_result" && b.detail) {
        const d: any = b.detail;
        if (typeof d.path === "string") touched.add(d.path);
        for (const f of d.files ?? []) if (typeof f === "string") touched.add(f);
      }
    }
  }
  return { toolsUsed, touched, lastWriteAt, lastVerifyAt, touchedUi, viewports };
}

export function checkGrounding(finalText: string, facts: TurnFacts, cwd: string): Finding[] {
  const findings: Finding[] = [];
  if (!finalText.trim()) return findings;

  const usedWrite = [...facts.toolsUsed].some((t) => WRITE_TOOLS.has(t));
  const usedVerify = [...facts.toolsUsed].some((t) => VERIFY_TOOLS.has(t));

  // 1. Files it named that are not there.
  const phantom: string[] = [];
  for (const p of citedPaths(finalText)) {
    const bare = p.replace(/:\d+$/, "");
    if (facts.touched.has(bare)) continue;
    try {
      if (!fs.existsSync(path.resolve(cwd, bare))) phantom.push(bare);
    } catch { /* unreadable path, not a claim */ }
  }
  // One miss is often a typo in prose; several means it is inventing structure.
  if (phantom.length) {
    findings.push({
      kind: "phantom-path",
      detail: `These paths do not exist in the workspace: ${phantom.slice(0, 6).join(", ")}`,
    });
  }

  // 2. Verification it did not perform.
  if (CLAIMS_VERIFICATION.test(finalText) && !usedVerify) {
    findings.push({
      kind: "unverified-claim",
      detail: "The answer claims something was checked, but no command was run and no page was opened this turn.",
    });
  }

  // 3. Edits it did not make.
  if (CLAIMS_EDIT.test(finalText) && !usedWrite) {
    findings.push({
      kind: "phantom-edit",
      detail: "The answer describes changing files, but no file was written this turn.",
    });
  }

  // 4. Interfaces it never looked at.
  //
  // A page can pass every functional check and still be broken in the ways
  // only rendering reveals — a card that never shows its price, a layout that
  // scrolls sideways on a phone. Building UI without opening it is the single
  // most common way this harness ships something visibly wrong.
  const LOOKED = ["review_site", "browser_open", "browser_act", "browser_theme"];
  if (facts.touchedUi && !LOOKED.some((t) => facts.toolsUsed.has(t))) {
    findings.push({
      kind: "unlooked-ui",
      detail:
        "This turn changed an interface but never rendered it. Serve it with browser_serve, then review_site at desktop and mobile, and read what it reports before answering.",
    });
  }

  // 5. Rendered, but only at the width the author happens to use.
  //
  // A header that overlaps its own heading, a filter row that runs off the
  // screen — these are invisible at 1440 and obvious at 390, and they are the
  // most common defect in generated pages.
  if (facts.touchedUi && facts.viewports.size > 0 && !facts.viewports.has("mobile")) {
    findings.push({
      kind: "desktop-only",
      detail: `The interface was only rendered at ${[...facts.viewports].join(", ")}. Review it at mobile too — overlapping headers and horizontal overflow only show up there.`,
    });
  }

  // 6. A check that happened before the last change is not a check.
  if (facts.lastVerifyAt >= 0 && facts.lastWriteAt > facts.lastVerifyAt && CLAIMS_VERIFICATION.test(finalText)) {
    findings.push({
      kind: "stale-verification",
      detail: "The last file was written after the last check ran, so the check did not see the code being described. Run it again.",
    });
  }

  return findings;
}

/** The correction handed back to the model. Specific, and never accusatory. */
export function correctionPrompt(findings: Finding[]): string {
  return [
    "[grounding check — automatic]",
    "Before that answer reaches the user, these claims did not match the record:",
    ...findings.map((f) => `- ${f.detail}`),
    "",
    "Either make it true (open the file, run the check, apply the edit) or correct the answer so it says exactly what you did and did not do. Do not repeat the claim without evidence.",
  ].join("\n");
}
