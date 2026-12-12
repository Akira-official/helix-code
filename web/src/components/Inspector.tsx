import React from "react";
import type { ContentBlock, Message, TodoItem } from "../lib/protocol";
import { useStore } from "../state/store";
import { Check, ChevronDown, Search } from "../icons";
import { Preview } from "./Preview";
import { FilesPanel } from "./FilesPanel";
import { actions } from "../state/store";

/** Stable reference: a fresh [] from a selector would loop useSyncExternalStore forever. */
const NO_MESSAGES: Message[] = [];

type Tab = "plan" | "files" | "browser" | "changes" | "review" | "activity";

const TABS: { id: Tab; label: string }[] = [
  { id: "plan", label: "Plan" },
  { id: "files", label: "Files" },
  { id: "browser", label: "Browser" },
  { id: "changes", label: "Changes" },
  { id: "review", label: "Review" },
  { id: "activity", label: "Activity" },
];

interface Diff { path: string; patch: string; at: number; adds: number; dels: number }
interface Activity { name: string; subject: string; ok: boolean; ms?: number; at: number }

/** Everything the agent has produced this session, pulled straight off the transcript. */
function useArtifacts() {
  const messages = useStore((s) => s.session?.messages ?? NO_MESSAGES);
  return React.useMemo(() => {
    const diffs: Diff[] = [];
    const reviews: any[] = [];
    const activity: Activity[] = [];
    const skills = new Set<string>();

    for (const m of messages)
      for (const b of m.blocks as ContentBlock[]) {
        if (b.type !== "tool_result") continue;
        const d: any = b.detail;
        if (d?.kind === "diff") {
          const lines = String(d.patch).split("\n");
          diffs.push({
            path: d.path,
            patch: d.patch,
            at: m.createdAt,
            adds: lines.filter((l) => l.startsWith("+") && !l.startsWith("+++")).length,
            dels: lines.filter((l) => l.startsWith("-") && !l.startsWith("---")).length,
          });
        }
        if (d?.kind === "review" || d?.kind === "browser") reviews.push({ ...d, at: m.createdAt });
        if (d?.kind === "skill") skills.add(d.name);
        activity.push({
          name: b.name,
          subject: d?.path ?? d?.command ?? d?.url ?? d?.name ?? d?.key ?? "",
          ok: !b.isError,
          ms: b.durationMs,
          at: m.createdAt,
        });
      }

    // Latest patch per file wins — the panel shows the current state, not history.
    const byFile = new Map<string, Diff>();
    for (const d of diffs) {
      const prev = byFile.get(d.path);
      byFile.set(d.path, prev ? { ...d, adds: d.adds, dels: d.dels } : d);
    }
    return {
      diffs: [...byFile.values()].sort((a, b) => b.at - a.at),
      reviews: reviews.reverse(),
      activity: activity.reverse(),
      skills: [...skills],
    };
  }, [messages]);
}

/* ------------------------------------------------------------------ */
/* Plan                                                                */
/* ------------------------------------------------------------------ */

