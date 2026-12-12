import path from "node:path";
import type { ToolDef } from "../types.js";

/**
 * Autonomy policy.
 *
 * "Auto-approve everything" and "ask about everything" are both wrong: the
 * first hands over `git push --force`, the second interrupts you to confirm
 * writing a file inside the project you asked it to change.
 *
 * So risk is judged per call, not per tool. Editing a file in the workspace is
 * routine. Installing a package, pushing a branch, deleting a directory or
 * reaching outside the workspace is not — those keep asking even on Auto,
 * unless the user explicitly widens the policy.
 */

export type Risk = "routine" | "notable" | "dangerous";

export interface Judgement {
  risk: Risk;
  /** Why, in the words the permission dialog will show. */
  reason: string;
}

/** Commands that change something outside this project, or cannot be undone. */
const DANGEROUS_COMMAND = [
  { re: /\bgit\s+push\b/, why: "pushes to a remote" },
  { re: /\bgit\s+(reset\s+--hard|clean\s+-[a-z]*f)/, why: "discards uncommitted work" },
  { re: /\bnpm\s+publish\b|\byarn\s+publish\b|\bpnpm\s+publish\b/, why: "publishes a package" },
  { re: /\b(rm|del|Remove-Item)\b[^|]*\s(-[a-z]*r[a-z]*f|--recursive)/i, why: "recursive delete" },
  { re: /\b(sudo|runas)\b/, why: "runs with elevated privileges" },
  { re: /\bcurl\b[^|]*\|\s*(sh|bash)|\bwget\b[^|]*\|\s*(sh|bash)/, why: "pipes a download into a shell" },
  { re: /\b(shutdown|reboot|diskpart|format)\b/i, why: "affects the machine, not the project" },
  { re: /\bdocker\s+(system\s+prune|rmi)\b/, why: "removes docker state" },
  { re: /\bdrop\s+(table|database)\b/i, why: "drops a database object" },
  { re: /\bssh\b|\bscp\b/, why: "connects to another machine" },
];

/** Commands that reach the network or change the environment, but are ordinary. */
const NOTABLE_COMMAND = [
  { re: /\b(npm|pnpm|yarn|bun)\s+(i|install|add|remove|uninstall)\b/, why: "changes dependencies" },
  { re: /\bpip\s+install\b|\bcargo\s+(add|install)\b|\bgo\s+get\b/, why: "changes dependencies" },
  { re: /\bgit\s+(commit|merge|rebase|checkout|switch|restore)\b/, why: "changes git state" },
  { re: /\bnpx\b/, why: "downloads and runs a package" },
  { re: /\bdocker\s+(run|compose)\b/, why: "starts containers" },
];

const READ_ONLY_SHELL = /^(ls|dir|cat|type|head|tail|pwd|whoami|node -v|npm ls|git (status|diff|log|branch|show)|echo|which|where)\b/i;

function judgeCommand(cmd: string): Judgement {
  const c = cmd.trim();
  for (const d of DANGEROUS_COMMAND) if (d.re.test(c)) return { risk: "dangerous", reason: d.why };
  for (const n of NOTABLE_COMMAND) if (n.re.test(c)) return { risk: "notable", reason: n.why };
  if (READ_ONLY_SHELL.test(c)) return { risk: "routine", reason: "reads state only" };
  return { risk: "notable", reason: "runs a shell command" };
}

/** Is this path inside the workspace we were pointed at? */
function insideWorkspace(cwd: string, p: unknown): boolean {
  if (typeof p !== "string" || !p) return true;
  const abs = path.isAbsolute(p) ? path.resolve(p) : path.resolve(cwd, p);
  return abs.startsWith(path.resolve(cwd));
}

export function judge(tool: ToolDef, input: any, cwd: string): Judgement {
  if (!tool.mutating) return { risk: "routine", reason: "read-only" };

  switch (tool.name) {
    case "shell":
    case "shell_background":
      return judgeCommand(String(input?.command ?? ""));

    case "write_file":
    case "append_file":
    case "edit_file":
    case "multi_edit":
    case "apply_patch":
    case "make_dir":
    case "scaffold":
      return insideWorkspace(cwd, input?.path ?? input?.dir)
        ? { risk: "routine", reason: "edits a file in the workspace" }
        : { risk: "dangerous", reason: "writes outside the workspace" };

    case "move_file":
    case "copy_file":
      return insideWorkspace(cwd, input?.from) && insideWorkspace(cwd, input?.to)
        ? { risk: "routine", reason: "moves a file inside the workspace" }
        : { risk: "dangerous", reason: "moves a file outside the workspace" };

    case "delete_file":
      return input?.recursive
        ? { risk: "dangerous", reason: "deletes a directory tree" }
        : { risk: "notable", reason: "deletes a file" };

    case "git_commit":
    case "git_branch":
    case "git_restore":
      return { risk: "notable", reason: "changes git state" };

    case "restore_checkpoint":
      return { risk: "notable", reason: "rolls the workspace back" };

    case "browser_act":
    case "browser_eval":
    case "browser_close":
    case "browser_serve":
    case "browser_storage":
    case "browser_theme":
    case "process_stop":
    case "check_project":
    case "skill_write":
    case "memory_write":
    case "memory_forget":
      return { risk: "routine", reason: "affects only this session" };

    default:
      // MCP servers and anything new: unknown side effects, so ask.
      return tool.name.startsWith("mcp__")
        ? { risk: "notable", reason: "runs a tool from an external MCP server" }
        : { risk: "notable", reason: "changes something" };
  }
}

export type AutonomyLevel = "ask" | "auto" | "full";

/** Does this call need a human, at this autonomy level? */
export function needsApproval(level: AutonomyLevel, j: Judgement): boolean {
  if (level === "full") return false;
  if (level === "ask") return true;
  return j.risk !== "routine"; // "auto": routine work proceeds, the rest asks
}
