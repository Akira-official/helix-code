/**
 * Built-in skills.
 *
 * A skill is a compact, reusable playbook the agent loads on demand. Only the
 * one-line descriptions live in the system prompt; the body costs tokens only
 * when the `skill` tool actually pulls it. That is what lets a small local model
 * punch far above its weight: it does not need to know how to build a good
 * website, it needs to know that a playbook for it exists.
 */

export interface SkillDef {
  name: string;
  description: string;
  when: string;
  body: string;
}

export const BUILTIN_SKILLS: SkillDef[] = [
  {
    name: "build-website",
    description: "Build a static site or landing page that looks designed rather than generated.",
    when: "The user asks for a website, landing page, portfolio, docs page, dashboard mockup or any standalone HTML.",
    body: `# Building a website

## Order of work
1. Write the whole page in **one file first** (\`index.html\` with a \`<style>\` block) unless the user asked for a framework. One file is easier to review, and easier to split later.
2. Define the design system at the top of the CSS, before any component rule.
3. Write the markup semantically: \`header\`, \`nav\`, \`main\`, \`section\`, \`footer\`, one \`h1\`.
4. Serve it with \`browser_serve\`, then review_site the http URL it returns, at desktop **and** mobile. Fix everything it reports. Repeat until clean.
5. Anything interactive gets walked, not glanced at — see "Prove it works" below.

## The design system — copy this shape, choose your own values
\`\`\`css
:root {
  /* one accent, a neutral ramp, nothing else */
  --bg: #ffffff;
  --surface: #f7f6f3;
  --ink: #12110f;
  --ink-2: #3b3934;
  --muted: #6b6862;      /* must pass 4.5:1 on --bg */
  --line: #e6e2d9;
  --accent: #c2410c;     /* used for ONE thing per screen */

  --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 24px; --s6: 32px; --s7: 48px; --s8: 72px;

  --text-sm: 13px; --text: 16px; --text-lg: 19px; --text-xl: 26px; --text-2xl: 38px; --text-3xl: 56px;

  --radius: 10px;
  --shadow: 0 1px 2px rgba(0,0,0,.04), 0 12px 32px -16px rgba(0,0,0,.18);
}
\`\`\`
Then compose **only** from those variables. A hard-coded \`#333\` or \`margin: 17px\` is a bug.

## Layout
- One container: \`max-width: 1120px; margin-inline: auto; padding-inline: var(--s5);\`
- Sections get vertical rhythm from one scale: \`padding-block: var(--s8)\`.
- Grids: \`display:grid; gap: var(--s5); grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));\` — this is responsive without a media query.
- Body text \`max-width: 68ch\`.

## Type
- Body 16–17px, \`line-height: 1.6\`. Headings \`line-height: 1.1\`, \`letter-spacing: -0.02em\`.
- Two weights carry almost everything: 400 for prose, 600 for headings and labels.
- One family, or one family plus a mono for code. Never three.

## Required states
Every interactive element needs: \`:hover\`, \`:focus-visible\` (a real visible ring), \`:active\`, and \`[disabled]\`. Every list needs an empty state. Every form needs an error state.

\`\`\`css
a:focus-visible, button:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}
@media (prefers-reduced-motion: reduce) { * { animation: none !important; transition: none !important; } }
\`\`\`

## Images

Hotlinking a random stock photo is the fastest way to ship a lamp shop illustrated with a games controller: you cannot see the URL you are guessing at, and it can change or disappear. Prefer, in order:

1. **Draw it.** An inline SVG or a CSS gradient block you author is on-brand, weightless, offline, and always the right subject.
2. **A real asset the user gave you**, referenced by its real path.
3. **A stock URL only if you have opened the page and looked at the picture.** If you cannot see images, do not use one.

Every image gets meaningful alt text, explicit width and height (or an aspect-ratio box) so nothing jumps as it loads, and lazy loading below the fold.

## Prove it works

A screenshot proves layout and nothing else. For any page with behaviour — a cart, a filter, a form, a toggle — walk the real path before you call it done:

1. \`browser_serve\` the directory, then \`browser_open\` the URL it returns. Never \`file://\`: fetch, ES modules and localStorage all behave differently there, so a page verified that way can still be broken for every real visitor.
2. \`browser_find\` the control by the text a user would look for, then \`browser_act\` to click or type it.
3. Check the effect really happened — the badge count, the running total, the new row — in the snapshot that comes back.
4. \`browser_storage\` to confirm anything that claims to persist. Then reload and read it again.
5. \`browser_console\` at the end. A page that looks right with a red console is not finished.
6. \`browser_network\` if anything loads late or not at all, and read the body of the request that looks wrong.

## Do not ship
Purple-to-blue gradients. Glassmorphism as decoration. An emoji in every heading. Three shadows on one card. A hero that is centred text on a blurred blob. \`border-radius\` identical on every element regardless of size. Lorem ipsum in delivered work.

## Finish
- Real content, not placeholders. Invent plausible copy rather than "Feature one".
- \`<title>\`, \`<meta name="viewport">\`, \`<html lang>\`, and alt text on every image.
- Then review_site at 1440 and 390. Zero errors before you say it is done.`,
  },

  {
    name: "design-review",
    description: "Judge an interface like a design lead and produce specific, fixable notes.",
    when: "After building or changing UI, or when the user asks whether something looks good.",
    body: `# Design review

Open the thing first (review_site or browser_open). If you can see images, actually study the screenshot before writing a word.

Work through these in order, and write each finding as **what is wrong → why it reads badly → the specific fix**.

1. **Hierarchy.** Squint. What do you see first, second, third? If everything is the same weight, the page has no argument. Fix with size, weight and colour — not with more colour.
2. **Rhythm.** Are the gaps from one scale, or invented per component? Inconsistent spacing is the single loudest "generated" tell.
3. **Alignment.** Do edges line up down the page? Is there a grid, or is each section its own idea?
4. **Colour discipline.** Count the colours. One accent, used for one job. If the accent appears five times, it means nothing.
5. **Type.** Count the sizes. More than six on a page is sprawl. Check measure (45–85 characters) and line-height (1.5–1.65 body).
6. **Density.** Is whitespace doing work, or is the page just empty? Related things close, unrelated things far.
7. **States.** Hover, focus-visible, active, disabled, loading, empty, error, very long content, very short content.
8. **Contrast.** 4.5:1 body, 3:1 large text and UI borders. The audit reports the numbers; do not argue with them.
9. **Motion.** Only on user-caused state changes, 120–220ms, ease-out, and respects prefers-reduced-motion.
10. **Mobile.** 390px wide: no horizontal scroll, targets ≥44px, nothing clipped, reading order still sane.

End with the three changes that would improve it most, ranked. Then make them.`,
  },

  {
    name: "debug",
    description: "Find the actual cause of a bug instead of guessing at patches.",
    when: "Something is broken, throwing, failing a test, or behaving differently than expected.",
    body: `# Debugging

## 1. Reproduce it
Run the failing thing yourself and capture the real output. A bug you have not reproduced is a rumour. If the user reported it, reproduce their exact case first.

## 2. Read the error properly
The stack names a file and a line. Open it. Read ten lines either side. Most "mysterious" bugs are stated plainly in the message.

## 3. Three hypotheses, written down
Use \`think\`. Force yourself to name at least two candidates, because the first idea is often the availability heuristic, not the cause:
- What changed recently? (\`git_log\` on the file, \`git_diff\`)
- Is the data what you assume? (log it, or read the producer)
- Is the control flow what you assume? (find_references on the function)

## 4. Discriminate
Pick the observation that would rule out one hypothesis. Add one log line, run one command, read one file. Do not "fix" anything yet.

## 5. Fix the cause
- If your fix is a guard against a symptom (\`if (!x) return\`), ask why \`x\` was missing. Usually the real bug is upstream.
- Change one thing at a time.

## 6. Prove it
Re-run the original repro. Then run the wider test suite (check_project) to see what you broke.

## Stop rules
- **Two failed fixes:** your model of the system is wrong. Go back to reading code, widen the search, or use consult_model.
- **Three failed fixes of the same shape:** stop and tell the user what you have ruled out and what you would try next.`,
  },

  {
    name: "code-review",
    description: "Review a diff for real defects with concrete failure scenarios.",
    when: "The user asks for a review, or before committing a substantial change.",
    body: `# Code review

Read the diff (\`git_diff\`), then read the *surrounding* code — a diff alone hides most defects.

Hunt in this order. Each finding needs the inputs or state that produce a wrong result; a finding you cannot make fail is a preference, and preferences go last or not at all.

1. **Correctness** — off-by-one, inverted condition, wrong variable, unit mismatch (seconds vs milliseconds), timezone, floating point money.
2. **Unhandled paths** — empty array, null, network failure, non-200, cancelled request, permission denied.
3. **Concurrency** — two callers at once, a stale closure, an await between check and use, an unawaited promise.
4. **Resource safety** — unclosed handles, listeners never removed, unbounded arrays and caches.
5. **Security** — input reaching a shell/SQL/HTML sink, secrets in logs, missing authorisation on a mutating path, path traversal.
6. **Contract drift** — a changed signature whose call sites were not updated (\`find_references\`), a widened type, a removed field a consumer still reads.
7. **Tests** — does the new test actually fail without the fix? Assertions that can never fail are decoration.

Rank by severity. Say plainly when nothing serious is wrong; manufacturing findings to look thorough wastes the reviewer's trust.`,
  },

  {
    name: "refactor-safely",
    description: "Restructure code without changing behaviour or breaking callers.",
    when: "Renaming, extracting, moving or reshaping existing code.",
    body: `# Refactoring safely

1. **Pin behaviour first.** Is there a test that would catch a mistake? If not, write one before you touch anything.
2. **Map the blast radius.** \`find_references\` on every symbol you will rename or move. Count the call sites before you start.
3. **One mechanical step at a time.** Rename, then run checks. Extract, then run checks. Never rename *and* change logic in the same edit — if something breaks you will not know which half did it.
4. **Keep the diff readable.** Move a file, or change its contents. Doing both hides the real change from review.
5. **Delete the old path.** A refactor that leaves the previous implementation behind has doubled the maintenance instead of reducing it.
6. **Verify.** check_project, then run the thing.

If the refactor grows past what was asked, stop and tell the user what you found instead of quietly rewriting their codebase.`,
  },

  {
    name: "write-tests",
    description: "Write tests that would actually catch the bug they are supposed to catch.",
    when: "Adding tests, or asked to prove a fix works.",
    body: `# Writing tests

Match the project's existing framework and file layout. Do not introduce a second test runner.

**A test earns its place by failing.** After writing one, break the implementation on purpose and confirm the test goes red. If it stays green, it tests nothing.

Cover, in this order:
1. The behaviour the user actually cares about (the happy path, asserted on the real output).
2. The boundary: empty, one, many, maximum, zero, negative.
3. The failure: bad input, network error, missing permission — assert on the error, not just that it throws.
4. The regression: the exact case from the bug report, named after it.

Rules:
- One reason to fail per test. A test asserting eight things tells you nothing when it breaks.
- Name the test after the behaviour: \`applies percentage discounts, not absolute ones\`.
- No sleeps. Await the real signal.
- No mocking the thing under test. Mock the network boundary, not your own function.`,
  },

  {
    name: "small-model",
    description: "Operating rules for small or local models — shorter loops, fewer tokens, more scaffolding.",
    when: "You are running on a model under ~14B parameters or a context under 32k tokens.",
    body: `# Running lean

You have limited context and limited reasoning depth. Compensate with discipline, not with cleverness.

## Rules
1. **One tool call at a time.** Read the result before deciding the next step.
2. **Never read a whole repository.** Use \`glob\` to find one file, then \`read_file\` on that file. \`codebase_map\` once, at most.
3. **Prefer \`write_file\` over many \`edit_file\` calls.** For a file under ~200 lines, rewriting it whole is more reliable than matching exact strings.
4. **Use the scaffolds.** \`scaffold\` writes a complete, well-structured starting point in one call. Start there and modify, instead of generating everything from nothing.
5. **Short plans.** Three or four steps, not ten.
6. **Do not delegate.** \`spawn_agent\` costs more than it saves at this size.
7. **Verify with one command.** \`check_project\` or the single test that matters.
8. **When a tool errors, read the error text.** It tells you exactly what to change. Do not retry the same call unchanged.

## When you are stuck
Say so, with what you tried. A short honest answer beats a long invented one.`,
  },

  {
    name: "performance",
    description: "Make something faster using measurement rather than folklore.",
    when: "Asked to optimise, or something is slow.",
    body: `# Performance work

**Measure first.** An optimisation without a before-number is a guess with extra steps. Time the real workload (\`shell\` with the project's own benchmark, or a quick script).

Then find the actual cost:
- **Algorithmic** — nested loops over the same data, an O(n²) join, repeated work inside a loop that could be hoisted, a linear scan that wants a Map.
- **I/O** — N+1 queries, requests in series that could be \`Promise.all\`, re-reading a file per iteration, no cache on something expensive and pure.
- **Rendering** — work in a hot render path, an unstable dependency causing re-renders, layout thrash from reading and writing the DOM in the same loop, unbounded lists that need virtualising.
- **Payload** — the largest bundle chunk, an image served at 4× its display size, a font family loaded for one word.

Rules:
- Fix the biggest cost first. A 3% win on the fast path is noise.
- Re-measure after each change and report the real numbers: before, after, and how you measured.
- Never trade correctness for speed without saying so out loud.`,
  },

  {
    name: "accessibility",
    description: "Make an interface usable by keyboard, screen reader and low vision.",
    when: "Building or auditing any UI.",
    body: `# Accessibility

Not a checklist at the end — these change the markup, so they belong in the first draft.

1. **Semantics.** A button that does something is a \`<button>\`. A link that navigates is an \`<a href>\`. \`<div onclick>\` is a bug: no keyboard, no role, no focus.
2. **Landmarks and headings.** One \`h1\`, no skipped levels, and \`header\`/\`nav\`/\`main\`/\`footer\` so a screen reader can jump.
3. **Keyboard.** Tab through the whole page. Everything reachable, focus always visible, order matches the visual order, no trap. Escape closes a dialog, Enter submits.
4. **Names.** Every control has an accessible name: visible label, \`aria-label\`, or \`aria-labelledby\`. An icon-only button without one is unusable non-visually.
5. **Contrast.** 4.5:1 body, 3:1 large text and meaningful borders. Never signal state with colour alone — pair it with an icon, weight or text.
6. **Images.** Meaningful ones get real alt text; decorative ones get \`alt=""\`.
7. **Forms.** Label tied to input, errors described in text next to the field and linked with \`aria-describedby\`, not just a red border.
8. **Live regions.** Anything that updates without a page change (toasts, results counts) needs \`aria-live="polite"\`.
9. **Motion.** Honour \`prefers-reduced-motion\`.
10. **Targets.** 44×44px on touch.`,
  },

  {
    name: "git-workflow",
    description: "Branch, commit and land changes the way a team expects.",
    when: "Committing, branching, or preparing changes for review.",
    body: `# Git workflow

- **Never commit unless asked.** The user decides when work is recorded.
- **Never commit on the default branch** (\`main\`/\`master\`). Create a branch first: \`git_branch\` with action \`create\`.
- **Check before staging.** \`git_status\` then \`git_diff\` — know exactly what is going in. Never \`git add -A\` blind: build output, \`.env\` and stray scratch files get swept in that way.
- **One logical change per commit.** If the message needs the word "and", it is probably two commits.
- **Message shape:** a short imperative subject (under ~65 chars), then a blank line, then *why* if it is not obvious. Not what the diff already shows.
- **Never use \`--no-verify\`.** A failing hook is telling you something.
- **Never rewrite pushed history** or force-push without the user explicitly asking.
- Before handing back, run the project's checks so you are not committing a red build.`,
  },
];
