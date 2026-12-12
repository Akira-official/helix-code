import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ToolDef } from "../types.js";
import { getSkill, listSkills, writeUserSkill } from "../skills/index.js";
import { rel, resolveInside, markRead } from "./fsTools.js";
import { recordOriginal } from "../store/checkpoints.js";

/* ------------------------------------------------------------------ */
/* Skills                                                              */
/* ------------------------------------------------------------------ */

export const skill: ToolDef<{ name: string }> = {
  name: "skill",
  description: "Load a playbook for the kind of work you are about to do. The system prompt lists what exists; this returns the full instructions.",
  guidance:
    "Load the skill BEFORE starting the work, not after. It is cheap and it encodes standards you would otherwise have to reinvent. If several apply, load the most specific one.",
  parameters: {
    type: "object",
    properties: { name: { type: "string", description: "Skill name from the list in your system prompt." } },
    required: ["name"],
  },
  summarize: (i) => `Skill: ${i.name}`,
  async run(input, ctx) {
    const found = getSkill(ctx.cwd, input.name);
    if (!found) {
      const names = listSkills(ctx.cwd).filter((s) => s.enabled).map((s) => s.name);
      return { output: `No skill called "${input.name}". Available: ${names.join(", ")}`, isError: true };
    }
    return {
      output: `# Skill: ${found.name}\n${found.when ? `_Use when: ${found.when}_\n` : ""}\n${found.body}`,
      detail: { kind: "skill", name: found.name, source: found.source, description: found.description },
    };
  },
};

export const skillWrite: ToolDef<{ name: string; description: string; when?: string; body: string }> = {
  name: "skill_write",
  description: "Save a new reusable playbook so future sessions inherit what you just worked out.",
  guidance:
    "Write a skill when you learn a repeatable procedure — how this team deploys, how to add a route in this codebase, the checklist that catches their common mistake. Not for one-off facts; those belong in memory_write.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "kebab-case, e.g. add-api-route" },
      description: { type: "string", description: "One line: what it is for." },
      when: { type: "string", description: "One line: when to reach for it." },
      body: { type: "string", description: "The playbook itself, in markdown." },
    },
    required: ["name", "description", "body"],
  },
  summarize: (i) => `Save skill "${i.name}"`,
  async run(input) {
    const file = writeUserSkill(input.name, input.description, input.when ?? "", input.body);
    return {
      output: `Saved skill "${input.name}". It is listed in every future session and loadable with skill("${input.name}").`,
      detail: { kind: "skill", name: input.name, saved: file },
    };
  },
};

/* ------------------------------------------------------------------ */
/* Scaffolds                                                           */
/* ------------------------------------------------------------------ */

const TOKENS = `:root {
  --bg: #ffffff;
  --surface: #f7f6f3;
  --surface-2: #efece5;
  --ink: #12110f;
  --ink-2: #3b3934;
  --muted: #66635d;
  --line: #e5e1d8;
  --accent: #c2410c;
  --accent-soft: #fff1e9;

  --s1: 4px; --s2: 8px; --s3: 12px; --s4: 16px; --s5: 24px; --s6: 32px; --s7: 48px; --s8: 72px;
  --text-sm: 13px; --text: 16px; --text-lg: 19px; --text-xl: 26px; --text-2xl: 38px; --text-3xl: 54px;
  --radius: 10px; --radius-sm: 6px;
  --shadow: 0 1px 2px rgba(0,0,0,.04), 0 14px 34px -18px rgba(0,0,0,.22);
  --sans: ui-sans-serif, system-ui, "Segoe UI", Roboto, sans-serif;
  --mono: ui-monospace, "SF Mono", Menlo, Consolas, monospace;
}`;

