import React from "react";
import { actions, connect, useStore } from "./state/store";
import { Rail } from "./components/Rail";
import { Thread } from "./components/Thread";
import { Composer } from "./components/Composer";
import { Inspector } from "./components/Inspector";
import { Settings } from "./components/Settings";
import { Notices, Permission } from "./components/Permission";
import { VoiceBar } from "./components/Voice";
import { Resizer, usePanelSize } from "./components/Resizer";
import { PanelLeft, PanelRight, Sliders } from "./icons";
import { ThinkingOrb, type OrbState } from "./components/ThinkingOrb";
import { onDesktop } from "./lib/desktop";
import "./styles/tokens.css";
import "./styles/app.css";

function TopBar({
  onToggleRail,
  onToggleInspector,
  onSettings,
  railHidden,
  inspectorHidden,
}: {
  onToggleRail: () => void;
  onToggleInspector: () => void;
  onSettings: () => void;
  railHidden: boolean;
  inspectorHidden: boolean;
}) {
  const session = useStore((s) => s.session);
  const status = useStore((s) => s.status);
  const detail = useStore((s) => s.statusDetail);
  const totals = useStore((s) => s.totals);
  const cwd = useStore((s) => s.cwd);
  const parts = cwd.split(/[\\/]/).filter(Boolean);

  return (
    <header className="topbar">
      <button className="topbar__toggle" onClick={onToggleRail} title={railHidden ? "Show sessions" : "Hide sessions"} aria-pressed={!railHidden}>
        <PanelLeft size={14} />
      </button>

      <nav className="crumbs" aria-label="Workspace path">
        {parts.slice(-3).map((p, i, arr) => (
          <React.Fragment key={i}>
            <span className={`crumbs__part ${i === arr.length - 1 ? "is-last" : ""}`}>{p}</span>
            {i < arr.length - 1 && <span className="crumbs__sep">/</span>}
          </React.Fragment>
        ))}
      </nav>

      <h1 className="topbar__title">{session?.title ?? "Helix"}</h1>

      <div className="topbar__right">
        {status !== "idle" && detail && <span className="topbar__detail">{detail}</span>}
        {totals.costUsd ? <span className="topbar__cost num">${totals.costUsd.toFixed(3)}</span> : null}
        <span className={`pulse pulse--${status}`}>
          <ThinkingOrb state={status as OrbState} size={16} />
          <span className="label">{status}</span>
        </span>
        <button className="topbar__toggle" onClick={onToggleInspector} title={inspectorHidden ? "Show inspector" : "Hide inspector"} aria-pressed={!inspectorHidden}>
          <PanelRight size={14} />
        </button>
        {/* The rail hides itself on a narrow window, and it used to take the
            only way into Settings with it. */}
        <button className="topbar__toggle" onClick={onSettings} title="Settings" aria-label="Settings">
          <Sliders size={14} />
        </button>
      </div>
    </header>
  );
}

export default function App() {
  const [settings, setSettings] = React.useState(false);
  const [voice, setVoice] = React.useState(false);
  const [rail, setRail] = usePanelSize("rail");
  const [inspector, setInspector] = usePanelSize("inspector");

  React.useEffect(() => {
    connect();
  }, []);

  // The native menu bar drives the same actions the keyboard does.
  React.useEffect(() => {
    const off = [
      onDesktop("onSetCwd", (dir: string) => actions.setCwd(dir)),
      onDesktop("onNewSession", () => actions.newSession()),
      onDesktop("onSettings", () => setSettings(true)),
    ];
    return () => off.forEach((f) => f());
  }, []);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const meta = e.metaKey || e.ctrlKey;
      if (meta && e.key.toLowerCase() === "n") { e.preventDefault(); actions.newSession(); }
      if (meta && e.key === ",") { e.preventDefault(); setSettings(true); }
      if (meta && e.key === "b") { e.preventDefault(); setRail((r) => ({ ...r, collapsed: !r.collapsed })); }
      if (meta && e.key === "j") { e.preventDefault(); setInspector((r) => ({ ...r, collapsed: !r.collapsed })); }
      if (meta && e.key.toLowerCase() === "l") { e.preventDefault(); setVoice((v) => !v); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setRail, setInspector]);

  return (
    <div className={`app ${rail.collapsed ? "app--no-rail" : ""} ${inspector.collapsed ? "app--no-inspector" : ""}`}>
      {!rail.collapsed && (
        <>
          <button
            className="scrim"
            aria-label="Close the sessions panel"
            onClick={() => setRail((r) => ({ ...r, collapsed: true }))}
          />
          <Rail onSettings={() => setSettings(true)} />
        </>
      )}
      <Resizer side="rail" size={rail} onChange={setRail} />

      <main className="main">
        <TopBar
          onToggleRail={() => setRail({ ...rail, collapsed: !rail.collapsed })}
          onToggleInspector={() => setInspector({ ...inspector, collapsed: !inspector.collapsed })}
          onSettings={() => setSettings(true)}
          railHidden={rail.collapsed}
          inspectorHidden={inspector.collapsed}
        />
        <Thread />
        {voice && <VoiceBar onClose={() => setVoice(false)} />}
        <Composer onVoice={() => setVoice((v) => !v)} voiceOpen={voice} />
      </main>

      <Resizer side="inspector" size={inspector} onChange={setInspector} />
      {!inspector.collapsed && <Inspector />}

      {settings && <Settings onClose={() => setSettings(false)} />}
      <Permission />
      <Notices />
    </div>
  );
}
