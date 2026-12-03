import { isAbsolute, resolve } from "node:path";
import { sep } from "node:path";
import type { CommandRisk } from "../tools/run-command.js";

/**
 * The smart approval policy (v1.2, owner-directed 2026-12-02).
 *
 * The v1.0–v1.1 rule "every edit and every command asks" is replaced by:
 *
 *  - AUTO (no prompt) for normal work inside the open workspace: file
 *    edits, and commands the classifier judges workspace-local and
 *    non-installing — build/test/lint/typecheck/format, read-only git,
 *    local git writes (add/commit/branch), local file operations,
 *    dev servers, and deletions whose targets are all inside the
 *    workspace (the owner explicitly allows in-workspace deletes).
 *  - ASK (explicit approval) for:
 *      (a) package installs / adds, including global installs;
 *      (b) privilege escalation (sudo, runas, …);
 *      (c) download-and-execute patterns (curl | sh, iex on remote
 *          content, a shell handed a URL, …);
 *      (d) publishing — git push, package publish, deploys: anything
 *          that sends work off this machine, plus network uploads;
 *      (e) destructive commands (and any command) that reference paths
 *          outside the workspace;
 *      (f) disk/format tools, shutdown/reboot, credential access and
 *          environment dumps (classifier "elevated" hard categories);
 *      (g) in strict mode: everything (the v1.1 behaviour).
 *  - File-tool access outside the workspace always asks, via an
 *    "outside_access" approval (handled in the file tools themselves).
 *  - Secret files are refused outright everywhere; this policy is never
 *    consulted for them and no approval can override the refusal.
 *
 * Every decision — auto or user — is recorded in the audit trail by the
 * calling tool, with the reasons this module returns.
 */
export interface PolicyOutcome {
  needsApproval: boolean;
  /** Human-readable reasons; recorded in the audit detail either way. */
  reasons: string[];
}

/** Classifier categories that always require approval, even in-workspace. */
const ALWAYS_ASK_CATEGORIES: ReadonlySet<string> = new Set([
  "install",
  "publish",
  "privilege",
  "download_exec",
  "credential",
  "disk",
  "shutdown",
  "upload",
]);

/**
 * Extracts the arguments of a command that look like filesystem paths.
 * Deliberately conservative: flags, URLs, key=value pairs, and anything
 * containing shell-ish characters (spaces, quotes, parens, pipes) are
 * NOT treated as paths — an inline script body (`node -e "…"`) must not
 * turn into a false "outside path" hit just because it mentions one.
 */
export function referencedPaths(args: string[]): string[] {
  const out: string[] = [];
  for (const arg of args) {
    if (arg.startsWith("-")) continue; // a flag, not a path
    if (arg.includes("://")) continue; // a URL
    if (/[\s'"();&|<>`$*?[\]{}]/.test(arg)) continue; // not a bare path token
    const eq = arg.indexOf("=");
    const slash = arg.search(/[/\\]/);
    if (eq !== -1 && (slash === -1 || eq < slash)) continue; // key=value
    if (
      isAbsolute(arg) ||
      arg === ".." ||
      arg.startsWith("../") ||
      arg.startsWith("..\\") ||
      arg.startsWith("./") ||
      arg.startsWith(".\\") ||
      arg.startsWith("~/") ||
      arg.startsWith("~\\") ||
      arg.includes("/../") ||
      arg.includes("\\..\\")
    ) {
      out.push(arg);
    }
  }
  return out;
}

/** True when `target` is `root` itself or lexically inside it. */
export function isInsideRoot(root: string, target: string): boolean {
  const r = resolve(root);
  const t = resolve(target);
  return t === r || t.startsWith(r + sep);
}

/**
 * The subset of `paths` (as written in the command) that resolve outside
 * the workspace, resolved against `cwdAbs`. Returned as absolute paths
 * for display in approval prompts and audit records.
 */
export function outsideReferencedPaths(
  paths: string[],
  cwdAbs: string,
  workspaceRoot: string,
): string[] {
  const out: string[] = [];
  for (const p of paths) {
    const abs = isAbsolute(p) ? resolve(p) : resolve(cwdAbs, p);
    if (!isInsideRoot(workspaceRoot, abs)) out.push(abs);
  }
  return out;
}

/**
 * Decides whether a run_command call needs an explicit approval under
 * the current policy. `outsidePaths` is the already-computed list of
 * absolute paths the command references outside the workspace
 * (including an outside working directory, when there is one).
 */
export function commandApprovalPolicy(input: {
  risk: CommandRisk;
  outsidePaths: string[];
  strict: boolean;
}): PolicyOutcome {
  if (input.strict) {
    return { needsApproval: true, reasons: ["strict mode: every command asks"] };
  }
  const reasons: string[] = [];
  for (const category of input.risk.categories) {
    if (ALWAYS_ASK_CATEGORIES.has(category)) {
      reasons.push(`command category requires approval: ${category}`);
    }
  }
  if (input.outsidePaths.length > 0) {
    reasons.push(
      `references path(s) outside the workspace: ${input.outsidePaths.slice(0, 3).join(", ")}`,
    );
  }
  if (reasons.length > 0) return { needsApproval: true, reasons };
  return {
    needsApproval: false,
    reasons: ["workspace-local command under the smart approval policy"],
  };
}

/**
 * Decides whether a NETWORK-category tool call (web_fetch / web_search,
 * v1.4) needs an explicit approval. Network access leaves the machine,
 * so under the smart policy it asks — like installs and publishing.
 * Strict mode asks too (it asks for everything gated); the reason text
 * differs so the audit trail stays honest about which rule fired.
 */
export function networkApprovalPolicy(input: { strict: boolean }): PolicyOutcome {
  if (input.strict) {
    return { needsApproval: true, reasons: ["strict mode: network access asks"] };
  }
  return {
    needsApproval: true,
    reasons: ["network category: web access asks under the smart approval policy"],
  };
}

/**
 * Decides whether an MCP tool call (v1.5, category "mcp") needs an
 * explicit approval. MCP servers are third-party processes the user
 * configured; their tools can do anything the server implements, so
 * calls ask by default — like the network category. A server the user
 * marked "Trusted" in Settings → MCP is auto-approved. Strict mode
 * asks for every MCP call, trusted or not (it asks for everything).
 */
export function mcpApprovalPolicy(input: { trusted: boolean; strict: boolean }): PolicyOutcome {
  if (input.strict) {
    return { needsApproval: true, reasons: ["strict mode: every MCP tool call asks"] };
  }
  if (input.trusted) {
    return {
      needsApproval: false,
      reasons: ["mcp category: server is marked Trusted by the user"],
    };
  }
  return {
    needsApproval: true,
    reasons: ["mcp category: MCP tool calls ask unless the server is marked Trusted"],
  };
}

/**
 * Decides whether applying a file edit needs an explicit approval.
 * In-workspace edits are auto under the smart policy; edits to a path
 * outside the workspace were already granted (or denied) by the
 * outside_access approval at propose time, so they do not ask twice —
 * except in strict mode, where the diff is shown for a decision like
 * every other write.
 */
export function editApprovalPolicy(input: { outside: boolean; strict: boolean }): PolicyOutcome {
  if (input.strict) {
    return { needsApproval: true, reasons: ["strict mode: every edit asks"] };
  }
  if (input.outside) {
    return {
      needsApproval: false,
      reasons: ["outside-workspace write already granted by the outside_access approval"],
    };
  }
  return {
    needsApproval: false,
    reasons: ["workspace-local edit under the smart approval policy"],
  };
}
