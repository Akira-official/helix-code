import type { SkillDef } from "./builtin.js";

/** Kept apart from builtin.ts so its many backticks stay readable. */
export const WRITE_DOCS: SkillDef = {
  name: "write-docs",
  description: "Write or refresh project documentation that someone would actually read.",
  when: "Asked for docs, a README, an architecture note, or after a change that makes existing docs wrong.",
  body: [
    "# Documentation",
    "",
    "## Before writing",
    "Read the code first. Documentation written from the request rather than from the codebase is where invented APIs come from. Run codebase_map, open the entry points, and copy the real exported names and the real script names out of package.json.",
    "",
    "## What each file is for",
    "- **README.md** — what this is, how to run it, and how to do the three most common things. First screen: one sentence on what it does, then a copyable install/run block. Not an architecture essay.",
    "- **ARCHITECTURE.md** — how the pieces fit and *why*. Decisions and their trade-offs, constraints that are not visible in the code, and the traps. This is the file that saves the next person a day.",
    "- **CONTRIBUTING.md** — the loop: install, run, test, and the standards that get enforced in review.",
    "- **Module docs** — only where a folder's purpose is not obvious from its name.",
    "",
    "## Rules",
    "- **Every command must be real.** Take them from package.json and run them once. A README whose install command fails is worse than no README.",
    "- **Show, do not describe.** A three-line code block beats a paragraph about the code block.",
    "- **Say why, not what.** The code already says what.",
    "- **No marketing.** No \"seamlessly\", no \"powerful\", no \"simply\". State what it does.",
    "- **Keep it current.** If a change makes a documented command or path wrong, fix the doc in the same turn — a stale doc is a bug.",
    "- **Structure for scanning:** short sections, real headings, a table when comparing things.",
    "- Reference files as paths like src/thing.ts so they are clickable.",
    "",
    "## Finish",
    "Re-read it as someone who has never seen the project. Could they get it running from this file alone? The gap you felt reading it is the thing to write down.",
  ].join("\n"),
};
