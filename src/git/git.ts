import { execFile } from "node:child_process";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";

interface GitRun {
  stdout: string;
  exitCode: number;
  stderr: string;
}

/**
 * Runs git with an argument array (never a shell string), inside the
 * workspace, with timeout and output caps. Non-zero exits are returned, not
 * thrown, so callers can distinguish "not a repository" from real failures.
 */
function runGit(cwd: string, args: string[]): Promise<GitRun> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "git",
      args,
      { cwd, timeout: LIMITS.gitTimeoutMs, maxBuffer: LIMITS.maxGitOutputBytes * 4 },
      (err, stdout, stderr) => {
        if (err && typeof (err as { code?: unknown }).code === "string") {
          // Spawn-level failure (e.g. git not installed).
          rejectPromise(
            new ForgeError("GIT_ERROR", `Could not run git: ${(err as Error).message}`),
          );
          return;
        }
        const exitCode =
          err && typeof (err as { code?: unknown }).code === "number"
            ? ((err as { code: number }).code as number)
            : 0;
        resolvePromise({ stdout: stdout ?? "", exitCode, stderr: stderr ?? "" });
      },
    );
  });
}

export interface GitStatusEntry {
  status: string;
  path: string;
}

export interface GitStatus {
  isRepo: boolean;
  branch?: string;
  clean: boolean;
  entries: GitStatusEntry[];
}

export async function getGitStatus(root: string): Promise<GitStatus> {
  const r = await runGit(root, ["status", "--porcelain=v1", "--branch"]);
  if (r.exitCode !== 0) {
    if (/not a git repository/i.test(r.stderr)) {
      return { isRepo: false, clean: false, entries: [] };
    }
    throw new ForgeError("GIT_ERROR", `git status failed: ${r.stderr.slice(0, 500)}`);
  }
  const entries: GitStatusEntry[] = [];
  let branch: string | undefined;
  for (const line of r.stdout.split("\n")) {
    if (line.startsWith("## ")) {
      const m = /^## ([^. ]+)/.exec(line);
      if (m?.[1]) branch = m[1];
      continue;
    }
    if (line.length >= 4) {
      entries.push({ status: line.slice(0, 2), path: line.slice(3) });
    }
  }
  return {
    isRepo: true,
    ...(branch ? { branch } : {}),
    clean: entries.length === 0,
    entries,
  };
}

export async function getGitDiff(
  root: string,
  opts: { staged?: boolean; path?: string } = {},
): Promise<{ isRepo: boolean; diff: string; truncated: boolean }> {
  const args = ["diff"];
  if (opts.staged) args.push("--cached");
  if (opts.path) args.push("--", opts.path);
  const r = await runGit(root, args);
  if (r.exitCode !== 0) {
    if (/not a git repository/i.test(r.stderr)) {
      return { isRepo: false, diff: "", truncated: false };
    }
    throw new ForgeError("GIT_ERROR", `git diff failed: ${r.stderr.slice(0, 500)}`);
  }
  const truncated = r.stdout.length > LIMITS.maxGitOutputBytes;
  return {
    isRepo: true,
    diff: truncated ? r.stdout.slice(0, LIMITS.maxGitOutputBytes) : r.stdout,
    truncated,
  };
}
