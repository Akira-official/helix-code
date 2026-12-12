import fs from "node:fs";
import path from "node:path";
import type { AgentMode, LLMTool, ToolDef } from "../types.js";
import { fsTools } from "./fsTools.js";
import { fileOpsTools } from "./fileOps.js";
import { shellTools, shell } from "./shellTools.js";
import { gitTools } from "./gitTools.js";
import { codebaseTools } from "./codebaseTools.js";
import { memoryTools } from "./memoryTools.js";
import { modelTools } from "./modelTools.js";
import { browserTools } from "./browserTools.js";
import { devtoolsTools } from "./browserDevtools.js";
import { taskTools } from "./taskTools.js";
import { skillTools } from "./skillTools.js";
import { webTools } from "./webTools.js";
import { docsTools } from "./docsTools.js";
import { reviewTools } from "./reviewTools.js";
import { loadMcpTools } from "./mcp.js";

const checkProject: ToolDef<{ what?: "types" | "lint" | "test" | "build" | "all"; script?: string }> = {
  name: "check_project",
  description: "Run this project's own quality gates — typecheck, lint, test, build — by reading package.json scripts. Run it before you claim work is finished.",
  mutating: true,
  parameters: {
    type: "object",
    properties: {
      what: { type: "string", enum: ["types", "lint", "test", "build", "all"] },
      script: { type: "string", description: "Run one named npm script instead." },
    },
  },
  summarize: (i) => `Check: ${i.script ?? i.what ?? "all"}`,
  async run(input, ctx) {
    const pkgPath = path.join(ctx.cwd, "package.json");
    if (!fs.existsSync(pkgPath)) return { output: "No package.json here — run this project's checks with the shell tool instead.", isError: true };
    let scripts: Record<string, string> = {};
    try { scripts = JSON.parse(fs.readFileSync(pkgPath, "utf8")).scripts ?? {}; } catch { /* unparseable */ }

    const pick = (names: string[]) => names.find((n) => scripts[n]);
    const want = input.what ?? "all";
    const plan: string[] = [];
    if (input.script) plan.push(input.script);
    else {
      if (want === "types" || want === "all") { const s = pick(["typecheck", "type-check", "tsc"]); if (s) plan.push(s); }
      if (want === "lint" || want === "all") { const s = pick(["lint", "eslint"]); if (s) plan.push(s); }
      if (want === "test" || want === "all") { const s = pick(["test", "test:unit"]); if (s) plan.push(s); }
      if (want === "build") { const s = pick(["build"]); if (s) plan.push(s); }
    }
    if (!plan.length) return { output: `No matching scripts. Available: ${Object.keys(scripts).join(", ") || "(none)"}` };

    const parts: string[] = [];
    let failed = false;
    for (const s of plan) {
      ctx.progress(`\n$ npm run ${s}\n`);
      const r = await shell.run({ command: `npm run ${s}`, timeout_ms: 420_000 }, ctx);
      failed ||= Boolean(r.isError);
      parts.push(`--- npm run ${s} ---\n${r.output.slice(-6000)}`);
    }
    return {
      output: (failed ? "SOME CHECKS FAILED\n\n" : "All checks passed.\n\n") + parts.join("\n\n"),
      isError: failed,
      detail: { kind: "check", scripts: plan, failed },
    };
  },
};

/** Built-in tools, in the order they are advertised to the model. */
export const BUILTIN_TOOLS: ToolDef[] = [
  ...taskTools,        // think, todo_write, spawn_agent
  ...skillTools,       // skill, skill_write, scaffold
  ...fsTools,          // read/write/edit/list/glob/grep
  ...fileOpsTools,     // read_many, move, copy, delete, mkdir, apply_patch
  ...codebaseTools,    // codebase_map, find_symbol, find_references
  ...shellTools,       // shell, background processes
  checkProject,
  ...gitTools,
  ...browserTools,     // drive a real browser
  ...devtoolsTools,    // and inspect what it is doing
  ...reviewTools,      // audit a page
  ...modelTools,       // read_media, consult_model
  ...memoryTools,
  ...webTools,
  ...docsTools,      // read the API instead of inventing it
];

let mcpTools: ToolDef[] = [];

/** (Re)connect MCP servers. Safe to call repeatedly. */
export async function refreshMcpTools(): Promise<{ count: number; names: string[] }> {
  try {
    mcpTools = await loadMcpTools();
  } catch {
    mcpTools = [];
  }
  return { count: mcpTools.length, names: mcpTools.map((t) => t.name) };
}

export const allTools = (): ToolDef[] => [...BUILTIN_TOOLS, ...mcpTools];

