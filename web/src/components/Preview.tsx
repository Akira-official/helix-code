import React from "react";
import { useStore } from "../state/store";
import { Eye, Globe, Plug, Refresh, Sliders, Terminal, X } from "../icons";

/**
 * The in-app browser.
 *
 * Frames arrive from Chrome's own screencast on the server and are painted
 * straight into an <img> whose src is assigned imperatively — a React render per
 * frame at 15fps would be pure waste. Clicks, typing and scrolling are mapped
 * back into page coordinates and replayed in the real browser, so this is a
 * usable browser rather than a video of one.
 *
 * It is the same page the agent drives, so you watch the work happen.
 */

type Device = "desktop" | "tablet" | "mobile";
type Drawer = "console" | "network" | "storage" | null;

interface NetRow {
  id: number;
  method: string;
  url: string;
  status: number;
  ms: number;
  hasBody?: boolean;
  error?: string;
}

/** URLs are long and the panel is narrow; the tail is the informative half. */
const short = (u: string) => {
  try {
    const { pathname, search, host } = new URL(u);
    const tail = `${pathname}${search}`;
    return tail.length > 44 ? `…${tail.slice(-43)}` : `${host}${tail}`;
  } catch {
    return u.slice(0, 50);
  }
};

const SIZES: Record<Device, { width: number; height: number; label: string }> = {
  desktop: { width: 1440, height: 900, label: "1440" },
  tablet: { width: 834, height: 1112, label: "834" },
  mobile: { width: 390, height: 844, label: "390" },
};

