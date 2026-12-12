import React from "react";
import type { ContentBlock } from "../lib/protocol";
import { useStore } from "../state/store";
import { Code } from "../lib/markdown";
import { Alert, Book, Brain, Check, ChevronDown, Diff as DiffIcon, Eye, File, Folder, Git, Globe, Helix, Image, List, Map, Plug, Search, Terminal, Trash } from "../icons";

type ToolUse = Extract<ContentBlock, { type: "tool_use" }>;
type ToolResult = Extract<ContentBlock, { type: "tool_result" }>;

const ICON: Record<string, (p: any) => JSX.Element> = {
  read_file: File, write_file: File, edit_file: DiffIcon, multi_edit: DiffIcon, apply_patch: DiffIcon,
  read_many: File, move_file: File, copy_file: File, delete_file: Trash, make_dir: Folder,
  list_dir: Folder, glob: Folder, grep: Search, find_symbol: Search, find_references: Search,
  codebase_map: Map, shell: Terminal, shell_background: Terminal, process_logs: Terminal,
  process_stop: Terminal, check_project: Check, think: Brain, todo_write: List, spawn_agent: Helix,
  review_site: Eye, browser_open: Eye, browser_act: Eye, browser_eval: Eye, browser_console: Terminal,
  browser_close: Eye, web_fetch: Globe, web_search: Globe, read_media: Image, consult_model: Helix,
  memory_write: Book, memory_read: Book, memory_forget: Book,
  git_status: Git, git_diff: Git, git_log: Git, git_commit: Git, git_branch: Git, git_restore: Git,
};

const TITLE: Record<string, string> = {
  read_file: "Read", write_file: "Write", edit_file: "Edit", multi_edit: "Edit", apply_patch: "Patch",
  read_many: "Read files", move_file: "Move", copy_file: "Copy", delete_file: "Delete", make_dir: "Mkdir",
  list_dir: "List", glob: "Find", grep: "Search", find_symbol: "Definition", find_references: "References",
  codebase_map: "Map", shell: "Run", shell_background: "Start", process_logs: "Logs", process_stop: "Stop",
  check_project: "Check", think: "Think", todo_write: "Plan", spawn_agent: "Delegate",
  review_site: "Review", browser_open: "Open", browser_act: "Browser", browser_eval: "Inspect",
  browser_console: "Console", browser_close: "Close", web_fetch: "Fetch", web_search: "Search web",
  read_media: "Look at", consult_model: "Consult", memory_write: "Remember", memory_read: "Recall",
  memory_forget: "Forget", git_status: "Git status", git_diff: "Git diff", git_log: "Git log",
  git_commit: "Commit", git_branch: "Branch", git_restore: "Restore",
};

const titleFor = (name: string) => TITLE[name] ?? (name.startsWith("mcp__") ? name.split("__").slice(1).join(" · ") : name);

/* ------------------------------------------------------------------ */

function DiffView({ patch }: { patch: string }) {
  const lines = patch.split("\n").filter((l) => !/^(---|\+\+\+|Index:|=+$)/.test(l));
  const shown = lines.slice(0, 400);
  let added = 0;
  let removed = 0;
  for (const l of lines) {
    if (l.startsWith("+")) added++;
    else if (l.startsWith("-")) removed++;
  }
  return (
    <div className="diff">
      <div className="diff__stat">
        <span className="num diff__plus">+{added}</span>
        <span className="num diff__minus">−{removed}</span>
      </div>
      <pre className="diff__body">
        {shown.map((l, i) => {
          const cls = l.startsWith("+") ? "add" : l.startsWith("-") ? "del" : l.startsWith("@@") ? "hunk" : "ctx";
          return <div key={i} className={`diff__line diff__line--${cls}`}>{l || " "}</div>;
        })}
        {lines.length > shown.length && <div className="diff__line diff__line--hunk">… {lines.length - shown.length} more lines</div>}
      </pre>
    </div>
  );
}

