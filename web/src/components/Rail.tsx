import React from "react";
import { actions, useStore } from "../state/store";
import { Folder, Helix, Plus, Sliders, Trash } from "../icons";
import { desktop } from "../lib/desktop";

function relTime(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "now";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86400)}d`;
}

function WorkspacePicker({ onClose }: { onClose: () => void }) {
  const cwd = useStore((s) => s.cwd);
  const [dir, setDir] = React.useState<{ path: string; parent: string; entries: { name: string; dir: boolean }[] } | null>(null);
  const [path, setPath] = React.useState(cwd);

  React.useEffect(() => {
    fetch(`/api/dir?path=${encodeURIComponent(path)}`)
      .then((r) => r.json())
      .then((d) => !d.error && setDir(d))
      .catch(() => {});
  }, [path]);

  return (
    <div className="sheet" role="dialog" aria-label="Choose workspace">
      <div className="sheet__head">
        <span className="label">workspace</span>
        {/* In the desktop app the system picker knows about drives, network
            shares and pinned folders; this list does not. */}
        {desktop() && (
          <button className="btn btn--ghost btn--sm" onClick={() => { void desktop()!.chooseFolder(); onClose(); }}>
            browse…
          </button>
        )}
        <button className="btn btn--ghost btn--sm" onClick={onClose}>close</button>
      </div>
      <input className="input" value={path} onChange={(e) => setPath(e.target.value)} spellCheck={false} />
      <div className="sheet__list">
        {dir && dir.parent !== dir.path && (
          <button className="sheet__row" onClick={() => setPath(dir.parent)}>
            <Folder size={13} /> ..
          </button>
        )}
        {dir?.entries.filter((e) => e.dir).map((e) => (
          <button key={e.name} className="sheet__row" onClick={() => setPath(`${dir.path.replace(/[\\/]$/, "")}/${e.name}`)}>
            <Folder size={13} /> {e.name}
          </button>
        ))}
      </div>
      <button
        className="btn btn--accent"
        onClick={() => { actions.setCwd(path); onClose(); }}
      >
        Open this folder
      </button>
    </div>
  );
}

export function Rail({ onSettings }: { onSettings: () => void }) {
  const sessions = useStore((s) => s.sessions);
  const current = useStore((s) => s.session?.id);
  const cwd = useStore((s) => s.cwd);
  const connected = useStore((s) => s.connected);
  const [picking, setPicking] = React.useState(false);

  return (
    <aside className="rail">
      <div className="rail__brand">
        <span className="rail__logo"><Helix size={19} /></span>
        <span className="rail__name">Helix</span>
        <span className={`rail__status ${connected ? "is-live" : ""}`} title={connected ? "Connected to harness" : "Disconnected"} />
      </div>

      <button className="rail__new" onClick={actions.newSession}>
        <Plus size={13} /> New session <kbd>⌘N</kbd>
      </button>

      <div className="rail__sectionhead label">sessions</div>
      <div className="rail__list">
        {sessions.map((s) => (
          <div key={s.id} className={`rail__item ${s.id === current ? "is-active" : ""}`}>
            <button className="rail__itembtn" onClick={() => actions.open(s.id)}>
              <span className="rail__title">{s.title}</span>
              <span className="rail__meta num">
                {relTime(s.updatedAt)}
                {s.totals.costUsd ? ` · $${s.totals.costUsd.toFixed(2)}` : ""}
              </span>
            </button>
            <button className="rail__del" onClick={() => actions.remove(s.id)} title="Delete session">
              <Trash size={12} />
            </button>
          </div>
        ))}
        {!sessions.length && <p className="rail__none">No sessions yet.</p>}
      </div>

      <div className="rail__foot">
        <button className="rail__cwd" onClick={() => setPicking((p) => !p)} title={cwd}>
          <Folder size={13} />
          <span className="rail__cwdtext num">{cwd.split(/[\\/]/).slice(-2).join("/") || "…"}</span>
        </button>
        <button className="btn btn--ghost btn--sm" onClick={onSettings} title="Settings">
          <Sliders size={14} />
        </button>
      </div>

      {picking && <WorkspacePicker onClose={() => setPicking(false)} />}
    </aside>
  );
}
