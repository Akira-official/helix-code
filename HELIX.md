# Working on Helix

Project instructions — Helix reads this file (and `AGENTS.md` / `CLAUDE.md`) at the start of every session and treats it as binding.

## Shape

- `server/` — TypeScript, ESM, Node ≥20, run with `tsx`. Import specifiers end in `.js` even from `.ts` files.
- `web/` — React 18 + Vite, hand-written CSS. No UI framework, no CSS-in-JS, no Tailwind.
- The wire contract lives in `server/src/types.ts` and is mirrored into `web/src/lib/protocol.ts`. **Change both together.**

## Rules

1. **The design system is not optional.** Every colour, size, space and radius comes from `web/src/styles/tokens.css`. Need a value that is not in the system? Add it to the system. That includes text sitting *on* a filled colour — `--on-ink`, `--on-orange` — which is what lets the whole product invert for dark mode without touching a component rule.
2. **White, black, one orange.** Orange means live, active, or primary action. Filled orange buttons use `--orange-deep`; the bright orange fails contrast against white text.
3. **Nothing under 12px.** Enforced by our own reviewer.
4. **After any UI change run `npm run review:self`** — zero errors and zero warnings across every surface at 1440px and 390px, light and dark, or it is not done.
5. **After any harness change run `npm test`** — the mock agent loop, the resilience fixtures and all 55 tools, offline.
6. **Selectors must return stable references.** `useStore(s => s.x ?? [])` allocates a new array every render and will spin `useSyncExternalStore` forever. Use a module-level constant.
7. **Tools fail loudly.** A tool that cannot do exactly what was asked returns an error explaining how to succeed. It never half-does the job.
8. **Never log or return an API key.** `redactProviders` guards the boundary to the browser.

## Hard-won details

These were found by breaking things; do not undo them.

- **A truncated turn delivers nothing at all.** When a model hits its output ceiling mid-`write_file`, the provider discards the whole call — it does not arrive partially. The loop used to read that as "no tool calls, so the turn is over" and report success with nothing on disk. `resumeTruncated` names it and asks for the file in sections; `append_file` is the other half of the fix.
- **The output cap is the model's, not ours.** A hard 16k ceiling truncated any turn that wrote a real file. `outputCap` takes what the model offers, floored at 4k and ceilinged at 32k.
- **A turn of pure thinking is not an answer.** Reasoning models sometimes stream a long thought and stop. The user saw an empty reply and the task simply halted; `resumeEmpty` prompts for an action instead.
- **The 429 is the only honest quota signal.** Our hard-coded free-tier ceilings are guesses that go stale — Gemini 3.5 Flash refused at 20 requests against a table that said 250. `markExhausted` records the refusal, the router stops offering that model, and the turn continues on the next best one.
- **Gemini's thought signature does not always ride on the function call.** An empty text part immediately before it is just as common, and dropping it there means every later turn is rejected with "Function call is missing a thought_signature". Any part carrying one claims the next call; a history that has already lost one is retried with thinking off, which is the only shape Gemini will accept it in.
- **Grounding has to be *called*.** `checkGrounding` existed, was tested, and was never wired into the loop — every finding it could have made went unmade for the life of the harness. `resilience.e2e.ts` now asserts the wiring, not just the function.
- **A cooldown must be persisted.** It lives in `~/.helix/usage.json` alongside the daily counters; in memory alone, every restart spends a fresh request to rediscover a quota that is still gone.
- **Screenshots accumulate.** Twenty browser steps put twenty PNGs in the transcript, each re-sent on every later request. `pruneImages` keeps the last three and leaves a note where the others were.
- **`todo_write` gets its one required field wrong constantly.** A model writing `{title}` instead of `{text}` produced a plan of "undefined" rows the user then watched for the rest of the task. Synonyms are accepted; a genuinely nameless step is rejected loudly.
- **A page opened over `file://` is not the page users get.** fetch, ES modules, localStorage and history all differ. `browser_serve` exists so "I verified it" means something.
- **The rail hides itself below 820px**, and it used to take the only route into Settings with it. Settings is in the top bar at every width, and the rail is an overlay drawer on narrow windows.

- **Gemini 3.x rejects a turn whose tool call lost its `thoughtSignature`** (HTTP 400). The signature rides on the `tool_use` block and is replayed verbatim. Gemma tolerates its absence; Gemini does not.
- **Gemma accepts `includeThoughts` but rejects `thinkingBudget`.** The provider omits the budget for `gemma*` and retries once without `thinkingConfig` if a model complains.
- **Google streams SSE with `\r\n\r\n`.** `util/sse.ts` accepts either separator; assuming `\n\n` yields a silently empty stream.
- **PowerShell `-Command` exits 0 even when the program it ran failed.** `shellTools.ts` appends an explicit `exit $LASTEXITCODE`, otherwise the agent "verifies" broken builds.
- **55 tool schemas cost ~6k tokens.** Models with a small tokens-per-minute allowance get a prioritised core with descriptions stripped (`selectTools`), rather than a 429 on every request.
- **`.env` lives at the repo root but `npm run --workspace server` runs in `server/`.** `src/env.ts` loads both.
- **Lean tool schemas must not delete a property named `description`.** `stripDescriptions` walks the schema structurally; deleting every key called "description" removed `skill_write`'s own argument and Gemini rejected the whole request. `npm run test:tools` asserts every required property is still defined in both modes.
- **The contrast auditor composites alpha.** A 92%-opaque sticky bar used to report black-on-white as 1.1:1. `bgOf` walks up the tree blending translucent layers.
- **Tool names are canonicalised at stream time**, not at execution time, so the transcript, the UI and later provider round trips all agree on which tool ran.
- **The tool-token estimate includes a 12% wire allowance.** Providers wrap each tool in their own envelope, so budgeting against the raw JSON of our structure lets a "trimmed" list overrun the model's per-minute allowance anyway.
- **Mock tests bind to port 0.** A fixed port leaves the suite hostage to any earlier run that did not exit cleanly.
- **Sessions reuse an untouched "New session"** instead of creating one per connecting client; two browser tabs opening at once used to make two.
- **`helixDir()` resolves on every call.** Capturing `process.env.HELIX_HOME` at import time meant the test suite wrote skills, memory and quota counters into the developer's real `~/.helix`. A test asserts the sandbox holds.
- **Killing a background process means killing the tree** (`taskkill /T` on Windows, the process group on POSIX). Killing only the shell leaves the dev server holding its port.
- **Playwright's `requestfailed` event carries the Request, not a Response.** Calling `r.request()` there threw inside the listener and took down the whole browser session on any failed request.
- **Context is per chat, not per model.** `effectiveContext(spec, session)` = the chat's `contextLimit` clamped to `spec.contextWindow`; compaction fires at 72% of *that*. Never compare against `spec.contextWindow` directly.
- **A turn can be larger than the whole per-minute quota.** The rate limiter used to wait for room that could never exist and then throw; it now waits for a clear window, warns, and sends.
- **A grid modal body squashes tall children.** `.modal__body` is a flex column so each section keeps its natural height and only the body scrolls.

