import path from "node:path";
import type { ModelSpec } from "../types.js";
import { helixDir, readJson, writeJson } from "../store/paths.js";

/**
 * Free tiers are generous but real: 30 requests/minute here, 500 requests/day
 * there. A harness that only discovers this through a 429 mid-turn is a harness
 * that loses work, so Helix counts locally and waits (or refuses) up front.
 *
 * Per-minute windows live in memory; the daily counter and any provider-issued
 * cooldown are persisted, so a restart can neither double-spend the quota nor
 * forget that a model has already refused today.
 */

interface DayFile {
  day: string;
  requests: Record<string, number>;
  tokens: Record<string, number>;
  /** models the provider refused, and the wall-clock time they are usable again */
  cooldowns?: Record<string, { until: number; reason: string }>;
}

const usageFile = () => path.join(helixDir(), "usage.json");
const today = () => new Date().toISOString().slice(0, 10);

let day: DayFile = { day: today(), requests: {}, tokens: {} };
let loaded = false;

function load() {
  if (loaded) return;
  loaded = true;
  const disk = readJson<DayFile>(usageFile(), day);
  const carried = disk.cooldowns ?? {};
  day = disk.day === today() ? disk : { day: today(), requests: {}, tokens: {} };
  // A daily quota does not reset because the process did. Without this, every
  // restart re-discovers the same wall by spending another request on it.
  for (const [id, c] of Object.entries(carried)) if (c.until > Date.now()) cooldowns.set(id, c);
}

function persist() {
  if (day.day !== today()) day = { day: today(), requests: {}, tokens: {} };
  day.cooldowns = Object.fromEntries([...cooldowns].filter(([, c]) => c.until > Date.now()));
  writeJson(usageFile(), day);
}

/**
 * Models the provider has told us to stop calling, and until when.
 *
 * Our own counters only know the limits we hard-coded, and free tiers change
 * without notice — the first honest signal that a quota is gone is the 429
 * itself. Recording it means the router stops handing work to a model that
 * will only refuse it again, instead of rediscovering the same wall every turn.
 */
const cooldowns = new Map<string, { until: number; reason: string }>();

/** How long this model is unusable for, in ms. 0 when it is fine. */
export function coolingFor(modelId: string): number {
  load();
  const c = cooldowns.get(modelId);
  if (!c) return 0;
  if (c.until <= Date.now()) { cooldowns.delete(modelId); return 0; }
  return c.until - Date.now();
}

export const coolingReason = (modelId: string) => cooldowns.get(modelId)?.reason ?? "";

/**
 * The provider refused. `retryAfterMs` comes from its own response when it
 * offers one; a daily quota with no hint sleeps until midnight UTC, because
 * that is when free tiers actually reset.
 */
export function markExhausted(modelId: string, reason: string, retryAfterMs?: number) {
  // Before touching the map: the first load() would otherwise replay whatever
  // is on disk over the entry we are about to write.
  load();
  const now = Date.now();
  const midnightUtc = Date.UTC(
    new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1, 0, 0, 5,
  ) - now;

  // A provider that names a day means a daily quota, and no amount of waiting
  // inside this hour will help. Google names the metric rather than the period
  // — `..._free_tier_requests` is the daily bucket — and still suggests a
  // three-second retry, so the metric name is what has to be read.
  const daily = /\bper.?day\b|\bdaily\b|\brequests? ?\/ ?day\b|\brpd\b|free_tier_requests/i.test(reason);

  // Google hints "Please retry in 3.05s" even when the exhausted metric is the
  // daily one, so the hint is a floor, never the whole answer: a model that
  // refuses again after the wait gets four times as long, up to midnight.
  const hinted = Math.max(retryAfterMs ?? 0, 60_000);
  const previous = penalties.get(modelId) ?? 0;
  const ms = daily ? midnightUtc : Math.min(midnightUtc, previous ? previous * 4 : hinted);

  penalties.set(modelId, ms);
  cooldowns.set(modelId, { until: now + ms, reason });
  persist();
  return ms;
}

/** Escalating backoff per model, so a repeat refusal is not retried as often. */
const penalties = new Map<string, number>();

export const clearCooldown = (modelId: string) => {
  load();
  penalties.delete(modelId);
  const had = cooldowns.delete(modelId);
  persist();
  return had;
};

/** Everything currently cooling down, for the Settings panel. */
export const cooldownReport = () =>
  [...cooldowns.entries()]
    .filter(([id]) => coolingFor(id) > 0)
    .map(([id, c]) => ({ modelId: id, msLeft: c.until - Date.now(), reason: c.reason }));

/** rolling one-minute windows, per model */
const minuteRequests = new Map<string, number[]>();
const minuteTokens = new Map<string, { at: number; n: number }[]>();

const prune = <T extends { at: number } | number>(arr: T[], now: number): T[] =>
  arr.filter((x) => (typeof x === "number" ? x : x.at) > now - 60_000) as T[];

export class RateLimitError extends Error {
  constructor(message: string, public retryAfterMs?: number) {
    super(message);
  }
}

export interface Wait {
  waitedMs: number;
  note?: string;
}

