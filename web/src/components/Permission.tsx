import React from "react";
import { actions, dismissNotice, useStore } from "../state/store";
import { Alert, X } from "../icons";

export function Permission() {
  const ask = useStore((s) => s.permission);

  React.useEffect(() => {
    if (!ask) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Enter") actions.answerPermission("allow");
      if (e.key === "Escape") actions.answerPermission("deny");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [ask]);

  if (!ask) return null;
  const input = ask.input as any;
  const preview =
    input?.command ??
    (input?.content != null ? String(input.content).slice(0, 1200) : null) ??
    (input?.old_string != null ? `- ${input.old_string}\n+ ${input.new_string}` : null) ??
    JSON.stringify(input, null, 2).slice(0, 1200);

  return (
    <div className="modal" role="dialog" aria-modal="true" aria-label="Permission required">
      <div className="modal__backdrop" />
      <div className="modal__card">
        <header className="modal__head">
          <div className="perm__title">
            <span className="perm__icon"><Alert size={14} /></span>
            <div>
              <h2 className="modal__title">{ask.summary}</h2>
              <p className="modal__sub num">{ask.tool}</p>
            </div>
          </div>
        </header>
        <pre className="perm__preview">{preview}</pre>
        <footer className="modal__foot">
          <button className="btn" onClick={() => actions.answerPermission("deny")}>Deny <kbd>esc</kbd></button>
          <button className="btn" onClick={() => actions.answerPermission("allow_always")}>Always allow {ask.tool}</button>
          <button className="btn btn--accent" onClick={() => actions.answerPermission("allow")}>Allow <kbd>↵</kbd></button>
        </footer>
      </div>
    </div>
  );
}

export function Notices() {
  const notices = useStore((s) => s.notices);
  React.useEffect(() => {
    const t = setInterval(() => {
      for (const n of notices) if (Date.now() - n.at > 7000) dismissNotice(n.id);
    }, 1500);
    return () => clearInterval(t);
  }, [notices]);

  if (!notices.length) return null;
  return (
    <div className="notices" role="status" aria-live="polite">
      {notices.map((n) => (
        <div key={n.id} className={`notice notice--${n.level}`}>
          <span>{n.message}</span>
          <button className="notice__x" onClick={() => dismissNotice(n.id)} aria-label="Dismiss"><X size={12} /></button>
        </div>
      ))}
    </div>
  );
}