## Skills

Built-ins live in `server/src/skills/builtin.ts` (bundled as TypeScript so they always ship). User skills are markdown in `~/.helix/skills`, project skills in `<workspace>/.helix/skills`; project overrides user overrides built-in. Only the one-line index enters the prompt — keep descriptions sharp, because that line is what makes the agent reach for it.

## The browser

One isolated Chromium per session lives in `server/src/browser/session.ts`. The `browser_*` tools and the Preview panel share it deliberately — the user watches the page the agent is on. Frames come from CDP `Page.startScreencast` (jpeg, quality 55, every 2nd repaint ≈ 8KB/frame); casting starts only when a watcher attaches and stops when the last one leaves.

Preview input arrives in *displayed* pixels and is scaled to page pixels in the client before being replayed through `page.mouse` / `page.keyboard`.

## Performance

- **The store notifies once per animation frame.** State applies immediately; `requestAnimationFrame` coalesces the notify. A streaming turn is 50–100 messages a second and the screen only refreshes 60 times.
- **Finished turns are `React.memo`'d** — `AssistantMessage`, `UserMessage`, `ToolCard` and `Markdown`. Only the live turn re-renders.
- **Session writes are debounced** (400ms, flushed on turn end and shutdown). With a 1M-token window the transcript is megabytes; writing it per tool call made every step pay for the whole history.
- **Frames bypass React** — the preview assigns `img.src` imperatively.

## Agent subsystems

- `agent/router.ts` — picks a model per task kind, scoring capability against remaining free-tier budget. Local and instant; no probe request. `AUTO_MODEL` is a routing setting, not a model, so `resolveModel("auto")` throws by design.
- `agent/policy.ts` — judges each tool call as routine / notable / dangerous. Autonomy levels consult it; adding a tool without a case gets "notable", which asks. That default is deliberate.
- `store/checkpoints.ts` — one checkpoint per turn; every mutating filesystem tool calls `recordOriginal` before it writes. First call per path wins, so it stays cheap.
- Steering lands between steps, never mid-request: `AgentRunner.steer` queues, and the loop drains the queue at the top of each iteration.

## Commands

```bash
npm run dev          # api :7777 + ui :5173
npm test             # mock agent loop + every tool + the small-model simulation, offline
npm run test:live    # real model fixes a real bug
npm run test:ui      # real model builds and reviews a page
npm run test:small   # a clumsy 4B-style model must still ship a clean page
npm run test:preview # in-app browser (server must be running)
npm run test:routing # auto routing picks a real, affordable, capable model
npm run test:voice   # live voice path (server must be running)
npm run test:wire    # drives the running server over its WebSocket
npm run review:self  # audit our own UI
npm run typecheck    # both workspaces
npm run build        # web bundle + server dist
```

## Adding a provider

If it speaks the OpenAI shape it needs no code — add it in Settings as a custom endpoint. Only a genuinely different API (Anthropic's, Google's) justifies a new class in `server/src/providers/`, implementing `stream()` over the normalised `LLMEvent` union.

## Plugins

A plugin is a folder with `helix-plugin.json` declaring `skills` (a directory of .md playbooks) and `mcpServers`. Installed plugins live in `~/.helix/plugins`; local ones are *linked* by absolute path in `~/.helix/plugins.json` so the author can keep editing in place. Plugin skills sit above the built-ins and below the user's own, and plugin MCP servers are namespaced `<plugin>:<server>` and run with the plugin folder as their working directory.

## Adding a skill

Add a `SkillDef` to `BUILTIN_SKILLS`. Descriptions are load-bearing: they are the only part the model sees before deciding. Keep bodies under ~3kB — a skill that does not fit in a small model's context defeats its own purpose.

## Adding a tool

Add a `ToolDef` in `server/src/tools/`, register it in `BUILTIN_TOOLS`, and set `mutating: true` if it changes anything — that flag alone decides permission prompts and read-only modes. Give it a `summarize()`; that string is what the user sees when it asks for permission. Then add a case to `server/test/tools.e2e.ts` — the coverage check fails on any unexercised tool.

## Adding a model

`server/src/models.ts`. Include `limits` for free tiers so the rate limiter can protect the session, and set `supportsVision` / `supportsAudio` / `supportsThinking` honestly — the system prompt tells the model what it can and cannot do based on those flags.