/**
 * Blocks until this model may be called again, or throws when the day's budget
 * is gone. `onWait` lets the UI say why nothing is happening.
 */
export async function acquire(
  spec: ModelSpec,
  estimatedTokens: number,
  opts: { signal?: AbortSignal; onWait?: (ms: number, reason: string) => void } = {},
): Promise<void> {
  const cooling = coolingFor(spec.id);
  if (cooling > 0)
    throw new RateLimitError(`${spec.label} is out of quota (${coolingReason(spec.id)}). It is usable again in ${Math.ceil(cooling / 60_000)} min.`, cooling);

  const lim = spec.limits;
  if (!lim) return;
  load();

  if (lim.rpd) {
    const used = day.day === today() ? day.requests[spec.id] ?? 0 : 0;
    if (used >= lim.rpd)
      throw new RateLimitError(
        `${spec.label} has used its free daily quota (${lim.rpd} requests). It resets at midnight UTC — switch model to keep going.`,
      );
  }

  // A single request can legitimately be larger than the whole per-minute
  // allowance — a 400k-token conversation against a 250k/min free tier. Waiting
  // for room that can never exist would deadlock the turn, so we wait for a
  // clear window and then let it through; the provider's own 429 (with our
  // retry) is the correct backstop from there.
  const oversized = lim.tpm != null && estimatedTokens > lim.tpm;

  for (let attempt = 0; attempt < 40; attempt++) {
    const now = Date.now();
    const reqs = prune(minuteRequests.get(spec.id) ?? [], now) as number[];
    const toks = prune(minuteTokens.get(spec.id) ?? [], now) as { at: number; n: number }[];
    minuteRequests.set(spec.id, reqs);
    minuteTokens.set(spec.id, toks);

    const tokenSum = toks.reduce((a, b) => a + b.n, 0);
    const rpmFull = lim.rpm != null && reqs.length >= lim.rpm;
    const tpmFull = oversized
      ? tokenSum > 0 // only wait until the minute is clear, then go
      : lim.tpm != null && tokenSum + estimatedTokens > lim.tpm;

    if (!rpmFull && !tpmFull) {
      if (oversized)
        opts.onWait?.(
          0,
          `${spec.label}: this turn is ~${Math.round(estimatedTokens / 1000)}k tokens, above the ${Math.round((lim.tpm ?? 0) / 1000)}k/min free-tier allowance — sending anyway`,
        );
      reqs.push(now);
      toks.push({ at: now, n: estimatedTokens });
      if (lim.rpd) {
        day.requests[spec.id] = (day.requests[spec.id] ?? 0) + 1;
        day.tokens[spec.id] = (day.tokens[spec.id] ?? 0) + estimatedTokens;
        persist();
      }
      return;
    }

    const oldest = rpmFull ? reqs[0] : toks[0]?.at ?? now;
    const wait = Math.max(600, oldest + 60_000 - now + 120);
    opts.onWait?.(wait, rpmFull ? `${spec.label} rate limit (${lim.rpm}/min)` : `${spec.label} token limit (${lim.tpm}/min)`);
    await new Promise((r) => setTimeout(r, Math.min(wait, 20_000)));
    if (opts.signal?.aborted) throw new Error("cancelled");
  }

  throw new RateLimitError(`${spec.label} stayed rate-limited for too long. Switch to another model.`);
}

/** Correct the minute window once the real usage is known. */
export function settle(spec: ModelSpec, actualTokens: number, estimated: number) {
  if (!spec.limits?.tpm) return;
  const arr = minuteTokens.get(spec.id);
  if (!arr?.length) return;
  arr[arr.length - 1].n = actualTokens;
  if (spec.limits.rpd) {
    load();
    day.tokens[spec.id] = (day.tokens[spec.id] ?? 0) - estimated + actualTokens;
    persist();
  }
}

/**
 * How much budget a model has left right now — what the router needs to avoid
 * handing work to something that will immediately stall or refuse.
 */
export function headroom(spec: ModelSpec): { rpdLeft: number | null; tpmUsedFraction: number } {
  const lim = spec.limits;
  if (!lim) return { rpdLeft: null, tpmUsedFraction: 0 };
  load();

  const rpdLeft = lim.rpd != null ? Math.max(0, lim.rpd - (day.day === today() ? day.requests[spec.id] ?? 0 : 0)) : null;

  let tpmUsedFraction = 0;
  if (lim.tpm) {
    const now = Date.now();
    const toks = (minuteTokens.get(spec.id) ?? []).filter((x) => x.at > now - 60_000);
    tpmUsedFraction = Math.min(1, toks.reduce((a, b) => a + b.n, 0) / lim.tpm);
  }
  return { rpdLeft, tpmUsedFraction };
}

export function quotaReport() {
  load();
  return { day: day.day, requests: { ...day.requests }, tokens: { ...day.tokens } };
}

/** Requests left today for a metered model, or null when it is unmetered. */
export function quotaLeft(spec: ModelSpec): number | null {
  if (!spec.limits?.rpd) return null;
  load();
  const used = day.day === today() ? day.requests[spec.id] ?? 0 : 0;
  return Math.max(0, spec.limits.rpd - used);
}