export function toolByName(name: string): ToolDef | undefined {
  return allTools().find((t) => t.name === name);
}

/**
 * Read-only modes must not be able to touch anything, so the filter is derived
 * from each tool's own `mutating` flag rather than a hand-maintained list that
 * would drift the moment someone adds a tool.
 */
export function toolsForMode(mode: AgentMode): ToolDef[] {
  const tools = allTools().filter((t) => !t.modes || t.modes.includes(mode));
  if (mode === "build") return tools;

  const readOnly = tools.filter((t) => !t.mutating);
  if (mode === "ask") return readOnly.filter((t) => t.name !== "todo_write");
  if (mode === "review") return [...readOnly, ...tools.filter((t) => t.name === "shell" || t.name === "check_project")];
  return readOnly; // plan
}

export function toLLMTools(tools: ToolDef[], lean = false): LLMTool[] {
  return tools.map((t) => ({
    name: t.name,
    description: lean ? t.description : t.guidance ? `${t.description}\n\n${t.guidance}` : t.description,
    parameters: lean ? stripDescriptions(t.parameters) : t.parameters,
  }));
}

/**
 * Property descriptions are the bulk of a schema; drop them when tokens are
 * scarce. This walks the schema structurally rather than deleting every key
 * called "description" — a *property* named `description` (skill_write has one)
 * must survive, or the schema declares a required field it no longer defines.
 */
function stripDescriptions(schema: any): any {
  if (!schema || typeof schema !== "object") return schema;
  if (Array.isArray(schema)) return schema.map(stripDescriptions);

  const out: any = {};
  for (const [key, value] of Object.entries(schema)) {
    if (key === "description") continue; // annotation on this node
    if (key === "properties" && value && typeof value === "object") {
      // Keys here are property NAMES, not annotations.
      out.properties = Object.fromEntries(Object.entries(value).map(([name, sub]) => [name, stripDescriptions(sub)]));
    } else if (key === "items" || key === "additionalProperties") {
      out[key] = stripDescriptions(value);
    } else if (["anyOf", "oneOf", "allOf", "prefixItems"].includes(key) && Array.isArray(value)) {
      out[key] = value.map(stripDescriptions);
    } else {
      out[key] = value;
    }
  }
  return out;
}

/**
 * Roughly what a tool block costs in tokens on the wire.
 *
 * Providers wrap each tool ({"type":"function","function":{…}} for the OpenAI
 * shape, functionDeclarations for Gemini), so the raw JSON of our own structure
 * undercounts by roughly a tenth. Budgeting against the smaller number is how a
 * "trimmed" tool list still overruns the model's allowance.
 */
export const toolTokens = (tools: LLMTool[]) => Math.ceil((JSON.stringify(tools).length * 1.12) / 3.6);

/**
 * Priority order for the core toolset. A free-tier model with a 16k
 * tokens-per-minute ceiling would spend its entire budget on 40 tool schemas
 * and 429 on every request, so when the budget is tight Helix ships this
 * prioritised core with lean schemas instead of failing.
 */
const CORE_ORDER = [
  "think", "todo_write", "skill", "spawn_agents", "read_file", "edit_file", "write_file", "append_file", "scaffold", "shell", "grep", "glob", "list_dir",
  "check_project", "read_many", "find_symbol", "find_references", "codebase_map", "multi_edit",
  "git_status", "git_diff", "browser_open", "browser_serve", "browser_network", "browser_storage", "browser_find", "review_site", "memory_write", "memory_read",
  "spawn_agent", "read_docs", "web_fetch", "web_search", "apply_patch", "shell_background", "process_logs",
];

/** Choose the tool set for a model: everything when there is room, a prioritised core when there is not. */
export function selectTools(mode: AgentMode, budgetTokens?: number): { tools: ToolDef[]; lean: boolean } {
  const all = toolsForMode(mode);
  if (!budgetTokens) return { tools: all, lean: false };
  if (toolTokens(toLLMTools(all)) <= budgetTokens) return { tools: all, lean: false };
  if (toolTokens(toLLMTools(all, true)) <= budgetTokens) return { tools: all, lean: true };

  const rank = (t: ToolDef) => {
    const i = CORE_ORDER.indexOf(t.name);
    return i === -1 ? CORE_ORDER.length + (t.name.startsWith("mcp__") ? 5 : 1) : i;
  };
  const ordered = [...all].sort((a, b) => rank(a) - rank(b));
  const kept: ToolDef[] = [];
  for (const t of ordered) {
    kept.push(t);
    if (toolTokens(toLLMTools(kept, true)) > budgetTokens) { kept.pop(); break; }
  }
  return { tools: kept.length ? kept : ordered.slice(0, 8), lean: true };
}
