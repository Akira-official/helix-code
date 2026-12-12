import type { ModelSpec } from "../types.js";
import { allModels } from "../providers/index.js";
import { coolingFor, headroom } from "../util/rateLimit.js";

/**
 * Model routing.
 *
 * Different jobs want different models: a wide file search wants the cheapest
 * thing that can call a tool, an architecture decision wants the strongest
 * reasoner, and a screenshot review wants eyes. Picking by hand for every
 * sub-task is exactly the kind of bookkeeping a harness should absorb.
 *
 * Routing is local and instant — no probe request, no extra latency. It scores
 * the models already configured against what the task actually needs, and
 * refuses to hand work to a model whose free-tier budget is spent.
 */

export const AUTO_MODEL = "auto";

export type TaskKind =
  | "chat"        // the main conversation
  | "search"      // find things; volume over depth
  | "implement"   // write code
  | "architect"   // design decisions, hard debugging
  | "review"      // critique existing work
  | "summarise"   // compress a transcript
  | "vision";     // look at an image

export interface RouteOptions {
  /** Roughly how much context the job needs. */
  tokens?: number;
  /** Never return this model (used to force a second opinion). */
  exclude?: string;
  /** Prefer a different provider than this one. */
  differentFrom?: string;
  requireVision?: boolean;
  requireTools?: boolean;
}

interface Scored { spec: ModelSpec; score: number; why: string[] }

const has = (m: ModelSpec, tag: string) => (m.tags ?? []).includes(tag);

/** Rough cost per million tokens, for tie-breaking. Free tiers score 0. */
const price = (m: ModelSpec) => (m.pricing ? m.pricing.input + m.pricing.output : has(m, "free") ? 0 : 1);

export function candidates(): ModelSpec[] {
  // "auto" is a routing setting that appears in the model list for the picker;
  // routing to it would ask the router to resolve itself.
  return allModels().filter((m) => m.available !== false && !m.live && m.id !== AUTO_MODEL);
}

export function route(kind: TaskKind, opts: RouteOptions = {}): { spec: ModelSpec; reason: string } | null {
  const pool = candidates().filter((m) => {
    if (opts.exclude && m.id === opts.exclude) return false;
    if (opts.requireTools !== false && !m.supportsTools) return false;
    if (opts.requireVision && !m.supportsVision) return false;
    if (opts.tokens && m.contextWindow < opts.tokens) return false;
    return true;
  });
  if (!pool.length) return null;

  const scored: Scored[] = pool.map((spec) => {
    const why: string[] = [];
    let score = 0;
    const room = headroom(spec);

    // A model with no budget left is not a candidate, however good it is —
    // whether we counted the spend ourselves or the provider told us.
    if (coolingFor(spec.id) > 0) { score -= 1000; why.push("provider refused it recently"); }
    if (room.rpdLeft === 0) { score -= 1000; why.push("daily quota spent"); }
    else if (room.rpdLeft != null && room.rpdLeft < 10) { score -= 12; why.push("nearly out of daily quota"); }

    switch (kind) {
      case "search":
      case "summarise":
        // Cheap and fast, and do not burn a scarce model on grunt work.
        if (has(spec, "fast") || has(spec, "cheap")) { score += 22; why.push("fast"); }
        if (has(spec, "free")) { score += 14; why.push("free"); }
        if (has(spec, "frontier") || has(spec, "architect")) { score -= 18; why.push("overqualified"); }
        score += Math.max(0, 10 - price(spec));
        break;

      case "architect":
      case "review":
        if (has(spec, "frontier") || has(spec, "architect")) { score += 30; why.push("strongest available"); }
        if (spec.supportsThinking) { score += 14; why.push("reasons before answering"); }
        score += Math.min(12, spec.contextWindow / 100_000);
        break;

      case "implement":
        if (has(spec, "coder")) { score += 20; why.push("tuned for code"); }
        if (has(spec, "frontier")) { score += 14; why.push("frontier"); }
        if (spec.supportsThinking) { score += 8; why.push("reasons before answering"); }
        if (has(spec, "sparing")) { score -= 6; why.push("limited daily budget"); }
        break;

      case "vision":
        if (spec.supportsVision) { score += 26; why.push("can see"); }
        if (has(spec, "free")) { score += 8; why.push("free"); }
        break;

      case "chat":
      default:
        if (has(spec, "default") || has(spec, "balanced")) { score += 16; why.push("balanced"); }
        if (spec.supportsThinking) { score += 8; why.push("reasons before answering"); }
        if (has(spec, "workhorse")) { score += 10; why.push("workhorse"); }
        break;
    }

    // Long jobs need a window that will not force compaction halfway through.
    if (opts.tokens) {
      const ratio = spec.contextWindow / opts.tokens;
      if (ratio > 4) { score += 6; why.push("plenty of context"); }
      else if (ratio < 1.5) { score -= 10; why.push("tight on context"); }
    }

    if (opts.differentFrom && spec.provider !== opts.differentFrom) { score += 12; why.push("different family"); }

    // Per-minute pressure: prefer a model that can answer right now.
    if (room.tpmUsedFraction > 0.7) { score -= 8; why.push("rate limited right now"); }

    return { spec, score, why };
  });

  scored.sort((a, b) => b.score - a.score || price(a.spec) - price(b.spec));
  const best = scored[0];
  if (!best || best.score <= -900) return null;
  return { spec: best.spec, reason: best.why.slice(0, 3).join(", ") || "only option" };
}

/** Read a label like "find every call site of X" and guess the job. */
export function inferKind(text: string): TaskKind {
  const t = text.toLowerCase();
  if (/\b(find|search|locate|list|where|which files|grep|scan|map)\b/.test(t)) return "search";
  if (/\b(review|critique|audit|assess|check for bugs|security)\b/.test(t)) return "review";
  if (/\b(design|architect|approach|trade-?off|decide|strategy|why is|root cause)\b/.test(t)) return "architect";
  if (/\b(screenshot|image|looks?|visual|design review|render)\b/.test(t)) return "vision";
  if (/\b(summar|compress|condense)\b/.test(t)) return "summarise";
  if (/\b(write|implement|add|build|fix|refactor|create|update|migrate)\b/.test(t)) return "implement";
  return "chat";
}


