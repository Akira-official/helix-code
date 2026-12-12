import type { ToolDef } from "../types.js";

/**
 * Small models get tool calls *almost* right: `readFile` instead of `read_file`,
 * `{"file": "x.ts"}` instead of `{"path": "x.ts"}`, arguments as a JSON string
 * rather than an object, a stray trailing comma.
 *
 * A harness that answers those with "no such tool" burns the model's remaining
 * context on confusion. Helix repairs what is unambiguously repairable, tells
 * the model what it corrected so the next call is right, and produces a precise
 * error when it genuinely cannot tell.
 */

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/** Cheap edit distance, capped — we only care about near misses. */
function distance(a: string, b: string): number {
  if (Math.abs(a.length - b.length) > 4) return 99;
  const prev = new Array(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    let last = prev[0];
    prev[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = prev[j];
      prev[j] = Math.min(prev[j] + 1, prev[j - 1] + 1, last + (a[i - 1] === b[j - 1] ? 0 : 1));
      last = tmp;
    }
  }
  return prev[b.length];
}

export interface ToolResolution {
  tool?: ToolDef;
  correctedFrom?: string;
  suggestion?: string;
}

export function resolveTool(name: string, available: ToolDef[]): ToolResolution {
  const exact = available.find((t) => t.name === name);
  if (exact) return { tool: exact };

  const target = norm(name);
  const normalised = available.find((t) => norm(t.name) === target);
  if (normalised) return { tool: normalised, correctedFrom: name };

  // "functions.read_file", "tool:read_file", "read_file()" and similar wrappers.
  const stripped = name.replace(/^.*[.:]/, "").replace(/\(\)$/, "");
  const unwrapped = available.find((t) => norm(t.name) === norm(stripped));
  if (unwrapped) return { tool: unwrapped, correctedFrom: name };

  let best: { tool: ToolDef; d: number } | null = null;
  for (const t of available) {
    const d = distance(target, norm(t.name));
    if (!best || d < best.d) best = { tool: t, d };
  }
  if (best && best.d <= 2) return { tool: best.tool, correctedFrom: name };
  return { suggestion: best?.d != null && best.d <= 5 ? best.tool.name : undefined };
}

/** Field names models reach for that mean something we already have. */
const ALIASES: Record<string, string[]> = {
  path: ["file", "filepath", "file_path", "filename", "file_name", "target", "src", "source_path", "location"],
  content: ["contents", "text", "body", "data", "code", "source"],
  command: ["cmd", "shell_command", "script", "run", "exec"],
  pattern: ["regex", "search", "term", "needle", "expression"],
  old_string: ["old", "search", "find", "from", "old_text", "oldstring"],
  new_string: ["new", "replace", "to", "replacement", "new_text", "newstring"],
  url: ["href", "link", "address", "uri"],
  query: ["q", "question", "search_query", "prompt"],
  name: ["skill", "skill_name", "key", "id", "tool"],
  text: ["message", "note", "value"],
  from: ["source", "src", "old_path"],
  to: ["destination", "dest", "target", "new_path"],
};

