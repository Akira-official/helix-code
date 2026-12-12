import React from "react";
import type { ProviderConfig } from "../lib/protocol";
import { loadAutonomy, refreshModels, useStore } from "../state/store";
import { applyTheme, type Theme } from "../lib/theme";
import { Book, Brain, Check, Gauge, Globe, Plug, Refresh, Sliders, Trash, Wrench, X } from "../icons";
import { McpPanel, QuotaPanel } from "./McpPanel";
import { SkillsPanel } from "./SkillsPanel";
import { PluginsPanel } from "./PluginsPanel";

const HELP: Record<string, string> = {
  anthropic: "console.anthropic.com → API keys",
  openai: "platform.openai.com → API keys",
  deepseek: "platform.deepseek.com → API keys",
  gemini: "aistudio.google.com → free key; Gemma 4 and the Flash family cost nothing",
  nvidia: "build.nvidia.com → your NIM key",
  openrouter: "openrouter.ai/keys — one key, most models",
  ollama: "No key needed. Run `ollama serve` locally.",
  custom: "Any OpenAI-compatible endpoint: vLLM, LM Studio, Groq, Together, a gateway…",
};

type Section = "providers" | "agent" | "permissions" | "browser" | "skills" | "tools" | "memory" | "usage" | "about";

const SECTIONS: { id: Section; label: string; icon: React.ReactNode; blurb: string }[] = [
  { id: "providers", label: "Providers", icon: <Plug size={13} />, blurb: "Keys and endpoints. Nothing leaves this machine except to the provider you enable." },
  { id: "agent", label: "Agent", icon: <Brain size={13} />, blurb: "What a new chat starts as: model, mode, how hard it thinks, how much it remembers." },
  { id: "permissions", label: "Permissions", icon: <Check size={13} />, blurb: "How much the agent may do before it asks you." },
  { id: "browser", label: "Browser & web", icon: <Globe size={13} />, blurb: "The isolated Chromium the agent builds against, and where it searches." },
  { id: "skills", label: "Skills", icon: <Book size={13} />, blurb: "Standards the agent loads on demand, instead of carrying them in every prompt." },
  { id: "tools", label: "Tools, MCP & plugins", icon: <Wrench size={13} />, blurb: "Everything the agent can call, and where else to get more." },
  { id: "memory", label: "Memory", icon: <Sliders size={13} />, blurb: "What the agent has written down about this project." },
  { id: "usage", label: "Usage & limits", icon: <Gauge size={13} />, blurb: "Free-tier spend, and any model the provider has told us to back off from." },
  { id: "about", label: "About", icon: <Refresh size={13} />, blurb: "What is installed, where things live." },
];

/** Everything /api/settings round-trips. Kept loose so a new field costs one line. */
interface AppSettings {
  autonomy: "ask" | "auto" | "full";
  allowedTools: string[];
  allowedCommands: string[];
  defaultModelId: string;
  defaultMode: "build" | "plan" | "ask" | "review";
  defaultEffort: "quick" | "standard" | "deep" | "max";
  defaultContextLimit: number;
  browserViewport: "desktop" | "tablet" | "mobile";
  browserHeadful: boolean;
  braveApiKey: string;
  theme: Theme;
  configPath: string;
}

const BROWSER_STATE = {
  ready: "Chromium installed",
  "no-browser": "not downloaded yet",
  "no-playwright": "not included in this build",
} as const;

const CONTEXT_CHOICES = [128_000, 256_000, 512_000, 1_000_000];
const fmtK = (n: number) => (n >= 1_000_000 ? `${n / 1_000_000}M` : `${Math.round(n / 1000)}k`);