export function Preview() {
  const sessionId = useStore((s) => s.session?.id);
  const [connected, setConnected] = React.useState(false);
  const [unavailable, setUnavailable] = React.useState<string | null>(null);
  const [url, setUrl] = React.useState("");
  const [draft, setDraft] = React.useState("");
  const [device, setDevice] = React.useState<Device>("desktop");
  const [errors, setErrors] = React.useState(0);
  const [failed, setFailed] = React.useState(0);
  const [drawer, setDrawer] = React.useState<Drawer>(null);
  const [lines, setLines] = React.useState<{ type: string; text: string }[]>([]);
  const [rows, setRows] = React.useState<NetRow[]>([]);
  const [storage, setStorage] = React.useState<{ local: Record<string, string>; session: Record<string, string> } | null>(null);
  const [body, setBody] = React.useState<{ id: number; url: string; body: string | null } | null>(null);
  const [scheme, setScheme] = React.useState<"light" | "dark">("light");
  const [interactive, setInteractive] = React.useState(true);

  const ws = React.useRef<WebSocket | null>(null);
  const img = React.useRef<HTMLImageElement>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const size = SIZES[device];

  /* ---- socket ---- */
  React.useEffect(() => {
    if (!sessionId) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    const endpoint = import.meta.env.DEV ? `${proto}://${location.hostname}:7777/preview` : `${proto}://${location.host}/preview`;
    const socket = new WebSocket(endpoint);
    ws.current = socket;

    socket.onopen = () => socket.send(JSON.stringify({ type: "attach", sessionId, viewport: device }));
    socket.onclose = () => setConnected(false);
    socket.onmessage = (e) => {
      const m = JSON.parse(e.data);
      switch (m.type) {
        case "frame":
          // Straight to the DOM: no React render per frame.
          if (img.current) img.current.src = `data:image/jpeg;base64,${m.data}`;
          setConnected(true);
          if (m.url) setUrl((u) => (u === m.url ? u : m.url));
          break;
        case "state":
          setConnected(true);
          setUrl(m.url === "about:blank" ? "" : m.url);
          setErrors(m.errors ?? 0);
          setFailed(m.failed ?? 0);
          if (m.scheme) setScheme(m.scheme);
          if (m.viewport && m.viewport !== device) setDevice(m.viewport);
          break;
        case "console":
          setLines(m.lines ?? []);
          break;
        case "network":
          setRows(m.rows ?? []);
          break;
        case "storage":
          setStorage({ local: m.local ?? {}, session: m.session ?? {} });
          break;
        case "body":
          setBody({ id: m.id, url: m.url, body: m.body });
          break;
        case "unavailable":
          setUnavailable(m.message);
          break;
        case "closed":
          setConnected(false);
          break;
      }
    };

    return () => {
      try { socket.send(JSON.stringify({ type: "detach" })); } catch { /* already closing */ }
      socket.close();
    };
    // Re-attaching on device change is handled by the send() below, not a reconnect.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  const send = (msg: unknown) => {
    if (ws.current?.readyState === WebSocket.OPEN) ws.current.send(JSON.stringify(msg));
  };

  // The drawer is a live view, not a snapshot: refresh it whenever the page
  // does something that could change what it shows.
  React.useEffect(() => {
    if (drawer === "console") send({ type: "console" });
    if (drawer === "network") send({ type: "network" });
    if (drawer === "storage") send({ type: "storage" });
  }, [drawer, errors, failed, url]);

  const toggle = (which: Exclude<Drawer, null>) => {
    setBody(null);
    setDrawer((d) => (d === which ? null : which));
  };

  /* ---- input mapping: displayed pixels -> page pixels ---- */
  const toPage = (e: React.PointerEvent | React.MouseEvent | React.WheelEvent) => {
    const el = img.current;
    if (!el) return { x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(((e.clientX - r.left) / r.width) * size.width),
      y: Math.round(((e.clientY - r.top) / r.height) * size.height),
    };
  };

  const onClick = (e: React.MouseEvent) => {
    if (!interactive) return;
    const { x, y } = toPage(e);
    send({ type: "input", event: { kind: "click", x, y } });
    stage.current?.focus();
  };

  const onWheel = (e: React.WheelEvent) => {
    if (!interactive) return;
    const { x, y } = toPage(e);
    send({ type: "input", event: { kind: "wheel", x, y, dy: e.deltaY, dx: e.deltaX } });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!interactive) return;
    // Printable characters type; everything else is a named key press.
    if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      send({ type: "input", event: { kind: "text", text: e.key } });
    } else if (["Enter", "Backspace", "Tab", "Escape", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Delete", "Home", "End"].includes(e.key)) {
      e.preventDefault();
      send({ type: "input", event: { kind: "key", key: e.key } });
    }
  };

  const go = () => {
    const target = draft.trim() || url;
    if (!target) return;
    send({ type: "navigate", url: target });
  };

  if (unavailable)
    return (
      <div className="panel__empty">
        <p className="panel__emptytitle">Browser not installed</p>
        <p className="panel__emptybody">{unavailable}</p>
      </div>
    );

  return (
    <div className="preview">
      <div className="preview__bar">
        <button className="btn btn--ghost btn--sm" onClick={() => send({ type: "back" })} title="Back">←</button>
        <button className="btn btn--ghost btn--sm" onClick={() => send({ type: "reload" })} title="Reload"><Refresh size={12} /></button>
        <form
          className="preview__url"
          onSubmit={(e) => { e.preventDefault(); go(); }}
        >
          <Globe size={12} />
          <input
            className="input input--bare num"
            value={draft || url}
            placeholder="localhost:5173"
            onChange={(e) => setDraft(e.target.value)}
            onFocus={(e) => { setDraft(url); e.currentTarget.select(); }}
            onBlur={() => setDraft("")}
            spellCheck={false}
          />
        </form>
      </div>

      <div className="preview__bar preview__bar--sub">
        <div className="modes preview__devices">
          {(["desktop", "tablet", "mobile"] as Device[]).map((d) => (
            <button
              key={d}
              className={`modes__item ${device === d ? "is-active" : ""}`}
              onClick={() => { setDevice(d); send({ type: "viewport", viewport: d }); }}
              title={`${SIZES[d].width}×${SIZES[d].height}`}
            >
              {SIZES[d].label}
            </button>
          ))}
        </div>
        <span className="preview__spacer" />
        {/* One group, so a narrow panel wraps the whole toolbar rather than
            splitting it and clipping the last control. */}
        <div className="preview__tools">
        <button
          className={`btn btn--sm ${interactive ? "btn--primary" : ""}`}
          onClick={() => setInteractive((v) => !v)}
          title={interactive ? "Clicks go to the page" : "Clicks are ignored — watch only"}
        >
          <Eye size={12} /> {interactive ? "Live" : "Watch"}
        </button>
        <button
          className="btn btn--sm"
          onClick={() => { const next = scheme === "dark" ? "light" : "dark"; setScheme(next); send({ type: "scheme", scheme: next }); }}
          title="Emulate the OS colour-scheme preference"
        >
          {scheme === "dark" ? "Dark" : "Light"}
        </button>
        <button
          className={`btn btn--sm ${errors ? "btn--danger" : ""} ${drawer === "console" ? "btn--primary" : ""}`}
          onClick={() => toggle("console")}
          title="Console — everything the page logged, including unhandled rejections"
        >
          <Terminal size={12} /> {errors || 0}
        </button>
        <button
          className={`btn btn--sm ${failed ? "btn--danger" : ""} ${drawer === "network" ? "btn--primary" : ""}`}
          onClick={() => toggle("network")}
          title="Network — every request, with response bodies"
        >
          <Plug size={12} /> {failed || 0}
        </button>
        <button
          className={`btn btn--sm ${drawer === "storage" ? "btn--primary" : ""}`}
          onClick={() => toggle("storage")}
          title="Storage — localStorage and sessionStorage"
        >
          <Sliders size={12} />
        </button>
        </div>
      </div>

      <div
        className={`preview__stage preview__stage--${device}`}
        ref={stage}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onClick={onClick}
        onWheel={onWheel}
      >
        <img
          ref={img}
          className="preview__frame"
          style={{ aspectRatio: `${size.width} / ${size.height}` }}
          alt={connected ? `Live preview of ${url || "the page"}` : "Preview not connected"}
        />
        {!connected && (
          <div className="preview__idle">
            <p className="panel__emptytitle">Nothing open</p>
            <p className="panel__emptybody">
              Type a URL above, or ask the agent to open the page it just built — you will watch it work here.
            </p>
          </div>
        )}
      </div>

      {drawer && (
        <div className="preview__console">
          <div className="preview__consolehead">
            <span className="label">{drawer}</span>
            <span className="preview__spacer" />
            <button className="btn btn--ghost btn--sm" onClick={() => send({ type: "clear" })} title="Discard what has been captured so far">
              clear
            </button>
            <button className="btn btn--ghost btn--sm" onClick={() => { setDrawer(null); setBody(null); }} aria-label="Close panel">
              <X size={12} />
            </button>
          </div>

          {drawer === "console" && (
            <pre>
              {lines.length
                ? lines.map((l, i) => <div key={i} className={l.type === "error" ? "is-bad" : ""}>[{l.type}] {l.text}</div>)
                : "Clean."}
            </pre>
          )}

          {drawer === "network" && (body ? (
            <>
              <div className="preview__bodyhead">
                <button className="btn btn--ghost btn--sm" onClick={() => setBody(null)}>← back</button>
                <span className="num preview__bodyurl">{short(body.url)}</span>
              </div>
              <pre>{body.body ?? "No body was captured — Helix keeps text, JSON, JavaScript and XML only."}</pre>
            </>
          ) : (
            <pre>
              {rows.length
                ? rows.map((r) => (
                    <div
                      key={r.id}
                      className={`preview__net ${r.status >= 400 || r.error ? "is-bad" : ""} ${r.hasBody ? "is-clickable" : ""}`}
                      onClick={() => r.hasBody && send({ type: "body", id: r.id })}
                      title={r.hasBody ? `${r.url} — click to read the response` : r.url}
                    >
                      {String(r.error ? "ERR" : r.status).padStart(3)} {r.method.padEnd(5)} {short(r.url)}
                      {r.error ? `  ${r.error}` : `  ${r.ms}ms`}
                    </div>
                  ))
                : "No requests yet."}
            </pre>
          ))}

          {drawer === "storage" && (
            <pre>
              {storage && (Object.keys(storage.local).length || Object.keys(storage.session).length) ? (
                <>
                  {Object.entries(storage.local).map(([k, v]) => <div key={`l${k}`}>local · {k} = {v}</div>)}
                  {Object.entries(storage.session).map(([k, v]) => <div key={`s${k}`}>session · {k} = {v}</div>)}
                </>
              ) : "Nothing stored."}
            </pre>
          )}
        </div>
      )}
    </div>
  );
}
