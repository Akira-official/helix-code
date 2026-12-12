import type { TodoItem, ToolDef } from "../types.js";

/** Session-scoped plan state. The UI mirrors this live. */
export const todoStore = new Map<string, TodoItem[]>();
export type TodoListener = (sessionId: string, todos: TodoItem[]) => void;
let listener: TodoListener = () => {};
export const onTodos = (fn: TodoListener) => { listener = fn; };

export const todoWrite: ToolDef<{ todos: { text: string; status?: TodoItem["status"]; acceptance?: string; note?: string }[] }> = {
  name: "todo_write",
  description: "Write or update the visible plan. Rewrite the whole list each time; exactly one item is 'active'.",
  guidance: [
    "Use this for any task with three or more steps, and update it the moment a step finishes — the user watches this list to know where you are.",
    "Write a good plan: each item is an outcome, not an activity (\"wire auth to the API\", not \"work on auth\"), and carries an `acceptance` line saying how you will know it is done (\"login returns a session cookie and /me responds 200\"). Four to six items is usually right; more than eight means the steps are too small. The last item is almost always verification.",
    "When a step finishes, mark it done and put the result in `note`. When one blocks, mark it blocked and say why — never silently drop it.",
  ].join("\n\n"),
  parameters: {
    type: "object",
    properties: {
      todos: {
        type: "array",
        items: {
          type: "object",
          properties: {
            text: { type: "string", description: "The outcome, in a few words." },
            status: { type: "string", enum: ["pending", "active", "done", "blocked"] },
            acceptance: { type: "string", description: "How you will know this step is really done." },
            note: { type: "string", description: "What happened — the result, or why it is blocked." },
          },
          required: ["text"],
        },
      },
    },
    required: ["todos"],
  },
  summarize: (i) => `Plan (${i.todos?.filter((t) => t.status === "done").length ?? 0}/${i.todos?.length ?? 0} done)`,
  async run(input, ctx) {
    // Argument repair only reaches the top level, and models reliably invent a
    // synonym for the one field that matters here. A plan of "undefined" is
    // worse than no plan, so accept the synonyms and reject the rest loudly.
    const label = (t: any): string =>
      String(t?.text ?? t?.title ?? t?.task ?? t?.name ?? t?.step ?? t?.description ?? t?.content ?? "").trim();

    const raw = (input.todos ?? []) as any[];
    const nameless = raw.filter((t) => !label(t));
    if (nameless.length)
      return {
        output:
          `${nameless.length} of ${raw.length} items have no text. Every item needs a "text" field saying what the outcome is.\n` +
          `Got: ${JSON.stringify(nameless[0]).slice(0, 200)}`,
        isError: true,
      };

    const todos: TodoItem[] = raw.map((t, i) => ({
      id: `t${i}`,
      text: label(t),
      status: t.status ?? "pending",
      acceptance: t.acceptance,
      note: t.note,
    }));
    const active = todos.filter((t) => t.status === "active");
    if (active.length > 1)
      return {
        output: `${active.length} items are marked active. Exactly one step is in progress at a time — mark the others pending or done and call todo_write again.`,
        isError: true,
      };
    todoStore.set(ctx.sessionId, todos);
    listener(ctx.sessionId, todos);
    const done = todos.filter((t) => t.status === "done").length;
    const blocked = todos.filter((t) => t.status === "blocked");
    const now = todos.find((t) => t.status === "active");
    return {
      output:
        `Plan updated: ${done}/${todos.length} done.` +
        (now ? ` Now: ${now.text}${now.acceptance ? ` (done when: ${now.acceptance})` : ""}` : "") +
        (blocked.length ? ` Blocked: ${blocked.map((b) => b.text).join(", ")}.` : "") +
        (done === todos.length && todos.length ? " Everything is done — verify, then report." : ""),
      detail: { kind: "todos", todos },
    };
  },
};

export const think: ToolDef<{ thought: string }> = {
  name: "think",
  description: "Private scratchpad for working a problem out before acting. Nothing runs; use it to weigh options, trace a bug, or design an interface.",
  guidance:
    "Reach for this when a task branches (three plausible causes for a bug, two viable architectures) or before a large irreversible edit. Write the reasoning you would otherwise skip.",
  parameters: { type: "object", properties: { thought: { type: "string" } }, required: ["thought"] },
  summarize: () => "Thinking",
  async run(input) {
    return { output: "Noted.", detail: { kind: "think", thought: input.thought } };
  },
};

