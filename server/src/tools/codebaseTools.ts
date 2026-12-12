import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import fg from "fast-glob";
import type { ToolDef } from "../types.js";
import { rel, resolveInside } from "./fsTools.js";

const IGNORE = [
  "**/node_modules/**", "**/.git/**", "**/dist/**", "**/build/**", "**/out/**", "**/.next/**",
  "**/.helix/**", "**/coverage/**", "**/.venv/**", "**/__pycache__/**", "**/vendor/**", "**/target/**",
  "**/*.min.js", "**/*.lock", "**/package-lock.json", "**/pnpm-lock.yaml",
];

const LANG: Record<string, string> = {
  ".ts": "TypeScript", ".tsx": "TypeScript", ".js": "JavaScript", ".jsx": "JavaScript", ".mjs": "JavaScript",
  ".py": "Python", ".go": "Go", ".rs": "Rust", ".java": "Java", ".kt": "Kotlin", ".rb": "Ruby",
  ".php": "PHP", ".cs": "C#", ".c": "C", ".h": "C", ".cpp": "C++", ".swift": "Swift",
  ".css": "CSS", ".scss": "SCSS", ".html": "HTML", ".vue": "Vue", ".svelte": "Svelte",
  ".sql": "SQL", ".sh": "Shell", ".md": "Markdown", ".json": "JSON", ".yml": "YAML", ".yaml": "YAML",
};

