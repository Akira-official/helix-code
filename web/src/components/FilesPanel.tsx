import React from "react";
import { useStore } from "../state/store";
import { Code } from "../lib/markdown";
import { ChevronDown, File as FileIcon, Folder, Search } from "../icons";

/**
 * The workspace, as the agent sees it.
 *
 * A tree you can walk and a viewer for whatever you click — so when the agent
 * says it changed `src/router.ts` you can read the file without leaving Helix
 * or trusting the summary.
 */

interface Entry { name: string; dir: boolean }
interface Dir { path: string; parent: string; entries: Entry[] }

const LANG_BY_EXT: Record<string, string> = {
  ts: "ts", tsx: "ts", js: "js", jsx: "js", mjs: "js", json: "json", css: "css",
  html: "html", md: "md", py: "py", go: "go", rs: "rs", sh: "sh", yml: "yaml", yaml: "yaml",
};

export function FilesPanel() {
  const cwd = useStore((s) => s.cwd);
  const [open, setOpen] = React.useState<Record<string, Dir | null>>({});
  const [expanded, setExpanded] = React.useState<Set<string>>(new Set());
  const [file, setFile] = React.useState<{ path: string; content: string } | null>(null);
  const [filter, setFilter] = React.useState("");
  const [loading, setLoading] = React.useState(false);

  const loadDir = React.useCallback(async (dirPath: string) => {
    const d = await fetch(`/api/dir?path=${encodeURIComponent(dirPath)}`).then((r) => r.json()).catch(() => null);
    setOpen((o) => ({ ...o, [dirPath]: d?.entries ? d : null }));
  }, []);

  React.useEffect(() => {
    if (cwd) void loadDir(cwd);
  }, [cwd, loadDir]);

  const toggle = (dirPath: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(dirPath)) next.delete(dirPath);
      else { next.add(dirPath); if (!open[dirPath]) void loadDir(dirPath); }
      return next;
    });
  };

  const openFile = async (p: string) => {
    setLoading(true);
    const d = await fetch(`/api/file?path=${encodeURIComponent(p)}`).then((r) => r.json()).catch(() => null);
    setLoading(false);
    setFile(d?.content != null ? { path: p, content: d.content } : { path: p, content: d?.error ?? "Could not read this file." });
  };

  const join = (base: string, name: string) => `${base.replace(/[\\/]$/, "")}/${name}`;

  const renderDir = (dirPath: string, depth: number): React.ReactNode => {
    const d = open[dirPath];
    if (!d) return null;
    const entries = d.entries.filter((e) => !filter || e.name.toLowerCase().includes(filter.toLowerCase()));

    return entries.map((e) => {
      const full = join(dirPath, e.name);
      const isOpen = expanded.has(full);
      return (
        <div key={full}>
          <button
            className={`filerow ${file?.path === full ? "is-active" : ""}`}
            style={{ paddingLeft: 8 + depth * 12 }}
            onClick={() => (e.dir ? toggle(full) : openFile(full))}
          >
            {e.dir ? <ChevronDown size={11} className={`tool__chev ${isOpen ? "is-open" : ""}`} /> : <span className="filerow__gap" />}
            {e.dir ? <Folder size={12} /> : <FileIcon size={12} />}
            <span className="filerow__name">{e.name}</span>
          </button>
          {e.dir && isOpen && renderDir(full, depth + 1)}
        </div>
      );
    });
  };

  const ext = file?.path.split(".").pop()?.toLowerCase() ?? "";

  return (
    <div className="files">
      <div className="panel__controls files__controls">
        <label className="fieldrow">
          <Search size={12} />
          <input className="input input--bare" placeholder="Filter this folder…" value={filter} onChange={(e) => setFilter(e.target.value)} />
        </label>
      </div>

      <div className="files__tree">
        {open[cwd] ? renderDir(cwd, 0) : <p className="panel__emptybody">Reading the workspace…</p>}
      </div>

      {file && (
        <div className="files__viewer">
          <div className="files__viewerhead">
            <span className="num files__path" title={file.path}>{file.path.replace(cwd, "").replace(/^[\\/]/, "")}</span>
            <button className="btn btn--ghost btn--sm" onClick={() => setFile(null)}>close</button>
          </div>
          <pre className="files__code">
            {loading ? "Loading…" : <Code code={file.content.slice(0, 200_000)} lang={LANG_BY_EXT[ext] ?? ""} />}
          </pre>
        </div>
      )}
    </div>
  );
}