export const spawnAgent: ToolDef<{ prompt: string; label: string; model?: string; mode?: "build" | "plan" | "ask" | "review" }> = {
  name: "spawn_agent",
  description: "Run a focused sub-agent with its own context window and report back. Use for wide searches, independent investigations, or parallelisable work.",
  guidance:
    "The sub-agent sees only the prompt you write — include paths, constraints and what a good answer looks like. It returns text, not files-in-your-context, so ask for conclusions rather than dumps.",
  parameters: {
    type: "object",
    properties: {
      prompt: { type: "string", description: "Self-contained instructions for the sub-agent." },
      label: { type: "string", description: "Short label shown in the UI, e.g. \"find every call site\"." },
      model: { type: "string", description: "Model id override — use a cheap fast model for wide searches." },
      mode: { type: "string", enum: ["build", "plan", "ask", "review"], description: "Tools the sub-agent may use. Defaults to read-only unless you are in build mode." },
    },
    required: ["prompt", "label"],
  },
  summarize: (i) => `Sub-agent: ${i.label}`,
  async run(input, ctx) {
    const result = await ctx.spawn({ prompt: input.prompt, label: input.label, model: input.model, mode: input.mode });
    return { output: result, detail: { kind: "subagent", label: input.label } };
  },
};

export const spawnAgents: ToolDef<{ tasks: { label: string; prompt: string; model?: string }[] }> = {
  name: "spawn_agents",
  description: "Run several focused sub-agents at the same time and get all their answers back together. Use when two or more investigations do not depend on each other.",
  guidance:
    "This is the fastest way through a wide problem: three searches, or a search plus a doc lookup plus a test run, in the time one would take. Each task must stand alone — they cannot see each other or this conversation. Four at most; beyond that, do them in rounds.",
  parameters: {
    type: "object",
    properties: {
      tasks: {
        type: "array",
        items: {
          type: "object",
          properties: {
            label: { type: "string", description: "Short label, e.g. \"find every call site\"." },
            prompt: { type: "string", description: "Self-contained instructions." },
            model: { type: "string", description: "Optional model override; otherwise Helix routes each one." },
          },
          required: ["label", "prompt"],
        },
      },
    },
    required: ["tasks"],
  },
  summarize: (i) => `${i.tasks?.length ?? 0} sub-agents in parallel`,
  async run(input, ctx) {
    const tasks = (input.tasks ?? []).filter((t) => t.prompt?.trim()).slice(0, 4);
    if (!tasks.length) return { output: "No tasks given.", isError: true };
    if (tasks.length === 1) {
      const one = await ctx.spawn({ ...tasks[0], mode: ctx.mode });
      return { output: `### ${tasks[0].label}\n${one}`, detail: { kind: "subagent", label: tasks[0].label } };
    }

    const started = Date.now();
    const answers = await ctx.spawnMany(tasks.map((t) => ({ ...t, mode: ctx.mode })));
    return {
      output: answers.map((a, i) => `### ${tasks[i].label}\n${a}`).join("\n\n"),
      detail: { kind: "subagents", labels: tasks.map((t) => t.label), ms: Date.now() - started },
    };
  },
};

export const restoreCheckpointTool: ToolDef<{ checkpoint_id?: string }> = {
  name: "restore_checkpoint",
  description: "Undo the file changes from a previous turn, putting every file back exactly as it was.",
  guidance:
    "Use this when an approach turned out to be wrong and the workspace needs to go back, rather than trying to unpick the edits by hand. Without an id it restores the most recent checkpoint. Tell the user what you reverted.",
  mutating: true,
  parameters: {
    type: "object",
    properties: { checkpoint_id: { type: "string", description: "Which checkpoint; defaults to the latest." } },
  },
  summarize: (i) => `Restore ${i.checkpoint_id ?? "the last checkpoint"}`,
  async run(input, ctx) {
    const { listCheckpoints, restoreCheckpoint } = await import("../store/checkpoints.js");
    const all = listCheckpoints(ctx.cwd);
    if (!all.length) return { output: "No checkpoints recorded yet — nothing to undo.", isError: true };
    const target = input.checkpoint_id ? all.find((c) => c.id === input.checkpoint_id) : all[0];
    if (!target) return { output: `No checkpoint ${input.checkpoint_id}. Available: ${all.slice(0, 5).map((c) => c.id).join(", ")}`, isError: true };

    const r = restoreCheckpoint(ctx.cwd, target.id);
    const listing = r.restored.length ? `\n\n${r.restored.join("\n")}` : "";
    return { output: r.message + listing, isError: !r.ok, detail: { kind: "restore", id: target.id } };
  },
};

export const taskTools = [todoWrite, think, spawnAgent, spawnAgents, restoreCheckpointTool];
