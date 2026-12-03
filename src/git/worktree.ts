import { execFile } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { getGitStatus } from "./git.js";

/**
 * Worktree copies (v1.6): `git worktree add` a sibling folder on a new
 * branch, so the user can open the same repository twice — e.g. let the
 * agent work in the copy while they keep editing the original.
 *
 * Layout: for a workspace <parent>/<name> on branch <branch>, the copy
 * is <parent>/<name>-wt-<slug> on the new branch forge/<slug>, where
 * <slug> is the branch name lowercased with every run of non
 * [a-z0-9] collapsed to a single dash.
 *
 * Failures are honest: a non-git workspace is refused up front with a
 * typed error, and git's own stderr (dirty state is fine for worktrees,
 * but a taken folder/branch name is not) is surfaced verbatim.
 */

export interface WorktreeResult {
  /** Absolute path of the new worktree folder. */
  root: string;
  /** The new branch created for the worktree (forge/<slug>). */
  branch: string;
  /** The branch the source workspace was on. */
  sourceBranch: string;
  /** The source workspace root. */
  sourceRoot: string;
}

/** Branch name → slug: lowercase, non [a-z0-9] runs collapse to "-". */
export function branchSlug(branch: string): string {
  const slug = branch
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || "main";
}

function runGitRaw(
  cwd: string,
  args: string[],
): Promise<{ stdout: string; stderr: string; exitCode: number }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "git",
      args,
      { cwd, timeout: LIMITS.gitTimeoutMs, maxBuffer: LIMITS.maxGitOutputBytes * 4 },
      (err, stdout, stderr) => {
        if (err && typeof (err as { code?: unknown }).code === "string") {
          rejectPromise(
            new ForgeError("GIT_ERROR", `Could not run git: ${(err as Error).message}`),
          );
          return;
        }
        const exitCode =
          err && typeof (err as { code?: unknown }).code === "number"
            ? ((err as { code: number }).code as number)
            : 0;
        resolvePromise({ stdout: stdout ?? "", stderr: stderr ?? "", exitCode });
      },
    );
  });
}

/**
 * Creates the worktree copy of the git workspace at `root`. Throws a
 * typed ForgeError for a non-git workspace or any git failure (with
 * git's own message). Does not switch anything — the caller records
 * the new folder as a project and opens it if the user wants that.
 */
export async function createWorktreeCopy(root: string): Promise<WorktreeResult> {
  const status = await getGitStatus(root);
  if (!status.isRepo) {
    throw new ForgeError(
      "WORKSPACE_ERROR",
      "Worktree copies need a git repository — this workspace is not inside one. Initialise git here first (git init), then try again.",
    );
  }
  const sourceBranch = status.branch ?? "main";
  const slug = branchSlug(sourceBranch);
  const branch = `forge/${slug}`;
  const target = join(dirname(root), `${basename(root)}-wt-${slug}`);
  const r = await runGitRaw(root, ["worktree", "add", "-b", branch, target]);
  if (r.exitCode !== 0) {
    throw new ForgeError(
      "GIT_ERROR",
      `git worktree add failed: ${(r.stderr || r.stdout).trim().slice(0, 500)}`,
    );
  }
  return { root: target, branch, sourceBranch, sourceRoot: root };
}