const BASE_CSS = `*, *::before, *::after { box-sizing: border-box; }
body {
  margin: 0;
  background: var(--bg);
  color: var(--ink);
  font: 400 var(--text)/1.6 var(--sans);
  -webkit-font-smoothing: antialiased;
}
h1, h2, h3 { line-height: 1.12; letter-spacing: -0.021em; margin: 0 0 var(--s3); font-weight: 600; }
h1 { font-size: var(--text-3xl); }
h2 { font-size: var(--text-2xl); }
h3 { font-size: var(--text-lg); }
p { margin: 0 0 var(--s4); max-width: 68ch; color: var(--ink-2); }
a { color: var(--accent); text-underline-offset: 2px; }
img { max-width: 100%; display: block; }

.container { width: 100%; max-width: 1120px; margin-inline: auto; padding-inline: var(--s5); }
.section { padding-block: var(--s8); }
.grid { display: grid; gap: var(--s5); grid-template-columns: repeat(auto-fit, minmax(260px, 1fr)); }
.eyebrow {
  font: 600 var(--text-sm)/1 var(--mono);
  letter-spacing: .08em; text-transform: uppercase; color: var(--muted);
  margin: 0 0 var(--s3);
}
.card {
  background: var(--bg);
  border: 1px solid var(--line);
  border-radius: var(--radius);
  padding: var(--s5);
  display: grid;
  gap: var(--s2);
  align-content: start;
}
.btn {
  display: inline-flex; align-items: center; gap: var(--s2);
  min-height: 44px; padding: 0 var(--s4);
  border-radius: var(--radius-sm); border: 1px solid var(--line);
  background: var(--bg); color: var(--ink);
  font: 600 var(--text-sm)/1 var(--sans); text-decoration: none;
  cursor: pointer; transition: background 140ms ease-out, border-color 140ms ease-out, transform 140ms ease-out;
}
.btn:hover { background: var(--surface); border-color: var(--muted); }
.btn:active { transform: translateY(1px); }
.btn--primary { background: var(--accent); border-color: var(--accent); color: #fff; }
.btn--primary:hover { background: #a63409; border-color: #a63409; }
.btn[disabled] { opacity: .5; pointer-events: none; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; border-radius: var(--radius-sm); }

footer { border-top: 1px solid var(--line); color: var(--muted); font-size: var(--text-sm); }

@media (prefers-reduced-motion: reduce) {
  *, *::before, *::after { animation-duration: .01ms !important; transition-duration: .01ms !important; }
}`;

function staticSite(name: string, tagline: string) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${name}</title>
<meta name="description" content="${tagline}" />
<style>
${TOKENS}

${BASE_CSS}

/* ---- page ---- */
.nav { border-bottom: 1px solid var(--line); position: sticky; top: 0; background: var(--bg); z-index: 10; }
.nav__inner { display: flex; align-items: center; gap: var(--s5); min-height: 62px; }
.brand { font-weight: 600; letter-spacing: -0.01em; margin-right: auto; }
.nav a:not(.btn) { color: var(--ink-2); text-decoration: none; font-size: var(--text-sm); font-weight: 500; }
.nav a:not(.btn):hover { color: var(--ink); }

.hero { padding-block: var(--s8) var(--s7); border-bottom: 1px solid var(--line); }
.hero p { font-size: var(--text-lg); color: var(--muted); }
.hero__actions { display: flex; gap: var(--s3); flex-wrap: wrap; margin-top: var(--s5); }

.stat { border-left: 2px solid var(--accent); padding-left: var(--s3); }
.stat__n { font-size: var(--text-xl); font-weight: 600; font-family: var(--mono); }
.stat__l { color: var(--muted); font-size: var(--text-sm); }

@media (max-width: 640px) {
  :root { --text-3xl: 34px; --text-2xl: 27px; --s8: 48px; }
  .nav__links { display: none; }
}
</style>
</head>
<body>
<header class="nav">
  <div class="container nav__inner">
    <span class="brand">${name}</span>
    <nav class="nav__links" style="display:flex;gap:var(--s4)">
      <a href="#features">Features</a>
      <a href="#how">How it works</a>
      <a href="#faq">FAQ</a>
    </nav>
    <a class="btn btn--primary" href="#start">Get started</a>
  </div>
</header>

