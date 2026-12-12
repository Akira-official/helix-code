import React from "react";
import { Book, Plug, Plus, Trash } from "../icons";

/**
 * Plugins bundle skills and MCP servers into one installable thing — a folder
 * on disk or a git repo. Installing one is the fastest way to teach Helix how a
 * particular team works and what it is allowed to reach.
 */

interface PluginRow {
  name: string;
  description?: string;
  version?: string;
  author?: string;
  dir: string;
  enabled: boolean;
  skillCount: number;
  serverCount: number;
  source: "installed" | "linked";
  error?: string;
}

export function PluginsPanel({ onChanged }: { onChanged?: () => void }) {
  const [plugins, setPlugins] = React.useState<PluginRow[]>([]);
  const [source, setSource] = React.useState("");
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");

  const load = React.useCallback(() => {
    fetch("/api/plugins").then((r) => r.json()).then((d) => setPlugins(d.plugins ?? [])).catch(() => {});
  }, []);
  React.useEffect(load, [load]);

  const post = async (payload: unknown) => {
    setBusy(true);
    setMsg("");
    const d = await fetch("/api/plugins", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => r.json()).catch(() => null);
    setBusy(false);
    if (d?.plugins) setPlugins(d.plugins);
    if (d?.message) setMsg(d.message);
    onChanged?.();
  };

  return (
    <div className="plugins">
      {plugins.map((p) => (
        <div key={p.name} className={`plugin ${p.enabled ? "" : "is-off"} ${p.error ? "is-broken" : ""}`}>
          <span className="mcp__icon"><Plug size={13} /></span>
          <div className="plugin__id">
            <span className="plugin__name">
              {p.name}
              {p.version && <span className="plugin__version num">v{p.version}</span>}
            </span>
            <span className="mcp__cmd" title={p.dir}>{p.description || p.dir}</span>
            {p.error && <span className="mcp__error">{p.error}</span>}
          </div>

          <div className="plugin__counts">
            {p.skillCount > 0 && <span className="chip"><Book size={11} /> {p.skillCount}</span>}
            {p.serverCount > 0 && <span className="chip"><Plug size={11} /> {p.serverCount}</span>}
            <span className="chip">{p.source}</span>
          </div>

          <label className="switch" title={p.enabled ? "Disable" : "Enable"}>
            <input type="checkbox" checked={p.enabled} disabled={Boolean(p.error)} onChange={(e) => post({ toggle: p.name, enabled: e.target.checked })} />
            <span className="switch__track"><span className="switch__thumb" /></span>
          </label>
          <button className="btn btn--ghost btn--sm" onClick={() => post({ remove: p.name })} aria-label={`Remove ${p.name}`}>
            <Trash size={12} />
          </button>
        </div>
      ))}

      {!plugins.length && (
        <p className="mcp__none">
          No plugins yet. A plugin is a folder with a <code className="ic">helix-plugin.json</code> that ships skills and MCP servers together.
        </p>
      )}

      <div className="plugin__add">
        <input
          className="input num"
          placeholder="git URL, or a folder on this machine"
          value={source}
          onChange={(e) => setSource(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && source.trim()) { post({ install: source }); setSource(""); } }}
          spellCheck={false}
        />
        <button className="btn" disabled={busy || !source.trim()} onClick={() => { post({ install: source }); setSource(""); }}>
          <Plus size={13} /> Install
        </button>
      </div>

      {msg && <p className="prov__hint">{msg}</p>}
    </div>
  );
}
