import React from "react";

/**
 * The thinking orb — the one piece of motion in Helix that exists to say
 * "something is happening, and this is what kind of something".
 *
 * Drawn on a 2D canvas rather than with CSS: three soft lobes travelling
 * lissajous paths, multiplied together so overlap darkens on paper white and
 * the accent stays legible. Each agent state gets its own motion signature, so
 * you can tell reading from writing from running a command without reading a
 * word. (Approach inspired by orbs.jakubantalik.com, implemented natively so it
 * matches our palette and ships no dependency.)
 *
 * It costs nothing when nothing is happening: idle renders one static frame and
 * cancels the loop, and the loop stops whenever the tab is hidden.
 */

export type OrbState = "idle" | "thinking" | "streaming" | "tool" | "listening" | "error";

interface Lobe {
  /** orbit radii as a fraction of the orb */
  ax: number;
  ay: number;
  /** angular speeds */
  fx: number;
  fy: number;
  phase: number;
  size: number;
  color: [number, number, number];
  alpha: number;
}

const INK: [number, number, number] = [17, 17, 15];
const ORANGE: [number, number, number] = [255, 90, 0];
const DEEP: [number, number, number] = [196, 63, 0];
const RED: [number, number, number] = [179, 39, 30];

/** Motion signature per state: speed, spread, and which colours lead. */
function lobesFor(state: OrbState): { lobes: Lobe[]; speed: number; pulse: number } {
  switch (state) {
    case "thinking":
      return {
        speed: 0.55,
        pulse: 0.06,
        lobes: [
          { ax: 0.16, ay: 0.13, fx: 1.0, fy: 1.3, phase: 0, size: 0.46, color: INK, alpha: 0.5 },
          { ax: 0.14, ay: 0.17, fx: 1.4, fy: 0.9, phase: 2.1, size: 0.4, color: ORANGE, alpha: 0.62 },
          { ax: 0.11, ay: 0.11, fx: 0.7, fy: 1.7, phase: 4.2, size: 0.36, color: DEEP, alpha: 0.34 },
        ],
      };
    case "streaming":
      return {
        speed: 1.35,
        pulse: 0.04,
        lobes: [
          { ax: 0.2, ay: 0.09, fx: 1.7, fy: 2.3, phase: 0, size: 0.4, color: ORANGE, alpha: 0.66 },
          { ax: 0.17, ay: 0.14, fx: 2.1, fy: 1.4, phase: 1.7, size: 0.36, color: INK, alpha: 0.42 },
          { ax: 0.1, ay: 0.18, fx: 1.1, fy: 2.7, phase: 3.4, size: 0.32, color: DEEP, alpha: 0.4 },
        ],
      };
    case "tool":
      return {
        speed: 0.95,
        pulse: 0.12,
        lobes: [
          { ax: 0.22, ay: 0.22, fx: 1.0, fy: 1.0, phase: 0, size: 0.34, color: INK, alpha: 0.52 },
          { ax: 0.22, ay: 0.22, fx: 1.0, fy: 1.0, phase: Math.PI, size: 0.34, color: ORANGE, alpha: 0.6 },
          { ax: 0.05, ay: 0.05, fx: 2.4, fy: 2.0, phase: 1.2, size: 0.3, color: DEEP, alpha: 0.3 },
        ],
      };
    case "listening":
      return {
        speed: 0.8,
        pulse: 0.2,
        lobes: [
          { ax: 0.08, ay: 0.08, fx: 0.9, fy: 1.1, phase: 0, size: 0.5, color: ORANGE, alpha: 0.6 },
          { ax: 0.12, ay: 0.1, fx: 1.6, fy: 1.2, phase: 2.4, size: 0.4, color: DEEP, alpha: 0.4 },
          { ax: 0.06, ay: 0.14, fx: 1.2, fy: 1.9, phase: 4.8, size: 0.34, color: INK, alpha: 0.3 },
        ],
      };
    case "error":
      return {
        speed: 0.25,
        pulse: 0.03,
        lobes: [
          { ax: 0.1, ay: 0.1, fx: 1.0, fy: 1.0, phase: 0, size: 0.44, color: RED, alpha: 0.55 },
          { ax: 0.08, ay: 0.12, fx: 1.3, fy: 0.8, phase: 3.1, size: 0.36, color: INK, alpha: 0.32 },
        ],
      };
    default:
      return {
        speed: 0.12,
        pulse: 0.02,
        lobes: [
          { ax: 0.05, ay: 0.05, fx: 1.0, fy: 1.2, phase: 0, size: 0.42, color: INK, alpha: 0.22 },
          { ax: 0.04, ay: 0.06, fx: 1.3, fy: 0.9, phase: 2.6, size: 0.34, color: DEEP, alpha: 0.16 },
        ],
      };
  }
}

export function ThinkingOrb({
  state = "idle",
  size = 26,
  level = 0,
  className,
}: {
  state?: OrbState;
  size?: number;
  /** 0–1 microphone level, used by the listening state */
  level?: number;
  className?: string;
}) {
  const ref = React.useRef<HTMLCanvasElement>(null);
  const levelRef = React.useRef(level);
  levelRef.current = level;

  React.useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * dpr;
    canvas.height = size * dpr;

    const { lobes, speed, pulse } = lobesFor(state);
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
    let raf = 0;
    let start = 0;

    const draw = (elapsed: number) => {
      const t = elapsed / 1000;
      const c = size * dpr;
      const mid = c / 2;
      const breathe = 1 + Math.sin(t * speed * 2.4) * pulse + (state === "listening" ? levelRef.current * 0.5 : 0);

      ctx.clearRect(0, 0, c, c);
      ctx.globalCompositeOperation = "multiply";

      for (const lobe of lobes) {
        const x = mid + Math.sin(t * speed * lobe.fx + lobe.phase) * lobe.ax * c;
        const y = mid + Math.cos(t * speed * lobe.fy + lobe.phase) * lobe.ay * c;
        const r = lobe.size * mid * breathe;

        const g = ctx.createRadialGradient(x, y, 0, x, y, r);
        const [cr, cg, cb] = lobe.color;
        g.addColorStop(0, `rgba(${cr},${cg},${cb},${lobe.alpha})`);
        g.addColorStop(0.55, `rgba(${cr},${cg},${cb},${lobe.alpha * 0.45})`);
        g.addColorStop(1, `rgba(${cr},${cg},${cb},0)`);
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }

      ctx.globalCompositeOperation = "source-over";
    };

    if (still || state === "idle") {
      draw(0);
      return;
    }

    const loop = (now: number) => {
      if (!start) start = now;
      if (!document.hidden) draw(now - start);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [state, size]);

  return (
    <canvas
      ref={ref}
      className={`orb ${className ?? ""}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    />
  );
}
