# Helix

A coding harness. Not a model — the thing *around* the model: the loop, the tools, the memory, the taste, the voice, and an interface you would keep open all day.

Point Helix at a project, give it a key (a free Gemini one is enough), and it reads your code, edits it, runs your build, opens what it built in a real browser, looks at the screenshot, and fixes what it finds.

```bash
npm install
cp .env.example .env      # or paste keys into Settings
npm run dev               # api :7777 · ui :5173
```

Then open **http://127.0.0.1:5173**, click the folder at the bottom of the rail to choose a project, and start.

Single process instead: `npm run build && npm start` serves UI and API together on `:7777`.

---

## What it can do

**55 built-in tools**, eleven skills, plus any MCP server you connect.

| | |
|---|---|
| **Files** | `read_file` `read_many` `write_file` `append_file` `edit_file` `multi_edit` `apply_patch` `move_file` `copy_file` `delete_file` `make_dir` |
| **Search** | `glob` `grep` `find_symbol` `find_references` `codebase_map` `list_dir` |
| **Execution** | `shell` `shell_background` `process_logs` `process_stop` `check_project` |
| **Git** | `git_status` `git_diff` `git_log` `git_commit` `git_branch` `git_restore` |
| **Browser** | `browser_serve` `browser_open` `browser_act` `browser_find` `browser_eval` `browser_console` `browser_network` `browser_storage` `browser_theme` `browser_close` `review_site` |
| **Skills** | `skill` `skill_write` `scaffold` |
| **Thinking** | `think` `todo_write` `spawn_agent` `spawn_agents` `consult_model` |
| **Undo** | `restore_checkpoint` |
| **Memory** | `memory_write` `memory_read` `memory_forget` |
| **Multimodal** | `read_media` (images, audio, PDFs) |
| **Web** | `web_fetch` `web_search` `read_docs` |

**It drives a real browser — with devtools — and you watch.** `browser_serve` puts a directory on `http://127.0.0.1` so the agent never "verifies" a page over `file://`, where fetch, ES modules and localStorage all behave differently. `browser_open` loads it in an isolated Chromium (no profile, no cookies, no extensions), indexes every interactive element, and returns a screenshot the model can see. `browser_find` locates a control by the text a user would look for; `browser_act` clicks and types it.

Then the part that turns looking into diagnosing:

- `browser_network` — **every** request with status, type, size and timing, and the response body of any one of them by id. The request that breaks a page is usually a 200 carrying the wrong payload, not a 404.
- `browser_storage` — read, write and clear localStorage, sessionStorage and cookies. This is how "the cart persists" stops being a claim: add an item, read the store, reload, read it again.
- `browser_console` — everything logged since the page opened, including unhandled promise rejections, which reach neither `pageerror` nor `console.error` on their own.
- `browser_theme` — emulate the OS dark-mode preference and re-render, because contrast fails there far more often than in light.

The **Browser** tab in the inspector attaches to that *same page*: live frames from Chrome's own screencast at ~15fps and 8KB a frame, a URL bar, back and reload, device switching (1440 · 834 · 390), a light/dark toggle, and console, network and storage drawers — click a request to read what came back. Clicks and typing are forwarded into the real page. Watch the agent work, or take the controls yourself; it is the same browser either way.

**It reads the docs instead of guessing.** `read_docs` resolves a package out of `node_modules` and returns its README and the exported surface of its `.d.ts` — so the answer matches the version this project actually has installed, not the latest release. Not installed? It falls back to the npm registry, to a documentation site's `llms.txt` index, and to MDN for web platform APIs.

**It reviews its own design.** `review_site` audits contrast ratios, viewport overflow, tap-target sizes, heading order, type-system sprawl, broken images, layout shift, console errors and failed requests — at either colour scheme — and hands back the screenshot. In our own test the agent built a pricing page, reviewed it five times, and fixed every defect before stopping.

**It remembers.** Anything it learns about a project — architecture, conventions, traps, decisions — goes into `memory_write` and is waiting in the system prompt of every future session in that workspace.

**It can ask for a second opinion.** `consult_model` puts the question to a model from a different family when a call is genuinely close or a bug has survived two fixes.

