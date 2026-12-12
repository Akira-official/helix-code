import fs from "node:fs";
import path from "node:path";
import { BUILTIN_SKILLS, type SkillDef } from "./builtin.js";
import { WRITE_DOCS } from "./docs.js";
import { helixDir, ensureDir } from "../store/paths.js";
import { pluginSkillDirs } from "../plugins/index.js";

/**
 * Skill registry.
 *
 * Three sources, most specific wins: bundled defaults, the user's own
 * (~/.helix/skills/*.md) and the project's (<workspace>/.helix/skills/*.md).
 * A skill on disk is plain markdown with a small front-matter block:
 *
 *   ---
 *   name: deploy-checklist
 *   description: How we ship this service.
 *   when: Before any deploy or release.
 *   ---
 *   ...body...
 */

export interface Skill extends SkillDef {
  source: "builtin" | "plugin" | "user" | "project";
  /** which plugin contributed it, when source is "plugin" */
  plugin?: string;
  path?: string;
  enabled: boolean;
}

const disabledFile = () => path.join(helixDir(), "skills-disabled.json");

function readDisabled(): string[] {
  try { return JSON.parse(fs.readFileSync(disabledFile(), "utf8")); } catch { return []; }
}

export function setSkillEnabled(name: string, enabled: boolean) {
  const set = new Set(readDisabled());
  if (enabled) set.delete(name);
  else set.add(name);
  ensureDir(helixDir());
  fs.writeFileSync(disabledFile(), JSON.stringify([...set], null, 2), "utf8");
}

export const userSkillDir = () => ensureDir(path.join(helixDir(), "skills"));
export const projectSkillDir = (cwd: string) => path.join(cwd, ".helix", "skills");

function parse(file: string, source: Skill["source"]): Skill | null {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { return null; }

  const fm = /^---\s*\n([\s\S]*?)\n---\s*\n?/.exec(raw);
  const meta: Record<string, string> = {};
  if (fm) {
    for (const line of fm[1].split("\n")) {
      const m = /^([a-zA-Z_]+)\s*:\s*(.*)$/.exec(line.trim());
      if (m) meta[m[1]] = m[2].replace(/^["']|["']$/g, "").trim();
    }
  }
  const body = fm ? raw.slice(fm[0].length) : raw;
  const name = meta.name || path.basename(file, ".md");
  if (!body.trim()) return null;

  return {
    name,
    description: meta.description || body.trim().split("\n")[0].replace(/^#+\s*/, "").slice(0, 140),
    when: meta.when || "",
    body: body.trim(),
    source,
    path: file,
    enabled: true,
  };
}

function fromDir(dir: string, source: Skill["source"]): Skill[] {
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".md"))
      .map((f) => parse(path.join(dir, f), source))
      .filter((s): s is Skill => Boolean(s));
  } catch {
    return [];
  }
}

/** All skills visible from this workspace, project overriding user overriding built-in. */
export function listSkills(cwd: string): Skill[] {
  const disabled = new Set(readDisabled());
  const merged = new Map<string, Skill>();
  for (const s of [...BUILTIN_SKILLS, WRITE_DOCS]) merged.set(s.name, { ...s, source: "builtin", enabled: true });
  // Plugins sit above the built-ins and below anything the user wrote directly.
  for (const { dir, plugin } of pluginSkillDirs())
    for (const s of fromDir(dir, "plugin")) merged.set(s.name, { ...s, plugin });
  for (const s of fromDir(userSkillDir(), "user")) merged.set(s.name, s);
  for (const s of fromDir(projectSkillDir(cwd), "project")) merged.set(s.name, s);
  return [...merged.values()]
    .map((s) => ({ ...s, enabled: !disabled.has(s.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export function getSkill(cwd: string, name: string): Skill | undefined {
  const wanted = name.trim().toLowerCase();
  const all = listSkills(cwd).filter((s) => s.enabled);
  return (
    all.find((s) => s.name.toLowerCase() === wanted) ??
    all.find((s) => s.name.toLowerCase().replace(/[-_ ]/g, "") === wanted.replace(/[-_ ]/g, "")) ??
    all.find((s) => s.name.toLowerCase().includes(wanted) || wanted.includes(s.name.toLowerCase()))
  );
}

/** The cheap index that rides in every system prompt. */
export function skillIndex(cwd: string): string {
  const skills = listSkills(cwd).filter((s) => s.enabled);
  if (!skills.length) return "";
  return skills.map((s) => `- ${s.name}: ${s.description}${s.when ? ` (${s.when})` : ""}`).join("\n");
}

export function writeUserSkill(name: string, description: string, when: string, body: string) {
  const safe = name.replace(/[^a-zA-Z0-9._-]/g, "-").toLowerCase().slice(0, 60);
  const file = path.join(userSkillDir(), `${safe}.md`);
  fs.writeFileSync(file, `---\nname: ${safe}\ndescription: ${description}\nwhen: ${when}\n---\n\n${body.trim()}\n`, "utf8");
  return file;
}

export function deleteUserSkill(name: string) {
  const file = path.join(userSkillDir(), `${name}.md`);
  if (fs.existsSync(file)) { fs.unlinkSync(file); return true; }
  return false;
}
