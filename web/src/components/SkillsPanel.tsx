import React from "react";
import { Book, ChevronDown, Plus, Trash } from "../icons";

/**
 * Skills are the harness's long-term craft: playbooks the agent loads on demand
 * instead of being told everything up front. Built-ins ship with Helix; the
 * user's own live in ~/.helix/skills, and a project can override either from
 * <workspace>/.helix/skills.
 */

interface SkillRow {
  name: string;
  description: string;
  when: string;
  source: "builtin" | "user" | "project";
  enabled: boolean;
  size: number;
  path?: string;
}

const SOURCE_LABEL: Record<SkillRow["source"], string> = {
  builtin: "built-in",
  user: "yours",
  project: "this project",
};

export function SkillsPanel() {
  const [skills, setSkills] = React.useState<SkillRow[]>([]);
  const [openName, setOpenName] = React.useState<string | null>(null);
  const [bodies, setBodies] = React.useState<Record<string, string>>({});
  const [creating, setCreating] = React.useState(false);
  const [draft, setDraft] = React.useState({ name: "", description: "", when: "", body: "" });

  const load = React.useCallback(() => {
    fetch("/api/skills").then((r) => r.json()).then((d) => setSkills(d.skills ?? [])).catch(() => {});
  }, []);
  React.useEffect(load, [load]);

  const post = async (payload: unknown) => {
    const d = await fetch("/api/skills", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    }).then((r) => r.json()).catch(() => null);
    if (d?.skills) setSkills(d.skills);
  };

  const toggleOpen = async (name: string) => {
    if (openName === name) return setOpenName(null);
    setOpenName(name);
    if (!bodies[name]) {
      const d = await fetch(`/api/skill?name=${encodeURIComponent(name)}`).then((r) => r.json()).catch(() => null);
      if (d?.body) setBodies((b) => ({ ...b, [name]: d.body }));
    }
  };

  const save = async () => {
    if (!draft.name.trim() || !draft.body.trim()) return;
    await post(draft);
    setDraft({ name: "", description: "", when: "", body: "" });
    setCreating(false);
  };

  const enabled = skills.filter((s) => s.enabled).length;

  return (
    <div className="skills">
      <div className="toolcount">
        <span className="stat__value num">{enabled}</span>
        <span className="prov__hint">
          playbooks the agent can load on demand — only their one-line descriptions cost context, the bodies load when used.
        </span>
      </div>

      <div className="skills__list">
        {skills.map((s) => (
          <div key={s.name} className={`skillrow ${s.enabled ? "" : "is-off"}`}>
            <button className="skillrow__head" onClick={() => toggleOpen(s.name)} aria-expanded={openName === s.name}>
              <span className="mcp__icon"><Book size={13} /></span>
              <span className="skillrow__id">
                <span className="mcp__name">{s.name}</span>
                <span className="mcp__cmd">{s.description}</span>
              </span>
              <span className="chip">{SOURCE_LABEL[s.source]}</span>
              <ChevronDown size={12} className={`tool__chev ${openName === s.name ? "is-open" : ""}`} />
            </button>

            <div className="skillrow__actions">
              <label className="switch" title={s.enabled ? "Disable" : "Enable"}>
                <input type="checkbox" checked={s.enabled} onChange={(e) => post({ toggle: s.name, enabled: e.target.checked })} />
                <span className="switch__track"><span className="switch__thumb" /></span>
              </label>
              {s.source === "user" && (
                <button className="btn btn--ghost btn--sm" onClick={() => post({ remove: s.name })} aria-label={`Delete ${s.name}`}>
                  <Trash size={12} />
                </button>
              )}
            </div>

            {openName === s.name && (
              <div className="skillrow__body">
                {s.when && <p className="skillrow__when"><span className="label">use when</span> {s.when}</p>}
                <pre>{bodies[s.name] ?? "Loading…"}</pre>
              </div>
            )}
          </div>
        ))}
      </div>

      {creating ? (
        <div className="skills__form">
          <label className="field">
            <span className="label">name</span>
            <input className="input num" placeholder="deploy-checklist" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </label>
          <label className="field">
            <span className="label">description</span>
            <input className="input" placeholder="How we ship this service." value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
          </label>
          <label className="field">
            <span className="label">use when</span>
            <input className="input" placeholder="Before any deploy." value={draft.when} onChange={(e) => setDraft({ ...draft, when: e.target.value })} />
          </label>
          <label className="field">
            <span className="label">playbook</span>
            <textarea
              className="input skills__textarea"
              rows={10}
              placeholder={"# Steps\n\n1. Run the migrations first…"}
              value={draft.body}
              onChange={(e) => setDraft({ ...draft, body: e.target.value })}
            />
          </label>
          <div className="skills__formfoot">
            <button className="btn" onClick={() => setCreating(false)}>Cancel</button>
            <button className="btn btn--accent" onClick={save} disabled={!draft.name.trim() || !draft.body.trim()}>Save skill</button>
          </div>
        </div>
      ) : (
        <button className="btn" onClick={() => setCreating(true)}><Plus size={13} /> Write a skill</button>
      )}

      <p className="prov__hint">
        Drop markdown files in <code className="ic">~/.helix/skills</code> or <code className="ic">&lt;project&gt;/.helix/skills</code> to add them by hand. The agent can also write its own with <code className="ic">skill_write</code>.
      </p>
    </div>
  );
}