**It has skills.** A skill is a playbook — building a website, reviewing a design, debugging, refactoring, writing tests, accessibility, performance, git workflow. Only the one-line descriptions sit in the prompt; the body loads when the agent calls `skill`. Write your own in Settings → Skills, drop markdown into `~/.helix/skills` or `<project>/.helix/skills`, or let the agent save what it worked out with `skill_write`.

**It scaffolds.** `scaffold` writes a complete, tokenised, accessible starting point — static site, React app or Node API — in one call, so no model has to hand-write boilerplate.

**It talks.** Press **Voice** and you are on a call with Gemini Live. Speak normally; when you ask for engineering work the voice model hands a written instruction to the full agent, which runs with every tool, and then reports the result back out loud.

---

## Grounding

The ways a coding turn ends wrong are specific and checkable, so Helix checks them before the answer reaches you:

- **A file it cited that is not there.** Paths in the final answer are resolved against the workspace.
- **Verification it never ran.** "All tests pass" with no command run and no page opened.
- **An edit it never made.** "I added a retry" with no file written this turn.
- **An interface it never rendered.** A page can pass every functional check and still show no price on the card. If the turn wrote HTML, CSS or a component and never opened it, that is a finding.
- **A page rendered only at desktop.** Overlapping headers and sideways scroll are invisible at 1440 and obvious at 390.
- **A check that ran before the last edit.** A verification the changed code never saw is not a verification.

A finding is not a refusal — it goes back to the model once, naming the specific mismatch, so it either makes the claim true or corrects the answer before you read it.

## Small and local models

A 4B model does not fail because it cannot code; it fails because the harness punishes small mistakes. Helix removes that punishment:

