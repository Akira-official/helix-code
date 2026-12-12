import React from "react";

/**
 * Drag handle between panels.
 *
 * Widths live in CSS custom properties on the app shell so only one element
 * re-renders while dragging, and they persist per side. Keyboard users get
 * arrow-key resizing, because a mouse-only affordance is a broken affordance.
 */

export interface PanelSize {
  width: number;
  collapsed: boolean;
}

const LIMITS = { rail: { min: 180, max: 460, base: 252 }, inspector: { min: 260, max: 960, base: 380 } };

export function usePanelSize(side: "rail" | "inspector") {
  const { base } = LIMITS[side];
  const [size, setSize] = React.useState<PanelSize>(() => {
    // On a narrow window the rail is an overlay drawer, so it must start shut
    // or it covers the conversation on every load.
    const narrow = typeof window !== "undefined" && window.innerWidth <= 820;
    const collapsed = narrow;
    try {
      const raw = localStorage.getItem(`helix.panel.${side}`);
      if (raw) return { width: base, collapsed, ...JSON.parse(raw), ...(narrow ? { collapsed: true } : {}) };
    } catch { /* first run */ }
    return { width: base, collapsed };
  });

  React.useEffect(() => {
    try { localStorage.setItem(`helix.panel.${side}`, JSON.stringify(size)); } catch { /* private mode */ }
    document.documentElement.style.setProperty(`--${side}`, size.collapsed ? "0px" : `${size.width}px`);
  }, [side, size]);

  return [size, setSize] as const;
}

export function Resizer({
  side,
  size,
  onChange,
}: {
  side: "rail" | "inspector";
  size: PanelSize;
  onChange: (s: PanelSize) => void;
}) {
  const { min, max } = LIMITS[side];
  const dragging = React.useRef(false);

  const clamp = (w: number) => Math.min(max, Math.max(min, w));

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    dragging.current = true;
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startW = size.collapsed ? min : size.width;

    const move = (ev: PointerEvent) => {
      if (!dragging.current) return;
      const delta = side === "rail" ? ev.clientX - startX : startX - ev.clientX;
      const next = startW + delta;
      // Dragging a panel below its minimum collapses it rather than fighting the user.
      onChange(next < min - 40 ? { width: startW, collapsed: true } : { width: clamp(next), collapsed: false });
    };
    const up = () => {
      dragging.current = false;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.shiftKey ? 40 : 12;
    const dir = side === "rail" ? 1 : -1;
    if (e.key === "ArrowLeft") { e.preventDefault(); onChange({ width: clamp(size.width - step * dir), collapsed: false }); }
    if (e.key === "ArrowRight") { e.preventDefault(); onChange({ width: clamp(size.width + step * dir), collapsed: false }); }
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); onChange({ ...size, collapsed: !size.collapsed }); }
  };

  return (
    <div
      className={`resizer resizer--${side} ${size.collapsed ? "is-collapsed" : ""}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${side} panel`}
      aria-valuenow={size.collapsed ? 0 : size.width}
      aria-valuemin={0}
      aria-valuemax={max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
      onDoubleClick={() => onChange({ ...size, collapsed: !size.collapsed })}
      title={size.collapsed ? "Double-click to show" : "Drag to resize · double-click to hide"}
    >
      <span className="resizer__grip" />
    </div>
  );
}