function PlanPanel() {
  const todos = useStore((s) => s.todos);
  const { skills } = useArtifacts();

  if (!todos.length)
    return (
      <Empty
        title="No plan yet"
        body="Anything multi-step gets a plan here: the steps, what counts as done for each, and where the agent is right now."
      />
    );

  const done = todos.filter((t) => t.status === "done").length;
  const blocked = todos.filter((t) => t.status === "blocked").length;

  return (
    <div className="panel">
      <div className="panel__head">
        <span className="label">progress</span>
        <span className="num">{done}/{todos.length}{blocked ? ` · ${blocked} blocked` : ""}</span>
      </div>
      <div className="progress">
        <span className="progress__fill" style={{ width: `${(done / todos.length) * 100}%` }} />
      </div>

      <ol className="steps">
        {todos.map((t: TodoItem, i) => (
          <li key={t.id} className={`step step--${t.status}`}>
            <span className="step__mark">{t.status === "done" ? <Check size={11} /> : i + 1}</span>
            <div className="step__body">
              <span className="step__text">{t.text}</span>
              {t.acceptance && (
                <span className="step__acceptance">
                  <span className="label">done when</span> {t.acceptance}
                </span>
              )}
              {t.note && <span className="step__note">{t.note}</span>}
            </div>
          </li>
        ))}
      </ol>

      {skills.length > 0 && (
        <div className="panel__foot">
          <span className="label">playbooks loaded</span>
          <div className="chips">{skills.map((s) => <span key={s} className="chip">{s}</span>)}</div>
        </div>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Changes                                                             */
/* ------------------------------------------------------------------ */

function DiffBody({ patch }: { patch: string }) {
  const lines = React.useMemo(
    () => patch.split("\n").filter((l) => !/^(---|\+\+\+|Index:|=+$)/.test(l)).slice(0, 400),
    [patch],
  );
  return (
    <pre className="diff__body">
      {lines.map((l, i) => (
        <div
          key={i}
          className={`diff__line diff__line--${l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : "ctx"}`}
        >
          {l || " "}
        </div>
      ))}
    </pre>
  );
}

function Checkpoints() {
  const checkpoints = useStore((s) => s.checkpoints);
  if (!checkpoints.length) return null;
  return (
    <div className="checkpoints">
      <span className="label">checkpoints — restore puts every file back as it was</span>
      {checkpoints.slice(0, 8).map((c) => (
        <div key={c.id} className={`checkpoint ${c.restoredAt ? "is-restored" : ""}`}>
          <div className="checkpoint__id">
            <span className="checkpoint__label" title={c.label}>{c.label}</span>
            <span className="checkpoint__meta num">
              {c.files.length} file{c.files.length === 1 ? "" : "s"} · {new Date(c.createdAt).toLocaleTimeString()}
              {c.restoredAt ? " · restored" : ""}
            </span>
          </div>
          <button className="btn btn--sm" onClick={() => actions.restoreCheckpoint(c.id)}>Restore</button>
        </div>
      ))}
    </div>
  );
}

function ChangesPanel() {
  const { diffs } = useArtifacts();
  const [open, setOpen] = React.useState<Record<string, boolean>>({});
  const [filter, setFilter] = React.useState("");

  if (!diffs.length)
    return (
      <div className="panel">
        <Empty title="No file changes" body="Every write, edit and patch lands here as a diff, newest first." />
        <Checkpoints />
      </div>
    );

  const shown = diffs.filter((d) => d.path.toLowerCase().includes(filter.toLowerCase()));
  const adds = diffs.reduce((n, d) => n + d.adds, 0);
  const dels = diffs.reduce((n, d) => n + d.dels, 0);
  const allOpen = shown.every((d) => open[d.path] ?? shown.length < 4);

  return (
    <div className="panel">
      <div className="panel__head">
        <span className="label">{diffs.length} file{diffs.length === 1 ? "" : "s"}</span>
        <span className="num">
          <i className="diff__plus">+{adds}</i>
          <i className="diff__minus">−{dels}</i>
        </span>
      </div>

      <div className="panel__controls">
        <label className="fieldrow">
          <Search size={12} />
          <input className="input input--bare" placeholder="Filter files…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
        <button
          className="btn btn--sm"
          onClick={() => setOpen(Object.fromEntries(shown.map((d) => [d.path, !allOpen])))}
        >
          {allOpen ? "Collapse all" : "Expand all"}
        </button>
      </div>

      {shown.map((d) => {
        const isOpen = open[d.path] ?? shown.length < 4;
        return (
          <div key={d.path} className="filediff">
            <button className="filediff__head" onClick={() => setOpen((o) => ({ ...o, [d.path]: !isOpen }))} aria-expanded={isOpen}>
              <ChevronDown size={12} className={`tool__chev ${isOpen ? "is-open" : ""}`} />
              <span className="filediff__path num" title={d.path}>{d.path}</span>
              <span className="filediff__stat num">
                <i className="diff__plus">+{d.adds}</i>
                <i className="diff__minus">−{d.dels}</i>
              </span>
            </button>
            {isOpen && <DiffBody patch={d.patch} />}
          </div>
        );
      })}
      {!shown.length && <p className="panel__emptybody">Nothing matches “{filter}”.</p>}
      <Checkpoints />
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Review                                                              */
/* ------------------------------------------------------------------ */

function ReviewPanel() {
  const { reviews } = useArtifacts();
  if (!reviews.length)
    return (
      <Empty
        title="Nothing reviewed yet"
        body="When the agent opens a page in the browser, the screenshot and the audit — contrast, overflow, targets, console errors — land here."
      />
    );

  return (
    <div className="panel">
      {reviews.map((r, i) => {
        const issues: any[] = r.issues ?? [];
        const errors = issues.filter((x) => x.severity === "error");
        const warnings = issues.filter((x) => x.severity === "warning");
        return (
          <div key={i} className="reviewcard">
            {r.screenshot && (
              <a href={`/api/screenshot?path=${encodeURIComponent(r.screenshot)}`} target="_blank" rel="noreferrer" title="Open full screenshot">
                <img className="reviewcard__img" src={`/api/screenshot?path=${encodeURIComponent(r.screenshot)}`} alt={`Screenshot of ${r.url}`} loading="lazy" />
              </a>
            )}
            <div className="reviewcard__meta">
              <span className="num reviewcard__url" title={r.url}>{r.url}</span>
              {r.viewport && <span className="chip">{r.viewport}</span>}
              {r.title && !r.viewport && <span className="chip">{String(r.title).slice(0, 24)}</span>}
            </div>
            {issues.length > 0 && (
              <div className="reviewcard__counts">
                <span className={`chip ${errors.length ? "chip--bad" : "chip--good"}`}>{errors.length} errors</span>
                <span className="chip">{warnings.length} warnings</span>
              </div>
            )}
            <ul className="review__list">
              {[...errors, ...warnings].slice(0, 8).map((it: any, n: number) => (
                <li key={n} className={`review__item review__item--${it.severity}`}>
                  <span className="label">{it.kind}</span> {it.message}
                </li>
              ))}
            </ul>
          </div>
        );
      })}
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Activity                                                            */
/* ------------------------------------------------------------------ */

function ActivityPanel() {
  const { activity } = useArtifacts();
  const totals = useStore((s) => s.totals);
  const [onlyFailures, setOnlyFailures] = React.useState(false);

  const rows = onlyFailures ? activity.filter((a) => !a.ok) : activity;
  const slowest = Math.max(1, ...activity.map((a) => a.ms ?? 0));
  const failures = activity.filter((a) => !a.ok).length;

  return (
    <div className="panel">
      <div className="stats">
        <Stat label="in" value={fmtTokens(totals.inputTokens)} />
        <Stat label="out" value={fmtTokens(totals.outputTokens)} />
        <Stat label="cached" value={fmtTokens(totals.cacheReadTokens ?? 0)} />
        <Stat label="cost" value={totals.costUsd ? `$${totals.costUsd.toFixed(3)}` : "free"} accent />
      </div>

      <div className="panel__controls">
        <span className="label">{activity.length} calls{failures ? ` · ${failures} failed` : ""}</span>
        <button className={`btn btn--sm ${onlyFailures ? "btn--primary" : ""}`} onClick={() => setOnlyFailures((f) => !f)}>
          {onlyFailures ? "Showing failures" : "Only failures"}
        </button>
      </div>

      <ul className="activity">
        {rows.slice(0, 120).map((a, i) => (
          <li key={i} className={`activity__row ${a.ok ? "" : "is-bad"}`}>
            <span className="activity__name num">{a.name}</span>
            <span className="activity__subject" title={a.subject}>{a.subject}</span>
            {a.ms != null && (
              <span className="activity__timing">
                <span className="activity__bar" style={{ width: `${Math.max(2, ((a.ms ?? 0) / slowest) * 100)}%` }} />
                <span className="activity__ms num">{a.ms < 1000 ? `${a.ms}ms` : `${(a.ms / 1000).toFixed(1)}s`}</span>
              </span>
            )}
          </li>
        ))}
        {!rows.length && <Empty title={onlyFailures ? "No failures" : "Quiet"} body="Tool calls show up here as they run." />}
      </ul>
    </div>
  );
}

function Stat({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div className={`stat ${accent ? "stat--accent" : ""}`}>
      <span className="label">{label}</span>
      <span className="stat__value num">{value}</span>
    </div>
  );
}

const fmtTokens = (n: number) => (n >= 1_000_000 ? `${(n / 1e6).toFixed(2)}M` : n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n));

function Empty({ title, body }: { title: string; body: string }) {
  return (
    <div className="panel__empty">
      <p className="panel__emptytitle">{title}</p>
      <p className="panel__emptybody">{body}</p>
    </div>
  );
}

export function Inspector() {
  const [tab, setTab] = React.useState<Tab>("plan");
  const { diffs, reviews, activity } = useArtifacts();
  const todos = useStore((s) => s.todos);

  const badge: Record<Tab, number> = { plan: todos.length, files: 0, browser: 0, changes: diffs.length, review: reviews.length, activity: activity.filter((a) => !a.ok).length };

  return (
    <aside className="inspector">
      <div className="inspector__tabs" role="tablist">
        {TABS.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            className={`inspector__tab ${tab === t.id ? "is-active" : ""}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
            {badge[t.id] > 0 && <span className={`inspector__badge num ${t.id === "activity" ? "is-bad" : ""}`}>{badge[t.id]}</span>}
          </button>
        ))}
      </div>
      <div className={`inspector__body ${tab === "browser" || tab === "files" ? "inspector__body--flush" : ""}`}>
        {tab === "plan" && <PlanPanel />}
        {tab === "files" && <FilesPanel />}
        {/* Kept mounted so the screencast socket survives tab switches. */}
        <div style={{ display: tab === "browser" ? "flex" : "none", flexDirection: "column", minHeight: 0, flex: 1 }}>
          <Preview />
        </div>
        {tab === "changes" && <ChangesPanel />}
        {tab === "review" && <ReviewPanel />}
        {tab === "activity" && <ActivityPanel />}
      </div>
    </aside>
  );
}