/** Salvage almost-JSON: single quotes, trailing commas, unquoted keys, fences. */
function looseJson(raw: string): unknown {
  const cleaned = raw
    .replace(/^```(?:json)?\s*|\s*```$/g, "")
    .replace(/,\s*([}\]])/g, "$1")
    .trim();
  try { return JSON.parse(cleaned); } catch { /* keep trying */ }
  try { return JSON.parse(cleaned.replace(/'/g, '"')); } catch { /* keep trying */ }
  try { return JSON.parse(cleaned.replace(/([{,]\s*)([A-Za-z_][\w-]*)\s*:/g, '$1"$2":')); } catch { /* give up */ }
  return undefined;
}

export interface ArgRepair {
  input: Record<string, unknown>;
  notes: string[];
  missing: string[];
}

export function repairArgs(tool: ToolDef, raw: unknown): ArgRepair {
  const notes: string[] = [];
  const schema = (tool.parameters ?? {}) as any;
  const props: Record<string, any> = schema.properties ?? {};
  const required: string[] = schema.required ?? [];

  let input: any = raw;

  if (typeof input === "string") {
    const parsed = looseJson(input);
    if (parsed && typeof parsed === "object") {
      input = parsed;
      notes.push("arguments arrived as a JSON string and were parsed");
    } else if (required.length === 1 && props[required[0]]?.type === "string") {
      input = { [required[0]]: input };
      notes.push(`a bare string was taken as "${required[0]}"`);
    }
  }

  if (input && typeof input === "object" && "__raw" in input) {
    const parsed = looseJson(String((input as any).__raw));
    if (parsed && typeof parsed === "object") {
      input = parsed;
      notes.push("malformed JSON arguments were repaired");
    }
  }

  // Some models nest the real arguments one level down.
  if (input && typeof input === "object") {
    for (const wrapper of ["arguments", "args", "input", "parameters", "params"]) {
      const inner = (input as any)[wrapper];
      if (inner && typeof inner === "object" && !props[wrapper]) {
        input = inner;
        notes.push(`arguments were unwrapped from "${wrapper}"`);
        break;
      }
    }
  }

  if (!input || typeof input !== "object") input = {};
  const out: Record<string, unknown> = { ...input };

  // Alias mapping, only for keys the schema actually declares.
  for (const [canonical, alts] of Object.entries(ALIASES)) {
    if (!(canonical in props) || out[canonical] != null) continue;
    for (const alt of alts) {
      if (out[alt] != null) {
        out[canonical] = out[alt];
        delete out[alt];
        notes.push(`"${alt}" was read as "${canonical}"`);
        break;
      }
    }
  }

  // Type coercions that are unambiguous.
  for (const [key, spec] of Object.entries(props)) {
    const v = out[key];
    if (v == null) continue;
    if (spec.type === "number" && typeof v === "string" && v.trim() !== "" && !Number.isNaN(Number(v))) {
      out[key] = Number(v);
    } else if (spec.type === "boolean" && typeof v === "string") {
      if (/^(true|yes|1)$/i.test(v)) out[key] = true;
      else if (/^(false|no|0)$/i.test(v)) out[key] = false;
    } else if (spec.type === "array" && typeof v === "string") {
      const parsed = looseJson(v);
      out[key] = Array.isArray(parsed) ? parsed : v.split(/[,\n]/).map((x) => x.trim()).filter(Boolean);
      notes.push(`"${key}" was split into a list`);
    } else if (spec.type === "string" && typeof v === "object") {
      out[key] = JSON.stringify(v);
    }
  }

  const missing = required.filter((r) => out[r] == null || out[r] === "");
  return { input: out, notes, missing };
}

/** The message a model can actually act on when its call cannot be repaired. */
export function missingArgsMessage(tool: ToolDef, missing: string[]): string {
  const props = ((tool.parameters ?? {}) as any).properties ?? {};
  const lines = missing.map((m) => `  ${m}${props[m]?.type ? ` (${props[m].type})` : ""}${props[m]?.description ? ` — ${props[m].description}` : ""}`);
  return `${tool.name} is missing required argument${missing.length > 1 ? "s" : ""}:\n${lines.join("\n")}\n\nCall it again with ${missing.map((m) => `"${m}"`).join(" and ")} filled in.`;
}

/**
 * Some small models describe a tool call in prose instead of emitting one:
 * a fenced ```json block, an XML-ish <tool_call> tag, or a bare object. When
 * the intent is unmistakable we honour it rather than losing the turn — and the
 * result feeds back through the normal path, so the model sees a real answer.
 */
export function extractInlineToolCall(
  text: string,
  available: ToolDef[],
): { name: string; input: unknown; matched: string } | null {
  if (!text || text.length > 20_000) return null;

  const candidates: string[] = [];
  for (const m of text.matchAll(/```(?:json|tool_code|tool)?\s*([\s\S]*?)```/g)) candidates.push(m[1]);
  for (const m of text.matchAll(/<tool_call>\s*([\s\S]*?)\s*<\/tool_call>/g)) candidates.push(m[1]);
  if (!candidates.length) {
    const brace = /\{[\s\S]*\}/.exec(text.trim());
    if (brace && brace[0].length < 4000) candidates.push(brace[0]);
  }

  for (const raw of candidates) {
    const parsed: any = looseJson(raw);
    if (!parsed || typeof parsed !== "object") continue;
    const name = parsed.tool ?? parsed.name ?? parsed.tool_name ?? parsed.function ?? parsed.action;
    if (typeof name !== "string") continue;
    const { tool } = resolveTool(name, available);
    if (!tool) continue;
    const input = parsed.arguments ?? parsed.args ?? parsed.parameters ?? parsed.input ?? parsed.tool_input ?? {};
    return { name: tool.name, input, matched: raw.slice(0, 200) };
  }
  return null;
}