<main>
  <section class="hero container">
    <p class="eyebrow">${tagline}</p>
    <h1>Replace this with the one sentence that matters.</h1>
    <p>Two lines that say who it is for and what changes for them. Concrete beats clever — name the job, not the category.</p>
    <div class="hero__actions">
      <a class="btn btn--primary" href="#start">Primary action</a>
      <a class="btn" href="#how">Secondary</a>
    </div>
  </section>

  <section class="section container" id="features">
    <h2>What it does</h2>
    <div class="grid">
      <article class="card"><h3>First capability</h3><p>One specific sentence. Say the outcome, not the mechanism.</p></article>
      <article class="card"><h3>Second capability</h3><p>One specific sentence. Different from the first, not a rephrasing.</p></article>
      <article class="card"><h3>Third capability</h3><p>One specific sentence. The one people ask about.</p></article>
    </div>
  </section>

  <section class="section container" id="how" style="background:var(--surface);border-block:1px solid var(--line)">
    <h2>How it works</h2>
    <div class="grid">
      <div class="stat"><div class="stat__n">01</div><div class="stat__l">First step, stated as an action.</div></div>
      <div class="stat"><div class="stat__n">02</div><div class="stat__l">Second step.</div></div>
      <div class="stat"><div class="stat__n">03</div><div class="stat__l">Third step, ending in the result.</div></div>
    </div>
  </section>

  <section class="section container" id="faq">
    <h2>Questions</h2>
    <div class="grid">
      <article class="card"><h3>A real question people ask</h3><p>A direct answer. No hedging.</p></article>
      <article class="card"><h3>The objection you expect</h3><p>Answer it honestly; the honest answer converts better than the evasive one.</p></article>
    </div>
  </section>
</main>

<footer class="section container" id="start">
  <p style="margin:0">© ${new Date().getFullYear()} ${name}. Built with care.</p>
