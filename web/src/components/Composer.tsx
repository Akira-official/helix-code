import React from "react";
import type { AgentMode, Effort } from "../lib/protocol";
import { actions, pushNotice, setAutonomy, useStore } from "../state/store";
import { Check, ChevronDown, Gauge, Phone, Send, Stop } from "../icons";
import { ContextMeter } from "./ContextMeter";

const MODES: { id: AgentMode; label: string; hint: string }[] = [
  { id: "build", label: "Build", hint: "Full tools — reads, writes, runs commands" },
  { id: "plan", label: "Plan", hint: "Read-only. Investigates, then proposes a plan" },
  { id: "ask", label: "Ask", hint: "Answers questions about the codebase" },
  { id: "review", label: "Review", hint: "Hunts for real defects in the current code" },
];

const EFFORTS: { id: Effort; label: string; hint: string }[] = [
  { id: "quick", label: "Quick", hint: "Act immediately, minimal deliberation" },
  { id: "standard", label: "Standard", hint: "Think before non-trivial steps" },
  { id: "deep", label: "Deep", hint: "Enumerate approaches, predict failures, review its own diff" },
  { id: "max", label: "Max", hint: "Full investigation, self-attack, second opinions, double verification" },
];

function EffortSwitch() {
  const effort = useStore((s) => s.session?.effort ?? "standard");
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);
  const current = EFFORTS.find((e) => e.id === effort) ?? EFFORTS[1];
  return (
    <div className="picker" ref={ref}>
      <button className="picker__btn" onClick={() => setOpen((o) => !o)} title="How hard the model thinks before acting" aria-haspopup="listbox" aria-expanded={open}>
        <Gauge size={13} />
        <span className="picker__label">{current.label}</span>
      </button>
      {open && (
        <div className="picker__menu picker__menu--narrow" role="listbox">
          <div className="picker__scroll">
            {EFFORTS.map((e) => (
              <button
                key={e.id}
                role="option"
                aria-selected={e.id === effort}
                className={`picker__item picker__item--stacked ${e.id === effort ? "is-active" : ""}`}
                onClick={() => { actions.setEffort(e.id); setOpen(false); }}
              >
                <span className="picker__name">{e.label}</span>
                <span className="picker__sub">{e.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

const AUTONOMY: { id: "ask" | "auto" | "full"; label: string; hint: string }[] = [
  { id: "ask", label: "Ask", hint: "Confirm every change before it happens" },
  { id: "auto", label: "Auto", hint: "Routine edits run; installs, git and anything outside the workspace still ask" },
  { id: "full", label: "Full", hint: "Never ask. Best inside a repo you can revert" },
];

function AutonomySwitch() {
  const level = useStore((s) => s.autonomy);
  const [open, setOpen] = React.useState(false);
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const current = AUTONOMY.find((a) => a.id === level) ?? AUTONOMY[1];
  return (
    <div className="picker" ref={ref}>
      <button
        className={`picker__btn ${level === "full" ? "picker__btn--hot" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={current.hint}
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {level !== "ask" && <Check size={12} />}
        <span className="picker__label">{current.label}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="picker__menu picker__menu--narrow" role="listbox">
          <div className="picker__scroll">
            {AUTONOMY.map((a) => (
              <button
                key={a.id}
                role="option"
                aria-selected={a.id === level}
                className={`picker__item picker__item--stacked ${a.id === level ? "is-active" : ""}`}
                onClick={() => { setAutonomy(a.id); setOpen(false); }}
              >
                <span className="picker__name">{a.label}</span>
                <span className="picker__sub">{a.hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function ModeSwitch() {
  const mode = useStore((s) => s.session?.mode ?? "build");
  return (
    <div className="modes" role="tablist" aria-label="Agent mode">
      {MODES.map((m) => (
        <button
          key={m.id}
          role="tab"
          aria-selected={mode === m.id}
          className={`modes__item ${mode === m.id ? "is-active" : ""}`}
          title={m.hint}
          onClick={() => actions.setMode(m.id)}
        >
          {m.label}
        </button>
      ))}
    </div>
  );
}

export function ModelPicker() {
  const models = useStore((s) => s.models);
  const current = useStore((s) => s.session?.modelId);
  const [open, setOpen] = React.useState(false);
  const [q, setQ] = React.useState("");
  const ref = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => { if (!ref.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  const spec = models.find((m) => m.id === current);
  const pick = (m: (typeof models)[number]) => {
    if (m.available === false) {
      pushNotice("warn", `${m.label} needs a ${m.provider} API key — add one in Settings.`);
      return;
    }
    actions.setModel(m.id);
    setOpen(false);
  };
  const filtered = models.filter((m) => (m.label + m.id).toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, typeof models>();
  for (const m of filtered) groups.set(m.provider, [...(groups.get(m.provider) ?? []), m]);

  return (
    <div className="picker" ref={ref}>
      <button className="picker__btn" onClick={() => setOpen((o) => !o)} aria-haspopup="listbox" aria-expanded={open}>
        <span className="picker__dot" />
        <span className="picker__label">{spec?.label ?? current?.split("/").pop() ?? "no model"}</span>
        <ChevronDown size={12} />
      </button>
      {open && (
        <div className="picker__menu" role="listbox">
          <input
            className="picker__search"
            autoFocus
            placeholder="Filter models…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="picker__scroll">
            {[...groups.entries()].map(([provider, list]) => (
              <div key={provider} className="picker__group">
                <div className="label picker__grouphead">{provider}</div>
                {list.map((m) => (
                  <button
                    key={m.id}
                    role="option"
                    aria-selected={m.id === current}
                    className={`picker__item ${m.id === current ? "is-active" : ""} ${m.available === false ? "is-locked" : ""}`}
                    onClick={() => pick(m)}
                  >
                    <span className="picker__name">{m.label}</span>
                    {m.available === false ? (
                      <span className="picker__meta">needs key</span>
                    ) : (
                      <>
                        <span className="picker__meta num">{Math.round(m.contextWindow / 1000)}k</span>
                        {m.supportsThinking && <span className="chip chip--accent">reasons</span>}
                      </>
                    )}
                  </button>
                ))}
              </div>
            ))}
            {!filtered.length && (
              <p className="picker__none">
                No models. Add a provider key in Settings, then hit refresh to pull the live list.
              </p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

export function Composer({ onVoice, voiceOpen }: { onVoice: () => void; voiceOpen: boolean }) {
  const status = useStore((s) => s.status);
  const connected = useStore((s) => s.connected);
  const [text, setText] = React.useState("");
  const ta = React.useRef<HTMLTextAreaElement>(null);
  const busy = status !== "idle" && status !== "error";

  const resize = () => {
    const el = ta.current;
    if (!el) return;
    el.style.height = "0px";
    el.style.height = Math.min(el.scrollHeight, 320) + "px";
  };
  React.useLayoutEffect(resize, [text]);

  React.useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && busy) actions.cancel();
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") submit();
      if (e.key === "i" && !e.metaKey && !e.ctrlKey && document.activeElement === document.body) {
        e.preventDefault();
        ta.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const submit = () => {
    if (!text.trim()) return;
    // While the agent is working this becomes steering: it lands before the
    // next step instead of forcing the user to stop everything.
    actions.prompt(text);
    setText("");
  };

  return (
    <div className="composer">
      <div className="composer__frame">
        <textarea
          ref={ta}
          className="composer__input"
          rows={1}
          value={text}
          placeholder={!connected ? "Reconnecting to the harness…" : busy ? "Steer it — this lands before the next step…" : "Describe the change, the bug, or the thing to build…"}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              submit();
            }
          }}
        />
        <div className="composer__bar">
          <ModeSwitch />
          <span className="composer__spacer" />
          {/* One cluster so the controls wrap together and Send never strands. */}
          <div className="composer__tools">
            <button
              className={`btn ${voiceOpen ? "btn--primary" : ""}`}
              onClick={onVoice}
              title="Talk to Helix"
              aria-pressed={voiceOpen}
            >
              <Phone size={13} /> Voice
            </button>
            <AutonomySwitch />
            <ContextMeter />
            <EffortSwitch />
            <ModelPicker />
            {busy ? (
              <button className="btn btn--primary" onClick={actions.cancel}>
                <Stop size={12} /> Stop <kbd>esc</kbd>
              </button>
            ) : (
              <button className="btn btn--accent" onClick={submit} disabled={!text.trim() || !connected}>
                Send <Send size={13} />
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