function ReviewView({ detail }: { detail: any }) {
  const issues: any[] = detail.issues ?? [];
  const bad = issues.filter((i) => i.severity === "error");
  const warn = issues.filter((i) => i.severity === "warning");
  return (
    <div className="review">
      {detail.screenshot && (
        <a className="review__shot" href={`/api/screenshot?path=${encodeURIComponent(detail.screenshot)}`} target="_blank" rel="noreferrer">
          <img src={`/api/screenshot?path=${encodeURIComponent(detail.screenshot)}`} alt={`Screenshot of ${detail.url}`} loading="lazy" />
        </a>
      )}
      <div className="review__meta">
        <span className="chip">{detail.viewport}</span>
        <span className={`chip ${bad.length ? "chip--bad" : "chip--good"}`}>{bad.length} errors</span>
        <span className="chip">{warn.length} warnings</span>
        {detail.consoleErrors?.length ? <span className="chip chip--bad">{detail.consoleErrors.length} console</span> : null}
      </div>
      <ul className="review__list">
        {[...bad, ...warn].slice(0, 12).map((i, n) => (
          <li key={n} className={`review__item review__item--${i.severity}`}>
            <span className="label">{i.kind}</span>
            <span>{i.message}</span>
            {i.selector && <code className="ic">{i.selector}</code>}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TodoView({ todos }: { todos: { text: string; status: string }[] }) {
  return (
    <ul className="todos todos--inline">
      {todos.map((t, i) => (
        <li key={i} className={`todo todo--${t.status}`}>
          <span className="todo__dot" />
          <span className="todo__text">{t.text}</span>
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------ */

export const ToolCard = React.memo(function ToolCard({ call, result }: { call: ToolUse; result?: ToolResult }) {
  const stream = useStore((s) => s.toolStreams[call.id]);
  const [open, setOpen] = React.useState(false);
  const Icon = ICON[call.name] ?? (call.name.startsWith("mcp__") ? Plug : Terminal);
  const input = (call.input ?? {}) as any;
  const detail = result?.detail as any;
  const running = !result;

  const subject =
    input.path ?? input.command ?? input.pattern ?? input.url ?? input.query ?? input.label ?? input.id ?? input.what ?? "";
  const isThink = call.name === "think";
  const hasBody = Boolean(detail?.patch || detail?.kind === "review" || detail?.kind === "todos" || result?.output || stream || isThink);

  return (
    <div className={`tool ${running ? "tool--running" : ""} ${result?.isError ? "tool--error" : ""}`}>
      <button className="tool__head" onClick={() => setOpen((o) => !o)} disabled={!hasBody} aria-expanded={open}>
        <span className="tool__icon"><Icon size={14} /></span>
        <span className="tool__title">{titleFor(call.name)}</span>
        <span className="tool__subject">{String(subject).slice(0, 120)}</span>
        <span className="tool__spacer" />
        {result?.durationMs != null && <span className="tool__time num">{fmtMs(result.durationMs)}</span>}
        {running && <span className="tool__pulse" />}
        {result?.isError && <Alert size={13} />}
        {hasBody && <ChevronDown size={13} className={`tool__chev ${open ? "is-open" : ""}`} />}
      </button>

      {/* Diffs and plans are the point of the turn — always visible. */}
      {detail?.kind === "diff" && <DiffView patch={detail.patch} />}
      {detail?.kind === "todos" && <TodoView todos={detail.todos} />}
      {detail?.kind === "review" && <ReviewView detail={detail} />}
      {detail?.kind === "memory" && detail.note && (
        <div className="memory">
          <span className="label">remembered</span>
          <p>{detail.note}</p>
        </div>
      )}
      {detail?.kind === "consult" && result?.output && (
        <div className="consult">
          <span className="label">{detail.model}</span>
          <p>{result.output.replace(/^.*says:\s*/, "").slice(0, 900)}</p>
        </div>
      )}

      {running && stream && (
        <pre className="tool__stream">{stream.slice(-3000)}</pre>
      )}

      {open && (
        <div className="tool__body">
          {isThink && detail?.thought ? (
            <div className="thought">{detail.thought}</div>
          ) : (
            <pre className="tool__out"><Code code={(result?.output ?? stream ?? "…").slice(0, 12000)} lang={call.name === "shell" ? "sh" : ""} /></pre>
          )}
        </div>
      )}
    </div>
  );
});

function fmtMs(ms: number) {
  if (ms < 1000) return `${ms}ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  return `${Math.floor(ms / 60_000)}m${Math.round((ms % 60_000) / 1000)}s`;
}