</footer>
</body>
</html>
`;
}

function reactApp(name: string) {
  return {
    "package.json": JSON.stringify(
      {
        name: name.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: { dev: "vite", build: "vite build", preview: "vite preview" },
        dependencies: { react: "^18.3.1", "react-dom": "^18.3.1" },
        devDependencies: { "@vitejs/plugin-react": "^4.3.4", vite: "^6.0.7" },
      },
      null,
      2,
    ) + "\n",
    "vite.config.js": `import { defineConfig } from "vite";\nimport react from "@vitejs/plugin-react";\n\nexport default defineConfig({ plugins: [react()], server: { port: 5173 } });\n`,
    "index.html": `<!doctype html>\n<html lang="en">\n  <head>\n    <meta charset="utf-8" />\n    <meta name="viewport" content="width=device-width, initial-scale=1" />\n    <title>${name}</title>\n  </head>\n  <body>\n    <div id="root"></div>\n    <script type="module" src="/src/main.jsx"></script>\n  </body>\n</html>\n`,
    "src/main.jsx": `import React from "react";\nimport { createRoot } from "react-dom/client";\nimport App from "./App.jsx";\nimport "./styles.css";\n\ncreateRoot(document.getElementById("root")).render(\n  <React.StrictMode>\n    <App />\n  </React.StrictMode>,\n);\n`,
    "src/styles.css": `${TOKENS}\n\n${BASE_CSS}\n`,
    "src/App.jsx": `import { useState } from "react";\n\nexport default function App() {\n  const [count, setCount] = useState(0);\n\n  return (\n    <main className="container section">\n      <p className="eyebrow">${name}</p>\n      <h1>Start here</h1>\n      <p>\n        Everything is styled from the tokens in <code>src/styles.css</code>. Compose from those\n        variables instead of hard-coding colours or spacing.\n      </p>\n      <div className="grid">\n        <section className="card">\n          <h3>State</h3>\n          <p>Clicked {count} time{count === 1 ? "" : "s"}.</p>\n          <button className="btn btn--primary" onClick={() => setCount((c) => c + 1)}>\n            Increment\n          </button>\n        </section>\n        <section className="card">\n          <h3>Next</h3>\n          <p>Replace this card with the first real piece of the interface.</p>\n        </section>\n      </div>\n    </main>\n  );\n}\n`,
  } as Record<string, string>;
}

function nodeApi(name: string) {
  return {
    "package.json": JSON.stringify(
      {
        name: name.toLowerCase().replace(/[^a-z0-9-]/g, "-"),
        private: true,
        version: "0.1.0",
        type: "module",
        scripts: { dev: "node --watch server.js", start: "node server.js", test: "node --test" },
      },
      null,
      2,
    ) + "\n",
    "server.js": `import http from "node:http";\n\nconst PORT = Number(process.env.PORT || 3000);\nconst routes = new Map();\n\nconst json = (res, code, body) => {\n  const payload = JSON.stringify(body);\n  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(payload) });\n  res.end(payload);\n};\n\nroutes.set("GET /health", (req, res) => json(res, 200, { ok: true, uptime: process.uptime() }));\n\nroutes.set("GET /items", (req, res) => json(res, 200, { items: [] }));\n\nconst server = http.createServer(async (req, res) => {\n  const url = new URL(req.url, \`http://\${req.headers.host}\`);\n  const handler = routes.get(\`\${req.method} \${url.pathname}\`);\n  if (!handler) return json(res, 404, { error: "not found" });\n  try {\n    await handler(req, res, url);\n  } catch (err) {\n    json(res, 500, { error: err?.message ?? "internal error" });\n  }\n});\n\nserver.listen(PORT, () => console.log(\`listening on http://127.0.0.1:\${PORT}\`));\n`,
    "README.md": `# ${name}\n\n\`\`\`bash\nnpm run dev\ncurl http://127.0.0.1:3000/health\n\`\`\`\n\nAdd routes to the \`routes\` map in \`server.js\`.\n`,
  } as Record<string, string>;
}

export const scaffold: ToolDef<{ kind: "static-site" | "react-app" | "node-api"; dir?: string; name?: string; tagline?: string }> = {
  name: "scaffold",
  description: "Write a complete, well-designed starting point in one call: a static site, a React app, or a Node API — with a real design system already in place.",
  guidance:
    "Use this instead of generating boilerplate token by token. It gives you a working, accessible, tokenised baseline in one step; then edit it into what the user actually asked for. Especially valuable on smaller models, where hand-writing an entire page invites mistakes.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      kind: { type: "string", enum: ["static-site", "react-app", "node-api"] },
      dir: { type: "string", description: "Target directory, default the workspace root." },
      name: { type: "string", description: "Product or app name." },
      tagline: { type: "string", description: "One-line positioning, used in the hero and meta description." },
    },
    required: ["kind"],
  },
  summarize: (i) => `Scaffold ${i.kind}${i.dir ? ` in ${i.dir}` : ""}`,
  async run(input, ctx) {
    const name = input.name?.trim() || "Untitled";
    const target = resolveInside(ctx.cwd, input.dir || ".");
    await fsp.mkdir(target, { recursive: true });

    const files: Record<string, string> =
      input.kind === "static-site"
        ? { "index.html": staticSite(name, input.tagline?.trim() || "A new project") }
        : input.kind === "react-app"
        ? reactApp(name)
        : nodeApi(name);

    const written: string[] = [];
    const skipped: string[] = [];
    for (const [relPath, content] of Object.entries(files)) {
      const abs = path.join(target, relPath);
      if (fs.existsSync(abs)) { skipped.push(relPath); continue; }
      recordOriginal(ctx.cwd, ctx.sessionId, abs);
      await fsp.mkdir(path.dirname(abs), { recursive: true });
      await fsp.writeFile(abs, content, "utf8");
      markRead(ctx.sessionId, abs);
      written.push(rel(ctx.cwd, abs));
    }

    const next =
      input.kind === "static-site"
        ? "Open it with review_site using a file:/// URL, then replace the placeholder copy with real content."
        : input.kind === "react-app"
        ? "Run `npm install` then start it with shell_background (`npm run dev`), and open http://localhost:5173 with browser_open."
        : "Start it with shell_background (`npm run dev`) and check http://127.0.0.1:3000/health.";

    return {
      output:
        `Scaffolded ${input.kind} in ${rel(ctx.cwd, target)}/\n\nWrote:\n${written.map((f) => "  " + f).join("\n") || "  (nothing — all files existed)"}` +
        (skipped.length ? `\n\nLeft alone (already existed):\n${skipped.map((f) => "  " + f).join("\n")}` : "") +
        `\n\nThe design tokens are at the top of the CSS — compose from them, do not hard-code values.\nNext: ${next}`,
      detail: { kind: "scaffold", type: input.kind, files: written },
    };
  },
};

export const skillTools = [skill, skillWrite, scaffold];