export const codebaseMap: ToolDef<{ path?: string; depth?: number }> = {
  name: "codebase_map",
  description: "Survey a repository in one call: languages, size, the directory shape, entry points, dependencies, config and the biggest files. Run this first in an unfamiliar project.",
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Subdirectory to survey (default: whole workspace)." },
      depth: { type: "number", description: "Directory depth to show (default 3)." },
    },
  },
  summarize: (i) => `Map ${i.path || "workspace"}`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const files = await fg("**/*", { cwd: root, ignore: IGNORE, onlyFiles: true, absolute: true, dot: false, suppressErrors: true });

    const byLang = new Map<string, { files: number; lines: number }>();
    const dirCount = new Map<string, number>();
    const sizes: { p: string; lines: number }[] = [];

    for (const f of files.slice(0, 6000)) {
      const ext = path.extname(f).toLowerCase();
      const lang = LANG[ext];
      const dir = path.dirname(path.relative(root, f)).split(path.sep)[0] || ".";
      dirCount.set(dir, (dirCount.get(dir) ?? 0) + 1);
      if (!lang) continue;
      let lines = 0;
      try {
        const st = await fsp.stat(f);
        if (st.size > 1_500_000) continue;
        lines = (await fsp.readFile(f, "utf8")).split("\n").length;
      } catch { continue; }
      const cur = byLang.get(lang) ?? { files: 0, lines: 0 };
      byLang.set(lang, { files: cur.files + 1, lines: cur.lines + lines });
      sizes.push({ p: rel(ctx.cwd, f), lines });
    }

    const langRows = [...byLang.entries()]
      .sort((a, b) => b[1].lines - a[1].lines)
      .slice(0, 12)
      .map(([l, v]) => `  ${l.padEnd(12)} ${String(v.files).padStart(5)} files  ${String(v.lines).padStart(7)} lines`);

    // Directory tree, bounded
    const depth = Math.min(input.depth ?? 3, 5);
    const skip = new Set(["node_modules", ".git", "dist", "build", ".next", ".helix", "coverage", ".venv", "target", "vendor"]);
    const tree: string[] = [];
    const walk = async (dir: string, prefix: string, level: number) => {
      if (level > depth) return;
      let entries: fs.Dirent[];
      try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
      const dirs = entries.filter((e) => e.isDirectory() && !skip.has(e.name) && !e.name.startsWith("."));
      for (const d of dirs.slice(0, 40)) {
        const n = await fg("**/*", { cwd: path.join(dir, d.name), ignore: IGNORE, onlyFiles: true, suppressErrors: true }).then((x) => x.length);
        tree.push(`${prefix}${d.name}/ ${n ? `(${n})` : ""}`);
        await walk(path.join(dir, d.name), prefix + "  ", level + 1);
      }
    };
    await walk(root, "", 1);

    // Project metadata
    const meta: string[] = [];
    const read = (f: string) => { try { return fs.readFileSync(path.join(root, f), "utf8"); } catch { return null; } };
    const pkgRaw = read("package.json");
    if (pkgRaw) {
      try {
        const pkg = JSON.parse(pkgRaw);
        meta.push(`name: ${pkg.name ?? "(unnamed)"}${pkg.version ? ` v${pkg.version}` : ""}`);
        if (pkg.scripts) meta.push(`scripts: ${Object.keys(pkg.scripts).join(", ")}`);
        const deps = Object.keys(pkg.dependencies ?? {});
        const dev = Object.keys(pkg.devDependencies ?? {});
        if (deps.length) meta.push(`dependencies (${deps.length}): ${deps.slice(0, 30).join(", ")}${deps.length > 30 ? ", …" : ""}`);
        if (dev.length) meta.push(`devDependencies (${dev.length}): ${dev.slice(0, 20).join(", ")}${dev.length > 20 ? ", …" : ""}`);
        if (pkg.workspaces) meta.push(`workspaces: ${JSON.stringify(pkg.workspaces)}`);
      } catch { meta.push("package.json is present but unparseable"); }
    }
    for (const f of ["pyproject.toml", "requirements.txt", "Cargo.toml", "go.mod", "Gemfile", "pom.xml", "build.gradle", "Dockerfile", "docker-compose.yml", "Makefile", "tsconfig.json", "vite.config.ts", "next.config.js", ".github/workflows"])
      if (fs.existsSync(path.join(root, f))) meta.push(`found: ${f}`);

    const entries = files
      .map((f) => rel(ctx.cwd, f))
      .filter((p) => /(^|\/)(index|main|app|server|cli|__main__|mod)\.(ts|tsx|js|jsx|py|go|rs)$/.test(p))
      .slice(0, 20);

    return {
      output: [
        `WORKSPACE ${rel(ctx.cwd, root)} — ${files.length} files`,
        "",
        "LANGUAGES",
        ...(langRows.length ? langRows : ["  (no recognised source files)"]),
        "",
        "PROJECT",
        ...(meta.length ? meta.map((m) => "  " + m) : ["  (no manifest found)"]),
        "",
        "STRUCTURE",
        ...tree.slice(0, 120).map((t) => "  " + t),
        "",
        "LIKELY ENTRY POINTS",
        ...(entries.length ? entries.map((e) => "  " + e) : ["  (none obvious)"]),
        "",
        "LARGEST SOURCE FILES",
        ...sizes.sort((a, b) => b.lines - a.lines).slice(0, 15).map((s) => `  ${String(s.lines).padStart(6)}  ${s.p}`),
      ].join("\n"),
      detail: { kind: "map", files: files.length, languages: [...byLang.keys()] },
    };
  },
};

const DEF_PATTERNS = (name: string) => {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(
    [
      `(?:export\\s+)?(?:default\\s+)?(?:async\\s+)?function\\s+${n}\\b`,
      `(?:export\\s+)?(?:abstract\\s+)?class\\s+${n}\\b`,
      `(?:export\\s+)?(?:interface|type|enum|namespace)\\s+${n}\\b`,
      `(?:export\\s+)?(?:const|let|var)\\s+${n}\\s*[=:]`,
      `${n}\\s*[:=]\\s*(?:async\\s*)?\\(`,
      `def\\s+${n}\\b`,
      `func\\s+(?:\\([^)]*\\)\\s*)?${n}\\b`,
      `(?:pub\\s+)?(?:fn|struct|trait|impl|enum)\\s+${n}\\b`,
      `#define\\s+${n}\\b`,
      `\\.${n}\\s*=\\s*function`,
    ].join("|"),
  );
};