- **A lean brief.** Models under ~14B (or with a context under 32k) get a short, imperative system prompt instead of the full standards document, with pointers to the skills that carry those standards.
- **A trimmed toolset.** Tool schemas are shrunk and prioritised to fit the model's token budget rather than eating it.
- **Tool-call repair.** `readFile` resolves to `read_file`; `{"file": …}` becomes `{"path": …}`; arguments arriving as a JSON string, wrapped in `{"arguments": …}`, or with trailing commas are all repaired — and the correction is reported back so the next call is right.
- **Inline calls honoured.** A model that writes ```json {"tool": …} instead of emitting a tool call still gets its call executed.
- **Scaffolds over generation.** One `scaffold` call beats a thousand hand-written tokens.

`npm run test:small` proves it: a mock model with every one of those bad habits produces a landing page that renders clean at 1440px and 390px with zero console errors.

## Context

Every chat gets a **1M token working window** by default, set per chat from the meter in the composer (128k · 256k · 512k · 1M). The meter fills as the transcript grows and turns orange, then red, as it approaches the compaction point.

Two honest caveats, both handled in the UI rather than hidden:

- **The model's ceiling wins.** Ask for 1M on Gemma 4 (262k) and you get 262k — the picker says so rather than pretending. Gemini 3.x Flash genuinely does 1M.
- **A free tier meters tokens per minute.** A 400k-token turn is bigger than Gemini 3.5 Flash Lite's whole 250k/min allowance; Helix waits for a clear window, tells you the turn is oversized, and sends it rather than deadlocking waiting for room that can never exist.

At 72% of the working window Helix summarises the *middle* of the conversation — the opening request and the recent turns stay verbatim, and the summary keeps decisions, file paths, commands and outcomes.

## Working with you, not around you

**It plans before it touches anything.** Anything past a one-file change starts with a written plan — outcomes, not activities, each with an *acceptance* line saying how the agent will know that step is genuinely done. The Plan panel shows where it is, what counts as done, and what it found.

**Steering, not stopping.** Type while it is working and your message becomes guidance that lands before the next step. No stopping the run to correct a detail.

**Checkpoints.** Every turn opens one automatically, recording the original bytes of each file the moment before it changes. Restore puts everything back — files rewritten, files deleted, files created — from the Changes panel or by asking. It works in folders that are not git repositories and never touches your index or stash.

**Autonomy that understands risk.** Three levels, not a switch:

| | |
|---|---|
| **Ask** | Confirm every change. |
| **Auto** *(default)* | Editing files in the workspace runs. Installing dependencies, git operations, deletes and anything reaching outside the workspace still ask. |
| **Full** | Never asks. |

Risk is judged per call, not per tool: `git push --force`, `rm -rf`, `curl … | bash` and writes outside the workspace stay gated even on Auto.

**Model routing.** Pick **Auto** in the model picker and Helix chooses per turn — a cheap fast model for a wide search, the strongest one for an architecture call, one that can see for a screenshot — skipping any model whose free-tier budget is spent. Sub-agents are routed the same way, automatically.

**Parallel delegation.** `spawn_agents` runs up to four sub-agents at once, spread across models so they do not queue behind one provider's rate limit. Three searches take the time of one.

## Reasoning

Four levels, switchable per session in the composer:

| | |
|---|---|
| **Quick** | Bias to action. Minimal deliberation. |
| **Standard** | Think before non-trivial steps; verify before reporting. |
| **Deep** | Restate the goal, enumerate approaches with trade-offs, predict failure modes, then re-read its own diff as a reviewer before reporting. |
| **Max** | All of Deep, plus: read every file the change touches, run `find_references` on every symbol it will alter, attack its own plan, consult a second model on close calls, and verify twice — the gates *and* the behaviour. |

The level also sets the extended-thinking budget on models that support one.

---

## Models

Built in: **Anthropic**, **OpenAI**, **DeepSeek**, **Google Gemini + Gemma**, **NVIDIA NIM**, **OpenRouter**, **Ollama**, and **custom** — any OpenAI-compatible base URL you paste in, with models pulled live from its `/models` endpoint.

The free Google tier is the default and is genuinely enough:

| Model | Why | Free limits |
|---|---|---|
| **Gemma 4 31B** | Tools + vision + audio + reasoning, 262k context | 30/min · 16k tokens/min · 14.4k/day |
| **Gemini 3.5 Flash Lite** | 1M context, fast, strong tool use | 15/min · 250k tokens/min · 500/day |
| **Gemini 3 Flash Live** | Voice | unlimited requests · 65k tokens/min |
| **Gemini 2.5 Native Audio** | Voice, more natural | unlimited requests · 1M tokens/min |

Helix **counts those limits locally** and waits out a per-minute window instead of dying on a 429, and it shrinks the tool schema it sends when a model's per-minute budget is too small for the full set — so a free model gets a working toolset rather than an error.

---

## The interface

White paper, black ink, one orange that only ever means *live*. Sessions on the left, conversation in the middle, inspector on the right.

The design system is 8 spacing steps, 7 type sizes, 5 colour roles and 2 shadows, defined once in `web/src/styles/tokens.css`. Helix audits its own UI with its own reviewer — `npm run review:self` reports **zero errors and zero warnings at 1440px and 390px**.

A **thinking orb** carries the agent's state: three soft lobes on a 2D canvas whose motion signature differs for reading, writing, running a command and listening — so you can tell what is happening without reading a word. It renders one static frame when idle and stops entirely when the tab is hidden, and honours `prefers-reduced-motion`.

Both side panels drag to any width (the inspector up to 960px, wide enough to really use the browser), collapse by double-clicking the handle, and remember where you left them. The inspector tracks the plan (with acceptance criteria per step), every file diff, browser reviews with screenshots, and a tool/token/cost log you can filter to failures.

Keyboard: `⌘N` new session · `⌘,` settings · `⌘B` sessions panel · `⌘J` inspector · `⌘L` voice · `i` focus composer · `Enter` send · `Esc` stop.

---

## Modes

| Mode | Tools | For |
|---|---|---|
| **Build** | everything | doing the work |
| **Plan** | read-only | investigate, then propose a concrete plan |
| **Ask** | read-only | questions about the codebase |
| **Review** | read-only + shell | hunting real defects |

Read-only is derived from each tool's own write flag, so a new tool cannot leak into Plan mode by being forgotten in a list.

---

## Autonomy and safety

Mutating tools ask before they run, showing the exact command or diff. Allow once, allow that tool always, or hit **Auto** in the composer and Helix runs unattended — writes, installs, servers, git, the browser — the way you would let a colleague work.

The shell is real: PowerShell by default on Windows, with `shell: "cmd"` or `"bash"` on request, a working directory and environment variables per command, exit codes propagated properly, and destructive patterns screened. Background processes are killed as a whole tree, so stopping a dev server actually frees its port instead of orphaning the node it spawned. Paths are confined to the workspace. Destructive shell patterns are screened. `write_file` refuses to overwrite a file the agent has not read; `edit_file` refuses an ambiguous match rather than corrupting the file. Keys live in `~/.helix/config.json` and are redacted before anything reaches the browser.

---

## Plugins and MCP

**Settings → Tools & MCP.**

A **plugin** is one installable folder — or git repo — that bundles the two things that make a harness yours: skills (how your team works) and MCP servers (what it can reach).

```json
// helix-plugin.json
{
  "name": "acme",
  "description": "Acme's internal workflows",
  "version": "1.0.0",
  "skills": "skills",
  "mcpServers": { "linear": { "command": "npx", "args": ["-y", "linear-mcp"] } }
}
```

Paste a git URL and Helix clones it; paste a local folder and Helix links it in place so you can keep editing. Toggle a plugin off and its skills and servers disappear together. Plugin code is never executed — a plugin contributes markdown and a *declaration* of servers you can read before enabling.

Or add a bare MCP server directly: `npx -y @modelcontextprotocol/server-filesystem .` and its tools join the toolbox as `mcp__<server>__<tool>`. A server that fails to start disables itself with a readable reason instead of breaking the session.

---

## When things go wrong

Free tiers run out, models hit their output ceiling, providers change their minds. None of that should cost you a turn's work:

- **A truncated turn is not a finished turn.** When a model runs out of output tokens mid-call, the partial tool call is discarded by the provider — a 1,200-line `write_file` simply vanishes. Helix names what happened and asks for the file in sections instead, which is what `append_file` is for.
- **An empty turn is not an answer.** A model that spends its whole turn thinking and emits nothing gets prompted to act, not accepted.
- **A spent quota moves the work.** The first honest signal that a free tier is gone is the 429 itself, so Helix records it, stops offering that model to the router, and continues the same task on the next best one. A model that cannot be reached at all — Ollama listed as available because it needs no key, but not running — is treated the same way.
- **A refusal outlives the process.** Cooldowns are written to `~/.helix/usage.json`, so restarting does not rediscover the same wall by spending another request on it.
- **Old screenshots are dropped.** Driving a page for twenty steps attaches twenty full-page PNGs, each re-sent on every later request. Helix keeps the last three and leaves a note where the others were.

`npm run test:resilience` reproduces every one of those against a fixture server, offline.

## Tests

```bash
npm test              # mock agent loop + resilience + all 55 tools + the small-model simulation
npm run test:resilience  # truncation, empty turns, quota failover, grounding, thought signatures
npm run test:live     # real model: find a bug, fix it, prove it with the project's tests
npm run test:ui       # real model: build a page, review it in a browser, fix what it sees
npm run test:small    # a clumsy 4B-style model must still ship a clean page
npm run test:preview  # the in-app browser: frames, viewport switching, real clicks
npm run test:routing  # auto model routing, against your real provider list
npm run test:voice    # the live voice path, end to end
npm run test:wire     # drives the running server over its WebSocket
npm run review:self   # audit our own UI at desktop and mobile, light and dark
```

`npm test` is offline and deterministic. The live tests need a Gemini key and skip themselves without one. All of them verify **independently** — they re-run the project's tests and re-render the page rather than trusting the transcript.

---

## Layout

```
server/
  src/providers/   anthropic · openai-compatible · gemini (+ gemma)
  src/skills/      built-in playbooks + the user/project skill loader
  src/tools/       files · search · shell · git · browser · memory · media · skills · mcp
  src/agent/       the loop, the prompt, compaction, sub-agents, tool-call repair, grounding
  src/browser/     the isolated browser: sessions, screencast, input, static serving
  src/live/        Gemini Live voice session
  src/store/       config, sessions, project memory (~/.helix)
  src/util/        SSE reader, free-tier rate limiter and model cooldowns
  test/            end-to-end suites: tools, loop, resilience, small models, UI
web/
  src/styles/      the design system
  src/state/       socket client and store
  src/components/  rail · thread · composer · inspector · voice · settings
```

## Author

Rudranshu Ray Chandra ([@Akira-official](https://github.com/Akira-official)), Vyoma Group.

## License

[MIT](LICENSE)
