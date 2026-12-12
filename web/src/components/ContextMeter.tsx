import React from "react";
import { CONTEXT_PRESETS } from "../lib/protocol";
import { actions, useStore } from "../state/store";
import { ChevronDown } from "../icons";

/**
 * How full this chat is, and how full you want to let it get.
 *
 * The number that matters is not the model's advertised window but the one
 * Helix will actually use before it compacts the middle of the conversation —
 * so the control shows the working window, the model's ceiling when that is
 * lower, and a bar that fills as the transcript grows.
 */

const fmt = (n: number) =>
  n >= 1_000_000 ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M` : `${Math.round(n / 1000)}k`;

export function ContextMeter() {
  const session = useStore((s) => s.session);
  const models = useStore((s) => s.models);
  const context = useStore((s) => s.context);
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  if (!session) return null;

  const spec = models.find((m) => m.id === session.modelId);
  const asked = session.contextLimit || 1_000_000;
  const ceiling = spec?.contextWindow ?? asked;
  const working = Math.min(asked, ceiling);
  const used = context?.used ?? 0;
  const pct = Math.min(100, (used / working) * 100);
  // Compaction runs at 72%; past that the middle of the chat gets summarised.
  const level = pct >= 72 ? "high" : pct >= 45 ? "mid" : "low";

  return (
    <div className="picker" ref={ref}>
      <button
        className="picker__btn ctx"
        onClick={() => setOpen((o) => !o)}
        aria-haspopup="listbox"
        aria-expanded={open}
        title={`${used.toLocaleString()} of ${working.toLocaleString()} tokens used in this chat`}
      >
        <span className={`ctx__bar ctx__bar--${level}`}>
          <span className="ctx__fill" style={{ width: `${Math.max(2, pct)}%` }} />
        </span>
        <span className="picker__label num">{fmt(working)}</span>
        <ChevronDown size={12} />
      </button>

      {open && (
        <div className="picker__menu picker__menu--narrow" role="listbox">
          <div className="ctx__head">
            <span className="label">context used</span>
            <span className="num">{used.toLocaleString()} / {working.toLocaleString()}</span>
          </div>
          <div className="ctx__track">
            <span className={`ctx__fill ctx__fill--${level}`} style={{ width: `${Math.max(1, pct)}%` }} />
          </div>
          <p className="picker__none ctx__note">
            At 72% Helix summarises the middle of the chat and keeps the start and the recent turns intact.
          </p>
          <div className="picker__scroll">
            {CONTEXT_PRESETS.map((n) => {
              const capped = n > ceiling;
              return (
                <button
                  key={n}
                  role="option"
                  aria-selected={asked === n}
                  className={`picker__item ${asked === n ? "is-active" : ""} ${capped ? "is-locked" : ""}`}
                  onClick={() => { actions.setContextLimit(n); setOpen(false); }}
                >
                  <span className="picker__name num">{fmt(n)}</span>
                  {capped && <span className="picker__meta">{spec?.label} caps at {fmt(ceiling)}</span>}
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
