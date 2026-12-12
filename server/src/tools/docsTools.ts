import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import type { ToolContext, ToolDef } from "../types.js";

/**
 * Documentation lookup.
 *
 * Inventing an API is the most expensive mistake a coding agent makes: the code
 * looks right, typechecks against nothing, and fails at runtime an hour later.
 * The cure is cheap — the truth is almost always already on this machine, in
 * `node_modules`, as a README and a `.d.ts`. This tool reads that first, then
 * the package registry, then the open web, in that order of trustworthiness.
 *
 * Local types beat a blog post from 2021, and both beat a guess.
 */

const MAX_CHARS = 24_000;

/* ------------------------------------------------------------------ */
/* Local packages                                                      */
/* ------------------------------------------------------------------ */

/** Walk up from the workspace looking for node_modules/<name>. Monorepos hoist. */
function findPackage(cwd: string, name: string): string | null {
  let dir = path.resolve(cwd);
  for (let i = 0; i < 8; i++) {
    const candidate = path.join(dir, "node_modules", ...name.split("/"));
    if (fs.existsSync(path.join(candidate, "package.json"))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

const readIf = (p: string) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };

function findDocFile(dir: string, names: string[]): string | null {
  let entries: string[];
  try { entries = fs.readdirSync(dir); } catch { return null; }
  for (const want of names) {
    const hit = entries.find((e) => e.toLowerCase() === want);
    if (hit) return path.join(dir, hit);
  }
  return null;
}

/** The declaration file a package points at, following the modern fields first. */
function typesEntry(dir: string, pkg: any): string | null {
  const direct = pkg.types ?? pkg.typings;
  if (direct && fs.existsSync(path.join(dir, direct))) return path.join(dir, direct);

  const fromExports = (node: any): string | null => {
    if (!node) return null;
    if (typeof node === "string") return node.endsWith(".d.ts") ? node : null;
    for (const key of ["types", "typings", ".", "import", "require", "default"]) {
      const hit = fromExports(node[key]);
      if (hit) return hit;
    }
    return null;
  };
  const exported = fromExports(pkg.exports);
  if (exported && fs.existsSync(path.join(dir, exported))) return path.join(dir, exported);

  for (const guess of ["index.d.ts", "dist/index.d.ts", "types/index.d.ts", "lib/index.d.ts"])
    if (fs.existsSync(path.join(dir, guess))) return path.join(dir, guess);
  return null;
}

/**
 * A `.d.ts` is mostly noise for a reader. Keep the exported surface — that is
 * the question being asked ("what can I call, and with what?").
 */
function exportedSurface(dts: string, symbol?: string): string {
  const lines = dts.split("\n");
  const kept: string[] = [];
  let depth = 0;
  let capturing = false;
  let doc: string[] = [];

  for (const line of lines) {
    const t = line.trim();
    if (t.startsWith("/*") || t.startsWith("*") || t.startsWith("//")) { doc.push(line); if (doc.length > 12) doc.shift(); continue; }

    if (!capturing && /^export\b|^declare\b/.test(t)) {
      if (symbol && !new RegExp(`\\b${symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(t)) { doc = []; continue; }
      capturing = true;
      if (doc.length) kept.push(...doc);
      doc = [];
    }
    if (capturing) {
      kept.push(line);
      depth += (line.match(/\{/g) ?? []).length - (line.match(/\}/g) ?? []).length;
      if (depth <= 0 && (t.endsWith(";") || t.endsWith("}") || t === "")) { capturing = false; depth = 0; kept.push(""); }
    }
    if (!capturing && !t) doc = [];
    if (kept.length > 900) break;
  }
  return kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

/** Keep only the README sections that mention the symbol being asked about. */
function sectionsAbout(markdown: string, symbol: string): string {
  const re = new RegExp(symbol.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const chunks = markdown.split(/\n(?=#{1,4}\s)/);
  const hits = chunks.filter((c) => re.test(c));
  return hits.length ? hits.join("\n\n") : "";
}

async function localPackage(ctx: ToolContext, name: string, symbol?: string) {
  const dir = findPackage(ctx.cwd, name);
  if (!dir) return null;

  const pkg = JSON.parse(readIf(path.join(dir, "package.json")) ?? "{}");
  const parts: string[] = [
    `${pkg.name ?? name}@${pkg.version ?? "?"} — installed at node_modules/${name}`,
    pkg.description ? `\n${pkg.description}` : "",
    pkg.homepage ? `Homepage: ${pkg.homepage}` : "",
    pkg.exports ? `Entry points: ${Object.keys(pkg.exports).join(", ")}` : "",
  ].filter(Boolean);

  const readmePath = findDocFile(dir, ["readme.md", "readme.markdown", "readme"]);
  const readme = readmePath ? await fsp.readFile(readmePath, "utf8") : null;
  if (readme) {
    const scoped = symbol ? sectionsAbout(readme, symbol) : "";
    const body = scoped || readme;
    parts.push(`\n--- README${scoped ? ` (sections mentioning "${symbol}")` : ""} ---\n${body.slice(0, MAX_CHARS / 2)}`);
  }

  const dtsPath = typesEntry(dir, pkg);
  const dts = dtsPath ? readIf(dtsPath) : null;
  if (dts) {
    const surface = exportedSurface(dts, symbol);
    if (surface)
      parts.push(
        `\n--- Type declarations (${path.relative(dir, dtsPath!).replace(/\\/g, "/")})${symbol ? ` filtered to "${symbol}"` : ""} ---\n${surface.slice(0, MAX_CHARS / 2)}`,
      );
  } else {
    parts.push("\nNo type declarations shipped with this package.");
  }

  return { dir, text: parts.join("\n") };
}

/* ------------------------------------------------------------------ */
/* Registry and web                                                    */
/* ------------------------------------------------------------------ */

async function fetchText(url: string, signal: AbortSignal): Promise<{ ok: boolean; text: string; status: number }> {
  try {
    const res = await fetch(url, {
      signal,
      redirect: "follow",
      headers: { "user-agent": "Mozilla/5.0 (compatible; HelixHarness/0.1)", accept: "text/markdown,text/plain,application/json,text/html;q=0.8" },
    });
    return { ok: res.ok, status: res.status, text: await res.text() };
  } catch (err: any) {
    return { ok: false, status: 0, text: String(err?.message ?? err) };
  }
}

async function registryPackage(name: string, signal: AbortSignal) {
  const meta = await fetchText(`https://registry.npmjs.org/${encodeURIComponent(name).replace(/%40/, "@")}/latest`, signal);
  if (!meta.ok) return null;
  let json: any;
  try { json = JSON.parse(meta.text); } catch { return null; }

  const readme = await fetchText(`https://unpkg.com/${name}@${json.version}/README.md`, signal);
  return [
    `${json.name}@${json.version} — not installed here; read from the npm registry.`,
    json.description ? `\n${json.description}` : "",
    json.homepage ? `Homepage: ${json.homepage}` : "",
    json.repository?.url ? `Repository: ${String(json.repository.url).replace(/^git\+|\.git$/g, "")}` : "",
    json.types || json.typings ? "Ships TypeScript types." : "",
    `\nInstall it to read the real types: npm i ${json.name}`,
    readme.ok ? `\n--- README ---\n${readme.text.slice(0, MAX_CHARS)}` : "",
  ].filter(Boolean).join("\n");
}

/**
 * `llms.txt` is a convention several documentation sites now publish: a plain
 * index of the pages worth reading, written for exactly this situation. When a
 * site has one it beats scraping the rendered navigation.
 */
async function llmsIndex(origin: string, signal: AbortSignal): Promise<string | null> {
  for (const p of ["/llms.txt", "/llms-full.txt", "/docs/llms.txt"]) {
    const r = await fetchText(`${origin}${p}`, signal);
    if (r.ok && r.text.length > 40 && !/^\s*</.test(r.text)) return `--- ${origin}${p} ---\n${r.text.slice(0, MAX_CHARS)}`;
  }
  return null;
}

async function mdnSearch(query: string, signal: AbortSignal) {
  const r = await fetchText(`https://developer.mozilla.org/api/v1/search?q=${encodeURIComponent(query)}&locale=en-US`, signal);
  if (!r.ok) return null;
  try {
    const j = JSON.parse(r.text);
    const docs = (j.documents ?? []).slice(0, 6);
    if (!docs.length) return null;
    return docs
      .map((d: any) => `- ${d.title}\n  https://developer.mozilla.org${d.mdn_url}\n  ${String(d.summary ?? "").replace(/\s+/g, " ").slice(0, 220)}`)
      .join("\n");
  } catch {
    return null;
  }
}

/* ------------------------------------------------------------------ */
/* The tool                                                            */
/* ------------------------------------------------------------------ */

export const readDocs: ToolDef<{ package?: string; symbol?: string; url?: string; topic?: string }> = {
  name: "read_docs",
  description: "Look up how something actually works: an installed package's README and TypeScript declarations, a package on npm, a documentation site, or a web platform API on MDN.",
  guidance:
    "Reach for this the moment you are about to write a call you have not verified — an option name, a return shape, an import path. It reads node_modules first, so the answer matches the version this project has installed rather than the latest release. Pass symbol to narrow a large package to one export. Pass url for a documentation site: Helix checks for an llms.txt index before falling back to the page itself.",
  parameters: {
    type: "object",
    properties: {
      package: { type: "string", description: "npm package name, e.g. \"zod\" or \"@tanstack/react-query\"." },
      symbol: { type: "string", description: "Narrow to one export, option or method." },
      url: { type: "string", description: "A documentation URL to read." },
      topic: { type: "string", description: "A web platform API or free-text question, looked up on MDN. Use web_search for anything broader." },
    },
  },
  summarize: (i) => `Docs: ${i.package ?? i.url ?? i.topic ?? "?"}${i.symbol ? `#${i.symbol}` : ""}`,
  async run(input, ctx) {
    if (!input.package && !input.url && !input.topic)
      return { output: "Pass one of: package (an npm package), url (a docs page), or topic (a web platform API).", isError: true };

    /* A URL the model already has: read the site's own LLM index first. */
    if (input.url) {
      let origin = "";
      try { origin = new URL(input.url).origin; } catch { return { output: `Not a URL: ${input.url}`, isError: true }; }
      const index = await llmsIndex(origin, ctx.signal);
      const page = await fetchText(input.url, ctx.signal);
      const readable = page.text
        .replace(/<script[\s\S]*?<\/script>/gi, " ")
        .replace(/<style[\s\S]*?<\/style>/gi, " ")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
      return {
        output: [
          index ? `${origin} publishes an index for machines — the pages below are the canonical ones.\n${index}\n` : "",
          `--- ${input.url} (HTTP ${page.status}) ---`,
          (/<[a-z]/i.test(page.text) ? readable : page.text).slice(0, MAX_CHARS),
        ].filter(Boolean).join("\n"),
        isError: !page.ok,
        detail: { kind: "docs", source: "url", url: input.url, llms: Boolean(index) },
      };
    }

    /* An npm package: local install, then the registry. */
    if (input.package) {
      const local = await localPackage(ctx, input.package, input.symbol);
      if (local)
        return {
          output: local.text.slice(0, MAX_CHARS) + (input.symbol ? "" : "\n\nPass symbol to narrow this to one export."),
          detail: { kind: "docs", source: "node_modules", package: input.package },
        };

      const remote = await registryPackage(input.package, ctx.signal);
      if (remote)
        return {
          output: remote.slice(0, MAX_CHARS),
          detail: { kind: "docs", source: "npm", package: input.package },
        };

      return {
        output: `No package named "${input.package}" in node_modules or on the npm registry. Check the spelling, or search the web for it.`,
        isError: true,
      };
    }

    /* A web platform question: MDN is the authority. */
    const mdn = await mdnSearch(input.topic!, ctx.signal);
    if (!mdn)
      return {
        output: `MDN has nothing for "${input.topic}". Use web_search for a broader question, or read_docs with a package name if it is a library.`,
        isError: true,
      };
    return {
      output: `MDN results for "${input.topic}":\n${mdn}\n\nRead one with read_docs({ url }) for the full page.`,
      detail: { kind: "docs", source: "mdn", topic: input.topic },
    };
  },
};

export const docsTools = [readDocs];
