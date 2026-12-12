import React from "react";
import { Plug, Refresh, Trash } from "../icons";

/**
 * MCP servers. Anything the user connects here — filesystem, Postgres, Linear,
 * their own server — shows up in the agent's toolbox as mcp__<server>__<tool>.
 */

interface ServerRow {
  name: string;
  command: string;
  enabled: boolean;
  status: "idle" | "starting" | "ready" | "failed";
  tools: number;
  error?: string;
}

interface Config {
  servers: Record<string, { command: string; args?: string[]; env?: Record<string, string>; enabled?: boolean }>;
}

const EXAMPLES: { label: string; name: string; command: string; args: string }[] = [
  { label: "Filesystem", name: "filesystem", command: "npx", args: "-y @modelcontextprotocol/server-filesystem ." },
  { label: "Fetch", name: "fetch", command: "npx", args: "-y @modelcontextprotocol/server-fetch" },
  { label: "Sequential thinking", name: "sequential", command: "npx", args: "-y @modelcontextprotocol/server-sequential-thinking" },
];

export function McpPanel() {
  const [rows, setRows] = React.useState<ServerRow[]>([]);
  const [config, setConfig] = React.useState<Config>({ servers: {} });
  const [busy, setBusy] = React.useState(false);
  const [draft, setDraft] = React.useState({ name: "", command: "npx", args: "" });

  const load = React.useCallback(() => {
    fetch("/api/mcp")
      .then((r) => r.json())
      .then((d) => { setRows(d.servers ?? []); setConfig(d.config ?? { servers: {} }); })
      .catch(() => {});
  }, []);

  React.useEffect(load, [load]);

  const save = async (next: Config) => {
    setBusy(true);
    setConfig(next);
    const d = await fetch("/api/mcp", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(next),
    }).then((r) => r.json()).catch(() => null);
    setBusy(false);
    if (d?.servers) setRows(d.servers);
  };

  const add = (name: string, command: string, args: string) => {
    if (!name.trim() || !command.trim()) return;
    void save({
      servers: {
        ...config.servers,
        [name.trim()]: { command: command.trim(), args: args.split(" ").filter(Boolean), enabled: true },
      },
    });
    setDraft({ name: "", command: "npx", args: "" });
  };

  const remove = (name: string) => {
    const servers = { ...config.servers };
    delete servers[name];
    void save({ servers });
  };

  const toggle = (name: string, enabled: boolean) => {
    void save({ servers: { ...config.servers, [name]: { ...config.servers[name], enabled } } });
  };

  return (
    <div className="mcp">
      {rows.map((r) => (
        <div key={r.name} className={`mcp__row mcp__row--${r.status}`}>
          <span className="mcp__icon"><Plug size={13} /></span>
          <div className="mcp__id">
            <span className="mcp__name">{r.name}</span>
            <span className="mcp__cmd num">{r.command}</span>
            {r.error && <span className="mcp__error">{r.error}</span>}
          </div>
          <span className={`chip ${r.status === "ready" ? "chip--good" : r.status === "failed" ? "chip--bad" : ""}`}>
            {r.status === "ready" ? `${r.tools} tools` : r.status}
          </span>
          <label className="switch">
            <input type="checkbox" checked={r.enabled} onChange={(e) => toggle(r.name, e.target.checked)} />
            <span className="switch__track"><span className="switch__thumb" /></span>
          </label>
          <button className="btn btn--ghost btn--sm" onClick={() => remove(r.name)} aria-label={`Remove ${r.name}`}>
            <Trash size={12} />
          </button>
        </div>
      ))}

      {!rows.length && <p className="mcp__none">No MCP servers connected. Add one below and its tools join the agent's toolbox.</p>}

      <div className="mcp__add">
        <input className="input" placeholder="name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
        <input className="input num" placeholder="command" value={draft.command} onChange={(e) => setDraft({ ...draft, command: e.target.value })} />
        <input className="input num" placeholder="arguments" value={draft.args} onChange={(e) => setDraft({ ...draft, args: e.target.value })} />
        <button className="btn" disabled={busy || !draft.name} onClick={() => add(draft.name, draft.command, draft.args)}>Add</button>
      </div>

      <div className="mcp__examples">
        <span className="label">quick add</span>
        {EXAMPLES.map((e) => (
          <button key={e.name} className="btn btn--sm" onClick={() => add(e.name, e.command, e.args)}>{e.label}</button>
        ))}
        <button className="btn btn--sm btn--ghost" onClick={load} title="Reconnect"><Refresh size={12} /></button>
      </div>
    </div>
  );
}

interface QuotaResponse {
  day: string;
  requests: Record<string, number>;
  cooldowns: { modelId: string; msLeft: number; reason: string }[];
  models: { id: string; label: string; limits?: { rpm?: number; tpm?: number; rpd?: number } }[];
}

const humanWait = (ms: number) =>
  ms >= 3_600_000 ? `${Math.round(ms / 3_600_000)}h` : ms >= 60_000 ? `${Math.ceil(ms / 60_000)} min` : `${Math.ceil(ms / 1000)}s`;

export function QuotaPanel() {
  const [quota, setQuota] = React.useState<QuotaResponse | null>(null);

  const load = React.useCallback(
    () => fetch("/api/quota").then((r) => r.json()).then(setQuota).catch(() => {}),
    [],
  );

  React.useEffect(() => {
    void load();
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [load]);

  const revive = async (modelId: string) => {
    await fetch("/api/quota", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ modelId }),
    }).catch(() => {});
    void load();
  };

  const labelFor = (id: string) => quota?.models.find((m) => m.id === id)?.label ?? id;
  const rows = Object.entries(quota?.requests ?? {}).sort((a, b) => b[1] - a[1]);
  const cooling = quota?.cooldowns ?? [];

  return (
    <>
      {cooling.length > 0 && (
        <ul className="quota">
          {cooling.map((c) => (
            <li key={c.modelId} className="quota__row quota__row--cool">
              <span className="quota__model num">{labelFor(c.modelId)}</span>
              <span className="quota__n">
                stood down for {humanWait(c.msLeft)} — the provider refused it
              </span>
              <button className="btn btn--sm" onClick={() => revive(c.modelId)} title="Use this model again now">
                use anyway
              </button>
            </li>
          ))}
        </ul>
      )}

      {rows.length === 0 ? (
        <p className="mcp__none">No metered requests today.</p>
      ) : (
        <ul className="quota">
          {rows.map(([model, n]) => {
            const rpd = quota?.models.find((m) => m.id === model)?.limits?.rpd;
            const pct = rpd ? Math.min(100, Math.round((n / rpd) * 100)) : 0;
            return (
              <li key={model} className="quota__row">
                <span className="quota__model num">{labelFor(model)}</span>
                {rpd ? (
                  <span className="quota__meter" role="img" aria-label={`${n} of ${rpd} daily requests used`}>
                    <span className="quota__fill" style={{ width: `${pct}%` }} />
                  </span>
                ) : null}
                <span className="quota__n num">{rpd ? `${n} / ${rpd} today` : `${n} requests today`}</span>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