export const findSymbol: ToolDef<{ name: string; path?: string }> = {
  name: "find_symbol",
  description: "Find where a function, class, type, constant or component is DEFINED (not merely mentioned). Faster and far less noisy than grepping a common name.",
  parameters: {
    type: "object",
    properties: { name: { type: "string" }, path: { type: "string" } },
    required: ["name"],
  },
  summarize: (i) => `Find symbol ${i.name}`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const re = DEF_PATTERNS(input.name);
    const files = await fg("**/*.{ts,tsx,js,jsx,mjs,py,go,rs,java,kt,rb,php,cs,c,h,cpp,swift,vue,svelte}", {
      cwd: root, ignore: IGNORE, onlyFiles: true, absolute: true, suppressErrors: true,
    });
    const hits: string[] = [];
    for (const f of files) {
      let text: string;
      try { text = await fsp.readFile(f, "utf8"); } catch { continue; }
      if (!text.includes(input.name)) continue;
      const lines = text.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!re.test(lines[i])) continue;
        const ctxLines = lines.slice(Math.max(0, i - 1), i + 3).map((l, k) => `    ${Math.max(1, i) + k}| ${l}`).join("\n");
        hits.push(`${rel(ctx.cwd, f)}:${i + 1}\n${ctxLines}`);
        if (hits.length >= 40) break;
      }
      if (hits.length >= 40) break;
    }
    return {
      output: hits.length
        ? `${hits.length} definition(s) of "${input.name}"\n\n${hits.join("\n\n")}`
        : `No definition of "${input.name}" found. It may be imported from a dependency, generated, or spelled differently — try grep.`,
      detail: { kind: "list", count: hits.length },
    };
  },
};

export const findReferences: ToolDef<{ name: string; path?: string; exclude_definition?: boolean }> = {
  name: "find_references",
  description: "Find every place a symbol is used, grouped by file with counts. Use before renaming or changing a signature.",
  parameters: {
    type: "object",
    properties: {
      name: { type: "string" },
      path: { type: "string" },
      exclude_definition: { type: "boolean", description: "Skip lines that look like the definition itself." },
    },
    required: ["name"],
  },
  summarize: (i) => `References to ${i.name}`,
  async run(input, ctx) {
    const root = resolveInside(ctx.cwd, input.path || ".");
    const word = new RegExp(`\\b${input.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
    const def = DEF_PATTERNS(input.name);
    const files = await fg("**/*", { cwd: root, ignore: IGNORE, onlyFiles: true, absolute: true, suppressErrors: true });
    const groups: { file: string; lines: { n: number; text: string }[] }[] = [];
    let total = 0;

    for (const f of files) {
      let text: string;
      try {
        const st = await fsp.stat(f);
        if (st.size > 1_500_000) continue;
        text = await fsp.readFile(f, "utf8");
      } catch { continue; }
      if (!text.includes(input.name)) continue;
      const rows: { n: number; text: string }[] = [];
      text.split("\n").forEach((l, i) => {
        if (!word.test(l)) return;
        if (input.exclude_definition && def.test(l)) return;
        if (rows.length < 12) rows.push({ n: i + 1, text: l.trim().slice(0, 160) });
        total++;
      });
      if (rows.length) groups.push({ file: rel(ctx.cwd, f), lines: rows });
      if (groups.length > 80) break;
    }

    groups.sort((a, b) => b.lines.length - a.lines.length);
    return {
      output: total
        ? `${total} reference(s) across ${groups.length} file(s)\n\n` +
          groups.map((g) => `${g.file}  (${g.lines.length})\n${g.lines.map((l) => `  ${l.n}: ${l.text}`).join("\n")}`).join("\n\n")
        : `No references to "${input.name}".`,
      detail: { kind: "list", count: total },
    };
  },
};

export const codebaseTools = [codebaseMap, findSymbol, findReferences];
