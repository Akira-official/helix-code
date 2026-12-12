import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { helixDir, ensureDir, readJson, writeJson } from "../store/paths.js";
import type { McpServerConfig } from "../tools/mcp.js";

/**
 * Plugins bundle the two things that make a harness feel like *yours*: skills
 * (how your team works) and MCP servers (what it can reach). One directory,
 * one manifest, installable from a folder or a git URL.
 *
 *   helix-plugin.json
 *   {
 *     "name": "acme",
 *     "description": "Acme's internal workflows",
 *     "skills": "skills",                       // directory of .md playbooks
 *     "mcpServers": { "linear": { "command": "npx", "args": ["-y", "linear-mcp"] } }
 *   }
 *
 * Nothing here executes plugin code — a plugin contributes markdown and a
 * declaration of servers the user can see before enabling.
 */

export interface PluginManifest {
  name: string;
  description?: string;
  version?: string;
  author?: string;
  /** directory of .md skills, relative to the plugin root (default "skills") */
  skills?: string;
  mcpServers?: Record<string, McpServerConfig>;
}

export interface Plugin extends PluginManifest {
  dir: string;
  enabled: boolean;
  skillCount: number;
  serverCount: number;
  source: "installed" | "linked";
  error?: string;
}

const pluginsDir = () => ensureDir(path.join(helixDir(), "plugins"));
const registryFile = () => path.join(helixDir(), "plugins.json");

interface Registry {
  /** plugins living outside ~/.helix/plugins, kept by absolute path */
  linked: string[];
  disabled: string[];
}

const readRegistry = (): Registry => {
  const r = readJson<Partial<Registry>>(registryFile(), {});
  return { linked: r.linked ?? [], disabled: r.disabled ?? [] };
};
const writeRegistry = (r: Registry) => writeJson(registryFile(), r);

function readManifest(dir: string): PluginManifest | null {
  try {
    const raw = fs.readFileSync(path.join(dir, "helix-plugin.json"), "utf8");
    const m = JSON.parse(raw) as PluginManifest;
    if (!m.name) m.name = path.basename(dir);
    return m;
  } catch {
    return null;
  }
}

function describe(dir: string, source: Plugin["source"], reg: Registry): Plugin | null {
  const manifest = readManifest(dir);
  if (!manifest) return null;
  const skillDir = path.join(dir, manifest.skills ?? "skills");
  let skillCount = 0;
  try { skillCount = fs.readdirSync(skillDir).filter((f) => f.endsWith(".md")).length; } catch { /* none */ }
  return {
    ...manifest,
    dir,
    source,
    enabled: !reg.disabled.includes(manifest.name),
    skillCount,
    serverCount: Object.keys(manifest.mcpServers ?? {}).length,
  };
}

export function listPlugins(): Plugin[] {
  const reg = readRegistry();
  const out: Plugin[] = [];

  for (const entry of fs.readdirSync(pluginsDir(), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue;
    const p = describe(path.join(pluginsDir(), entry.name), "installed", reg);
    if (p) out.push(p);
  }
  for (const dir of reg.linked) {
    const p = describe(dir, "linked", reg);
    if (p) out.push(p);
    else out.push({ name: path.basename(dir), dir, source: "linked", enabled: false, skillCount: 0, serverCount: 0, error: "helix-plugin.json is missing or invalid" });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

export const enabledPlugins = () => listPlugins().filter((p) => p.enabled && !p.error);

/** Skill directories contributed by enabled plugins. */
export function pluginSkillDirs(): { dir: string; plugin: string }[] {
  return enabledPlugins()
    .map((p) => ({ dir: path.join(p.dir, p.skills ?? "skills"), plugin: p.name }))
    .filter((s) => fs.existsSync(s.dir));
}

/** MCP servers contributed by enabled plugins, namespaced by plugin. */
export function pluginMcpServers(): Record<string, McpServerConfig> {
  const out: Record<string, McpServerConfig> = {};
  for (const p of enabledPlugins())
    for (const [name, cfg] of Object.entries(p.mcpServers ?? {})) {
      out[`${p.name}:${name}`] = { ...cfg, cwd: cfg.cwd ?? p.dir } as McpServerConfig;
    }
  return out;
}

export function setPluginEnabled(name: string, enabled: boolean) {
  const reg = readRegistry();
  const set = new Set(reg.disabled);
  if (enabled) set.delete(name);
  else set.add(name);
  writeRegistry({ ...reg, disabled: [...set] });
}

/**
 * Install from a local directory (linked in place, so the author can keep
 * editing it) or a git URL (cloned into ~/.helix/plugins).
 */
export function installPlugin(source: string): { ok: boolean; message: string; plugin?: Plugin } {
  const trimmed = source.trim();
  if (!trimmed) return { ok: false, message: "Give a folder path or a git URL." };

  const isGit = /^(https?:\/\/|git@|ssh:\/\/)/.test(trimmed) || trimmed.endsWith(".git");
  if (isGit) {
    const name = (trimmed.split("/").pop() ?? "plugin").replace(/\.git$/, "").replace(/[^a-zA-Z0-9._-]/g, "-");
    const target = path.join(pluginsDir(), name);
    if (fs.existsSync(target)) return { ok: false, message: `"${name}" is already installed. Remove it first to reinstall.` };
    const res = spawnSync("git", ["clone", "--depth", "1", trimmed, target], { encoding: "utf8", windowsHide: true });
    if (res.status !== 0) {
      try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* nothing to clean */ }
      return { ok: false, message: `git clone failed: ${(res.stderr || res.stdout || "").trim().split("\n").pop() ?? "unknown error"}` };
    }
    const manifest = readManifest(target);
    if (!manifest) {
      fs.rmSync(target, { recursive: true, force: true });
      return { ok: false, message: "That repository has no helix-plugin.json at its root." };
    }
    const reg = readRegistry();
    writeRegistry({ ...reg, disabled: reg.disabled.filter((d) => d !== manifest.name) });
    return { ok: true, message: `Installed "${manifest.name}".`, plugin: describe(target, "installed", readRegistry()) ?? undefined };
  }

  const dir = path.resolve(trimmed);
  if (!fs.existsSync(dir)) return { ok: false, message: `No such folder: ${dir}` };
  const manifest = readManifest(dir);
  if (!manifest) return { ok: false, message: `${dir} has no helix-plugin.json.` };

  const reg = readRegistry();
  if (!reg.linked.includes(dir)) reg.linked.push(dir);
  writeRegistry({ ...reg, disabled: reg.disabled.filter((d) => d !== manifest.name) });
  return { ok: true, message: `Linked "${manifest.name}" from ${dir}.`, plugin: describe(dir, "linked", readRegistry()) ?? undefined };
}

export function removePlugin(name: string): { ok: boolean; message: string } {
  const plugin = listPlugins().find((p) => p.name === name);
  if (!plugin) return { ok: false, message: `No plugin called "${name}".` };

  const reg = readRegistry();
  if (plugin.source === "linked") {
    writeRegistry({ ...reg, linked: reg.linked.filter((d) => d !== plugin.dir) });
    return { ok: true, message: `Unlinked "${name}". The folder was left alone.` };
  }
  // Only ever delete inside our own plugins directory.
  const inside = path.resolve(plugin.dir).startsWith(path.resolve(pluginsDir()));
  if (!inside) return { ok: false, message: "Refusing to delete a directory outside ~/.helix/plugins." };
  fs.rmSync(plugin.dir, { recursive: true, force: true });
  writeRegistry({ ...reg, disabled: reg.disabled.filter((d) => d !== name) });
  return { ok: true, message: `Removed "${name}".` };
}
