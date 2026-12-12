import React from "react";
import type { ContentBlock, Message } from "../lib/protocol";
import { actions, useStore } from "../state/store";
import { Markdown } from "../lib/markdown";
import { ToolCard } from "./ToolCard";
import { Brain, ChevronDown, Helix } from "../icons";
import { ThinkingOrb, type OrbState } from "./ThinkingOrb";

type ToolResult = Extract<ContentBlock, { type: "tool_result" }>;

function Thinking({ text, live }: { text: string; live: boolean }) {
  const [open, setOpen] = React.useState(false);
  const words = text.trim().split(/\s+/).length;
  return (
    <div className={`think ${live ? "think--live" : ""}`}>
      <button className="think__head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <Brain size={13} />
        <span className="label">{live ? "thinking" : "thought"}</span>
        <span className="think__count num">{words}w</span>
        <ChevronDown size={12} className={`tool__chev ${open ? "is-open" : ""}`} />
      </button>
      {(open || live) && <div className="think__body">{live ? text.slice(-1200) : text}</div>}
    </div>
  );
}

function Evidence({ images }: { images: any[] }) {
  return (
    <div className="turn turn--evidence">
      <div className="evidence">
        <span className="label">seen by the model</span>
        <div className="evidence__grid">
          {images.map((im, i) => (
            <figure key={i} className="evidence__item">
              <img src={`data:${im.mediaType};base64,${im.data}`} alt={im.label ?? "attached image"} loading="lazy" />
              {im.label && <figcaption className="num">{im.label}</figcaption>}
            </figure>
          ))}
        </div>
      </div>
    </div>
  );
}

const UserMessage = React.memo(function UserMessage({ m }: { m: Message }) {
  const text = m.blocks.filter((b) => b.type === "text").map((b: any) => b.text).join("\n");
  const images = m.blocks.filter((b) => b.type === "image") as any[];
  // Images handed to the model are evidence, shown as such rather than as a prompt.
  if (images.length) return <Evidence images={images} />;
  if (!text.trim()) return null;
  return (
    <div className="turn turn--user">
      <div className="bubble">{text}</div>
      <button className="turn__rewind" onClick={() => actions.rewind(m.id)} title="Rewind the conversation to just before this message">
        rewind
      </button>
    </div>
  );
});

// Finished turns never change; only the live one needs to re-render.
const AssistantMessage = React.memo(function AssistantMessage({ m, results, streaming }: { m: Message; results: Map<string, ToolResult>; streaming: boolean }) {
  const status = useStore((s) => s.status);
  return (
    <div className="turn turn--assistant">
      <div className="turn__gutter">
        {/* The live turn shows the orb; finished turns keep the quiet mark. */}
        <span className={`turn__mark ${streaming ? "turn__mark--live" : ""}`}>
          {streaming ? <ThinkingOrb state={status as OrbState} size={24} /> : <Helix size={15} />}
        </span>
      </div>
      <div className="turn__body">
        {m.blocks.map((b, i) => {
          const last = i === m.blocks.length - 1;
          if (b.type === "thinking") return <Thinking key={i} text={b.text} live={streaming && last} />;
          if (b.type === "text") return b.text.trim() ? <Markdown key={i} text={b.text} /> : null;
          if (b.type === "tool_use") return <ToolCard key={b.id} call={b} result={results.get(b.id)} />;
          return null;
        })}
      </div>
    </div>
  );
});

export function Thread() {
  const session = useStore((s) => s.session);
  const status = useStore((s) => s.status);
  const scroller = React.useRef<HTMLDivElement>(null);
  const pinned = React.useRef(true);

  const messages = session?.messages ?? [];

  // Collect every tool result so calls can render their outcome in place.
  const results = React.useMemo(() => {
    const map = new Map<string, ToolResult>();
    for (const m of messages)
      for (const b of m.blocks) if (b.type === "tool_result") map.set(b.id, b);
    return map;
  }, [messages]);

  React.useLayoutEffect(() => {
    const el = scroller.current;
    if (el && pinned.current) el.scrollTop = el.scrollHeight;
  });

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
  };

  const visible = messages.filter(
    (m) => m.role === "assistant" || m.blocks.some((b) => b.type === "text" || b.type === "image"),
  );

  return (
    <div className="thread" ref={scroller} onScroll={onScroll}>
      <div className="thread__inner">
        {!visible.length && <EmptyState />}
        {visible.map((m, i) =>
          m.role === "user" ? (
            <UserMessage key={m.id} m={m} />
          ) : (
            <AssistantMessage
              key={m.id}
              m={m}
              results={results}
              streaming={i === visible.length - 1 && status !== "idle"}
            />
          ),
        )}
        {status !== "idle" && status !== "streaming" && <Working />}
        <div className="thread__tail" />
      </div>
    </div>
  );
}

const WORKING_WORD: Record<string, string> = {
  thinking: "thinking",
  streaming: "writing",
  tool: "working",
  error: "stopped",
  idle: "idle",
};

function Working() {
  const detail = useStore((s) => s.statusDetail);
  const status = useStore((s) => s.status);
  return (
    <div className="working">
      <ThinkingOrb state={status as OrbState} size={22} />
      <span className="label">{detail ?? WORKING_WORD[status] ?? "working"}</span>
    </div>
  );
}

function EmptyState() {
  const cwd = useStore((s) => s.cwd);
  const suggestions = [
    "Map this codebase and tell me how it fits together",
    "Find the bug behind the failing test and fix it",
    "Build a settings page that matches the existing design system",
    "Review the last change for correctness and edge cases",
  ];
  return (
    <div className="empty">
      <h1 className="empty__title">
        What are we <em>building</em>?
      </h1>
      <p className="empty__path num">{cwd || "…"}</p>
      <div className="empty__grid">
        {suggestions.map((s) => (
          <button key={s} className="empty__card" onClick={() => actions.prompt(s)}>
            <span>{s}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
