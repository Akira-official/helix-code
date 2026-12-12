import React from "react";
import { VoiceLink, type VoiceState } from "../lib/voice";
import { pushNotice, useStore } from "../state/store";
import { Mic, MicOff, Phone, PhoneOff, X } from "../icons";
import { ThinkingOrb } from "./ThinkingOrb";

/**
 * The call bar. Talking to Helix is a conversation with the model that
 * *dispatches* work, so the panel shows two things: what is being said, and
 * what got handed to the agent as a result.
 */

interface Line {
  who: "user" | "helix";
  text: string;
  at: number;
}

export function VoiceBar({ onClose }: { onClose: () => void }) {
  const sessionId = useStore((s) => s.session?.id);
  const models = useStore((s) => s.models);
  const liveModels = React.useMemo(() => models.filter((m) => m.live && m.available !== false), [models]);

  const [state, setState] = React.useState<VoiceState>("idle");
  const [detail, setDetail] = React.useState<string>();
  const [lines, setLines] = React.useState<Line[]>([]);
  const [level, setLevel] = React.useState(0);
  const [muted, setMuted] = React.useState(false);
  const [modelId, setModelId] = React.useState(liveModels[0]?.id ?? "");
  const link = React.useRef<VoiceLink | null>(null);
  const scroller = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!modelId && liveModels.length) setModelId(liveModels[0].id);
  }, [liveModels, modelId]);

  React.useEffect(() => {
    return () => link.current?.stop();
  }, []);

  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [lines]);

  const append = (who: "user" | "helix", text: string) => {
    setLines((prev) => {
      const last = prev[prev.length - 1];
      // Live transcription streams in fragments; merge them into one bubble.
      if (last && last.who === who && Date.now() - last.at < 4000)
        return [...prev.slice(0, -1), { ...last, text: last.text + text, at: Date.now() }];
      return [...prev.slice(-40), { who, text, at: Date.now() }];
    });
  };

  const start = async () => {
    if (!sessionId) return;
    const l = new VoiceLink({
      onState: (s, d) => { setState(s); setDetail(d); if (s === "error" && d) pushNotice("error", d); },
      onTranscript: append,
      onDelegate: (instruction) => {
        setLines((prev) => [...prev, { who: "helix", text: `▸ handed to the agent: ${instruction}`, at: Date.now() }]);
        pushNotice("info", "Voice handed a task to the agent.");
      },
      onLevel: setLevel,
    });
    link.current = l;
    await l.start(sessionId, modelId);
  };

  const hangUp = () => {
    link.current?.stop();
    link.current = null;
    setState("idle");
    setLevel(0);
  };

  const live = state !== "idle" && state !== "error";
  const bars = Array.from({ length: 14 }, (_, i) => {
    const distance = Math.abs(i - 6.5) / 6.5;
    const h = live ? Math.max(0.12, level * 2.6 * (1 - distance * 0.65)) : 0.12;
    return Math.min(1, h);
  });

  return (
    <div className="voice">
      <div className="voice__head">
        <span className={`voice__status voice__status--${state}`}>
          <span className="voice__dot" />
          <span className="label">{state === "idle" ? "not connected" : state}</span>
        </span>
        {detail && <span className="voice__detail num">{detail}</span>}
        <span className="voice__spacer" />
        {!live && liveModels.length > 1 && (
          <select className="voice__select" value={modelId} onChange={(e) => setModelId(e.target.value)}>
            {liveModels.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
          </select>
        )}
        <button className="btn btn--ghost btn--sm" onClick={onClose} aria-label="Close voice panel"><X size={13} /></button>
      </div>

      <div className="voice__stage">
        <ThinkingOrb state={live ? (state === "speaking" ? "streaming" : "listening") : "idle"} size={44} level={level} />
      </div>

      <div className="voice__meter" aria-hidden="true">
        {bars.map((h, i) => (
          <span key={i} className="voice__bar" style={{ transform: `scaleY(${h})` }} />
        ))}
      </div>

      {lines.length > 0 && (
        <div className="voice__lines" ref={scroller}>
          {lines.map((l, i) => (
            <p key={i} className={`voice__line voice__line--${l.who}`}>
              <span className="label">{l.who === "user" ? "you" : "helix"}</span>
              {l.text}
            </p>
          ))}
        </div>
      )}

      <div className="voice__controls">
        {live ? (
          <>
            <button className="btn" onClick={() => { const next = !muted; setMuted(next); link.current?.setMuted(next); }}>
              {muted ? <MicOff size={13} /> : <Mic size={13} />} {muted ? "Unmute" : "Mute"}
            </button>
            <button className="btn btn--danger" onClick={hangUp}><PhoneOff size={13} /> End call</button>
          </>
        ) : (
          <button className="btn btn--accent" onClick={start} disabled={!sessionId || !liveModels.length}>
            <Phone size={13} /> {liveModels.length ? "Start voice session" : "Add a Gemini key to use voice"}
          </button>
        )}
        <span className="voice__hint">
          {live ? "Speak normally. Ask for work and it hands the task to the agent." : "Free on the Gemini Live tier."}
        </span>
      </div>
    </div>
  );
}