export function Settings({ onClose }: { onClose: () => void }) {
  const initialProviders = useStore((s) => s.providers);
  const models = useStore((s) => s.models);

  const [section, setSection] = React.useState<Section>("providers");
  const [rows, setRows] = React.useState<ProviderConfig[]>(initialProviders);
  const [cfg, setCfg] = React.useState<AppSettings | null>(null);
  const [busy, setBusy] = React.useState<string | null>(null);
  const [msg, setMsg] = React.useState("");
  const [tools, setTools] = React.useState<{ name: string; description: string; mutating: boolean }[]>([]);
  const [env, setEnv] = React.useState<any>(null);
  const [memory, setMemory] = React.useState<string>("");
  const [tested, setTested] = React.useState<Record<string, { ok: boolean; text: string }>>({});

  const loadTools = React.useCallback(() => {
    fetch("/api/tools").then((r) => r.json()).then((d) => setTools(d.tools ?? [])).catch(() => {});
  }, []);

  React.useEffect(() => {
    fetch("/api/settings").then((r) => r.json()).then(setCfg).catch(() => {});
    fetch("/api/environment").then((r) => r.json()).then(setEnv).catch(() => {});
    fetch("/api/memory").then((r) => r.json()).then((d) => setMemory(d.notes ?? "")).catch(() => {});
    loadTools();
  }, [loadTools]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") onClose(); };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const patchProvider = (id: string, p: Partial<ProviderConfig>) =>
    setRows((rs) => rs.map((r) => (r.id === id ? { ...r, ...p } : r)));

  /** Settings save the moment they change — a modal with unsaved state is a trap. */
  const patchCfg = async (p: Partial<AppSettings>) => {
    if (!cfg) return;
    const next = { ...cfg, ...p };
    setCfg(next);
    if (p.theme) applyTheme(p.theme);
    const saved = await fetch("/api/settings", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(p),
    }).then((r) => r.json()).catch(() => null);
    if (saved) setCfg(saved);
    void loadAutonomy();
    flash("Saved.");
  };

  const flash = (text: string) => { setMsg(text); setTimeout(() => setMsg((m) => (m === text ? "" : m)), 1800); };

  const saveProviders = async () => {
    setBusy("save");
    const res = await fetch("/api/providers", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ providers: rows }),
    }).then((r) => r.json());
    setRows(res.providers);
    setBusy(null);
    flash("Providers saved.");
    await refreshModels();
  };

  const pull = async (id: string) => {
    setBusy(id);
    const res = await fetch("/api/providers/models", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).then((r) => r.json());
    setBusy(null);
    setTested((t) => ({ ...t, [id]: { ok: !res.error, text: res.error ?? `${res.models.length} models` } }));
    if (!res.error) await refreshModels();
  };

  const test = async (id: string) => {
    setBusy(id);
    const res = await fetch("/api/providers/test", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id }),
    }).then((r) => r.json());
    setBusy(null);
    setTested((t) => ({ ...t, [id]: { ok: Boolean(res.ok), text: res.ok ? res.message : res.error } }));
  };

  /**
   * A packaged user has no terminal and no npm, so the download has to happen
   * from here. Progress arrives as notices on the socket while it runs.
   */
  const installBrowser = async () => {
    setBusy("browser");
    const res = await fetch("/api/browser/install", { method: "POST" }).then((r) => r.json()).catch(() => null);
    setBusy(null);
    setEnv((e: any) => ({ ...e, browser: res?.browser ?? e?.browser }));
    flash(res?.ok ? "Chromium installed." : "Install failed — see the notice.");
  };

  const addCustom = () => {
    const n = rows.filter((r) => r.kind === "custom").length + 1;
    setRows((rs) => [
      ...rs,
      { kind: "custom", id: `custom-${n}`, label: `Custom ${n}`, apiKey: "", baseUrl: "https://", enabled: true, models: [] },
    ]);
  };

  const current = SECTIONS.find((s) => s.id === section)!;

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Settings">
      <div className="modal__backdrop" onClick={onClose} />
      <div className="modal__card modal__card--settings">
        <header className="modal__head">
          <div>
            <h2 className="modal__title">Settings</h2>
            <p className="modal__sub">{current.blurb}</p>
          </div>
          <button className="btn btn--ghost" onClick={onClose} aria-label="Close settings"><X /></button>
        </header>

        <div className="settings">
          <nav className="settings__nav" aria-label="Settings sections">
            {SECTIONS.map((s) => (
              <button
                key={s.id}
                className={`settings__navitem ${section === s.id ? "is-active" : ""}`}
                aria-current={section === s.id ? "page" : undefined}
                onClick={() => setSection(s.id)}
              >
                <span className="settings__navicon">{s.icon}</span>
                {s.label}
              </button>
            ))}
          </nav>

          <div className="settings__pane">
            {section === "providers" && (
              <>
                <p className="prov__hint">
                  Keys live on this machine in <code className="ic">{cfg?.configPath ?? "~/.helix/config.json"}</code> and are never sent anywhere but the provider itself.
                </p>
                {rows.map((p) => (
                  <div key={p.id} className={`prov ${p.enabled ? "is-on" : ""}`}>
                    <div className="prov__head">
                      <label className="switch">
                        <input
                          type="checkbox"
                          checked={p.enabled}
                          aria-label={`Enable ${p.label}`}
                          onChange={(e) => patchProvider(p.id, { enabled: e.target.checked })}
                        />
                        <span className="switch__track"><span className="switch__thumb" /></span>
                      </label>
                      <div className="prov__id">
                        <span className="prov__label">{p.label}</span>
                        <span className="prov__hint">{HELP[p.kind]}</span>
                      </div>
                      <button className="btn btn--sm" disabled={busy === p.id} onClick={() => test(p.id)} title="Check the key works">
                        {busy === p.id ? "…" : "test"}
                      </button>
                      <button className="btn btn--sm" disabled={busy === p.id} onClick={() => pull(p.id)} title="Pull the live model list from this provider">
                        <Refresh size={12} /> models
                      </button>
                    </div>
                    {tested[p.id] && (
                      <p className={`prov__result ${tested[p.id].ok ? "is-ok" : "is-bad"}`}>{tested[p.id].text}</p>
                    )}
                    {p.enabled && (
                      <div className="prov__fields">
                        {p.kind !== "ollama" && (
                          <label className="field">
                            <span className="label">api key</span>
                            <input
                              className="input"
                              type="password"
                              placeholder={p.apiKey ? "" : "paste key…"}
                              value={p.apiKey ?? ""}
                              onChange={(e) => patchProvider(p.id, { apiKey: e.target.value })}
                              spellCheck={false}
                            />
                          </label>
                        )}
                        <label className="field">
                          <span className="label">base url</span>
                          <input className="input num" value={p.baseUrl ?? ""} onChange={(e) => patchProvider(p.id, { baseUrl: e.target.value })} spellCheck={false} />
                        </label>
                        {p.kind === "custom" && (
                          <label className="field">
                            <span className="label">name</span>
                            <input className="input" value={p.label} onChange={(e) => patchProvider(p.id, { label: e.target.value })} />
                          </label>
                        )}
                        {p.models?.length ? <span className="chip chip--good"><Check size={11} /> {p.models.length} models</span> : null}
                      </div>
                    )}
                  </div>
                ))}
                <button className="btn" onClick={addCustom}>+ Add a custom OpenAI-compatible endpoint</button>
              </>
            )}

            {section === "agent" && cfg && (
              <>
                <Group title="Default model" hint="What a new chat opens with. “Auto” lets Helix route each turn by the job — and step aside to another model when one runs out of quota.">
                  <select className="input" value={cfg.defaultModelId} onChange={(e) => patchCfg({ defaultModelId: e.target.value })}>
                    <option value="auto">Auto — route per task</option>
                    {models.filter((m) => !m.live && m.id !== "auto").map((m) => (
                      <option key={m.id} value={m.id} disabled={m.available === false}>
                        {m.label}{m.available === false ? " (no key)" : ""}
                      </option>
                    ))}
                  </select>
                </Group>

                <Group title="Default mode" hint="Plan, ask and review are read-only: every write tool is hidden from the model, not merely discouraged.">
                  <Segmented
                    value={cfg.defaultMode}
                    options={[["build", "Build"], ["plan", "Plan"], ["ask", "Ask"], ["review", "Review"]]}
                    onChange={(v) => patchCfg({ defaultMode: v as AppSettings["defaultMode"] })}
                  />
                </Group>

                <Group title="Reasoning effort" hint="How much the model deliberates before acting. Deep and Max cost tokens and time; they earn it on hard debugging and design work.">
                  <Segmented
                    value={cfg.defaultEffort}
                    options={[["quick", "Quick"], ["standard", "Standard"], ["deep", "Deep"], ["max", "Max"]]}
                    onChange={(v) => patchCfg({ defaultEffort: v as AppSettings["defaultEffort"] })}
                  />
                </Group>

                <Group title="Working context" hint="How much conversation a chat accumulates before Helix compacts the middle. Always clamped to what the chosen model can actually accept.">
                  <Segmented
                    value={String(cfg.defaultContextLimit)}
                    options={CONTEXT_CHOICES.map((c) => [String(c), fmtK(c)] as [string, string])}
                    onChange={(v) => patchCfg({ defaultContextLimit: Number(v) })}
                  />
                </Group>

                <Group title="Appearance" hint="Follows your system by default.">
                  <Segmented
                    value={cfg.theme}
                    options={[["light", "Light"], ["dark", "Dark"], ["system", "System"]]}
                    onChange={(v) => patchCfg({ theme: v as Theme })}
                  />
                </Group>
              </>
            )}

            {section === "permissions" && cfg && (
              <>
                <Group
                  title="Autonomy"
                  hint="Risk is judged per call, not per tool: editing a file in your workspace is routine, installing a package or pushing a branch is not."
                >
                  <div className="choices">
                    {([
                      ["ask", "Confirm everything", "Every write, command and browser action waits for you. Slow, and the right default on someone else's repository."],
                      ["auto", "Routine work proceeds", "Editing files inside the workspace runs. Installs, git state, deletes and anything reaching outside still ask."],
                      ["full", "Never ask", "Nothing is confirmed, including irreversible commands. Only worth it inside a git repository you can revert."],
                    ] as const).map(([value, title, body]) => (
                      <label key={value} className={`choice ${cfg.autonomy === value ? "is-active" : ""}`}>
                        <input
                          type="radio"
                          name="autonomy"
                          checked={cfg.autonomy === value}
                          onChange={() => patchCfg({ autonomy: value })}
                        />
                        <span>
                          <b>{title}</b>
                          <span className="prov__hint">{body}</span>
                        </span>
                      </label>
                    ))}
                  </div>
                </Group>

                <Group title="Always-allowed tools" hint="Tools you have approved permanently. Remove one to be asked again.">
                  <TokenList
                    items={cfg.allowedTools}
                    empty="Nothing permanently allowed yet."
                    onRemove={(t) => patchCfg({ allowedTools: cfg.allowedTools.filter((x) => x !== t) })}
                  />
                </Group>

                <Group title="Always-allowed commands" hint="Matched by prefix, so “git log” covers every git log invocation. Keep these read-only.">
                  <TokenList
                    items={cfg.allowedCommands}
                    empty="No commands pre-approved."
                    mono
                    onRemove={(c) => patchCfg({ allowedCommands: cfg.allowedCommands.filter((x) => x !== c) })}
                  />
                  <AddRow
                    placeholder="npm run lint"
                    onAdd={(v) => patchCfg({ allowedCommands: [...new Set([...cfg.allowedCommands, v])] })}
                  />
                </Group>
              </>
            )}

            {section === "browser" && cfg && (
              <>
                <Group title="Status" hint="Helix drives a separate Chromium with its own profile — none of your cookies, extensions or logins.">
                  {env?.browser === "ready" && <p className="prov__hint">Chromium is installed and ready.</p>}

                  {env?.browser === "no-browser" && (
                    <>
                      <p className="prov__hint">
                        No browser is installed yet, so the browser tools and the Preview panel are unavailable. It is a one-time download of about 150MB, kept in your user profile and shared with anything else on this machine that uses it.
                      </p>
                      <button
                        className="btn btn--accent"
                        disabled={busy === "browser" || env?.browserInstalling}
                        onClick={installBrowser}
                        style={{ justifySelf: "start" }}
                      >
                        {busy === "browser" || env?.browserInstalling ? "Downloading…" : "Install Chromium"}
                      </button>
                    </>
                  )}

                  {env?.browser === "no-playwright" && (
                    <p className="prov__hint">
                      This build does not include the browser engine. Install it with{" "}
                      <code className="ic">npm i -D playwright --workspace server</code>, then reopen Helix.
                    </p>
                  )}
                </Group>

                <Group title="Default viewport" hint="What browser_open and the Preview panel start at. The agent can switch per call.">
                  <Segmented
                    value={cfg.browserViewport}
                    options={[["desktop", "Desktop 1440"], ["tablet", "Tablet 834"], ["mobile", "Mobile 390"]]}
                    onChange={(v) => patchCfg({ browserViewport: v as AppSettings["browserViewport"] })}
                  />
                </Group>

                <Group title="Show the browser window" hint="Off by default. Turn it on to watch the agent drive a page in a real window rather than only in the Preview panel.">
                  <label className="prov__toggle">
                    <input type="checkbox" checked={cfg.browserHeadful} onChange={(e) => patchCfg({ browserHeadful: e.target.checked })} />
                    <span>
                      <b>Run headful</b>
                      <span className="prov__hint">Takes effect the next time a browser session starts.</span>
                    </span>
                  </label>
                </Group>

                <Group title="Local sites" hint="Directories the agent is currently serving over http so it can test them properly, instead of over file://.">
                  {env?.sites?.length ? (
                    <ul className="plainlist">
                      {env.sites.map((s: any) => (
                        <li key={s.url}>
                          <a className="link num" href={s.url} target="_blank" rel="noreferrer">{s.url}</a>
                          <span className="prov__hint"> — {s.dir} · {s.hits} request{s.hits === 1 ? "" : "s"}</span>
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <p className="prov__hint">Nothing being served right now.</p>
                  )}
                </Group>

                <Group title="Web search" hint="Without a key, web_search parses a public results page — it works, but it is fragile. A Brave key makes it reliable.">
                  <label className="field">
                    <span className="label">brave search key</span>
                    <input
                      className="input"
                      type="password"
                      placeholder="optional"
                      defaultValue={cfg.braveApiKey}
                      spellCheck={false}
                      onBlur={(e) => e.target.value !== cfg.braveApiKey && patchCfg({ braveApiKey: e.target.value })}
                    />
                  </label>
                </Group>
              </>
            )}

            {section === "skills" && <SkillsPanel />}

            {section === "tools" && (
              <>
                <div className="toolcount">
                  <span className="stat__value num">{tools.length}</span>
                  <span className="prov__hint">
                    tools available to the agent — {tools.filter((t) => t.mutating).length} of them can change something, and ask first unless you have allowed them.
                  </span>
                </div>
                <div className="toolgrid">
                  {tools.map((t) => (
                    <div key={t.name} className="toolgrid__item" title={t.description}>
                      <span className="num">{t.name}</span>
                      {t.mutating && <span className="chip chip--accent">writes</span>}
                    </div>
                  ))}
                </div>

                <div className="hr" />
                <h3 className="settings__h">Plugins</h3>
                <p className="prov__hint">A plugin bundles skills and MCP servers into one installable folder or repo.</p>
                <PluginsPanel onChanged={loadTools} />

                <div className="hr" />
                <h3 className="settings__h">MCP servers</h3>
                <McpPanel />
              </>
            )}

            {section === "memory" && (
              <>
                <p className="prov__hint">
                  What the agent has chosen to remember about this workspace — architecture, conventions, traps and the reasons behind decisions. It rides in every system prompt, so keep it short and true.
                </p>
                {memory.trim() ? (
                  <pre className="memory">{memory}</pre>
                ) : (
                  <p className="prov__hint">Nothing written down yet. The agent adds notes with <code className="ic">memory_write</code> as it learns the project.</p>
                )}
              </>
            )}

            {section === "usage" && (
              <>
                <h3 className="settings__h">Free-tier usage today</h3>
                <p className="prov__hint">
                  Helix counts requests locally and waits out per-minute limits rather than failing a turn. When a provider refuses outright, that model is stood down and the work continues on another. Daily counts reset at midnight UTC.
                </p>
                <QuotaPanel />
              </>
            )}

            {section === "about" && (
              <>
                <dl className="facts">
                  <Fact k="Workspace" v={env?.cwd} />
                  <Fact k="Helix home" v={env?.helixHome} />
                  <Fact k="Config" v={cfg?.configPath} />
                  <Fact k="Platform" v={env?.platform} />
                  <Fact k="Node" v={env?.node} />
                  <Fact k="Tools" v={env ? `${env.tools} (${env.builtinTools} built in)` : undefined} />
                  <Fact k="Sessions here" v={env ? String(env.sessions) : undefined} />
                  <Fact k="Browser" v={BROWSER_STATE[env?.browser as keyof typeof BROWSER_STATE]} />
                  <Fact k="Uptime" v={env ? `${Math.floor(env.uptimeSec / 60)}m ${env.uptimeSec % 60}s` : undefined} />
                </dl>
                <p className="prov__hint">
                  Keyboard: <b>⌘N</b> new session · <b>⌘,</b> settings · <b>⌘B</b> sessions panel · <b>⌘J</b> inspector · <b>⌘L</b> voice.
                </p>
              </>
            )}
          </div>
        </div>

        <footer className="modal__foot">
          <span className="modal__msg num">{msg}</span>
          <button className="btn" onClick={onClose}>Close</button>
          {section === "providers" && (
            <button className="btn btn--accent" onClick={saveProviders} disabled={busy === "save"}>Save providers</button>
          )}
        </footer>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Small pieces                                                        */
/* ------------------------------------------------------------------ */

function Group({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return (
    <section className="group">
      <h3 className="settings__h">{title}</h3>
      {hint && <p className="prov__hint">{hint}</p>}
      {children}
    </section>
  );
}

function Segmented({ value, options, onChange }: { value: string; options: [string, string][]; onChange: (v: string) => void }) {
  return (
    <div className="seg" role="radiogroup">
      {options.map(([v, label]) => (
        <button
          key={v}
          role="radio"
          aria-checked={value === v}
          className={`seg__item ${value === v ? "is-active" : ""}`}
          onClick={() => onChange(v)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function TokenList({ items, empty, mono, onRemove }: { items: string[]; empty: string; mono?: boolean; onRemove: (v: string) => void }) {
  if (!items.length) return <p className="prov__hint">{empty}</p>;
  return (
    <ul className="tokens">
      {items.map((t) => (
        <li key={t} className={`token ${mono ? "num" : ""}`}>
          {t}
          <button className="token__x" onClick={() => onRemove(t)} aria-label={`Remove ${t}`}><Trash size={11} /></button>
        </li>
      ))}
    </ul>
  );
}

function AddRow({ placeholder, onAdd }: { placeholder: string; onAdd: (v: string) => void }) {
  const [value, setValue] = React.useState("");
  const commit = () => { if (value.trim()) { onAdd(value.trim()); setValue(""); } };
  return (
    <div className="addrow">
      <input
        className="input num"
        placeholder={placeholder}
        value={value}
        spellCheck={false}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); commit(); } }}
      />
      <button className="btn btn--sm" onClick={commit} disabled={!value.trim()}>Add</button>
    </div>
  );
}

function Fact({ k, v }: { k: string; v?: string }) {
  return (
    <>
      <dt className="label">{k}</dt>
      <dd className="num">{v ?? "—"}</dd>
    </>
  );
}
