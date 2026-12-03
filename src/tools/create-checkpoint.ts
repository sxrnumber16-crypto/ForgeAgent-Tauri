import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { copyFile, mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { z } from "zod";
import { getGitStatus } from "../git/git.js";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import type { Workspace } from "../workspace/workspace.js";
import type { Tool, ToolContext } from "./types.js";

const schema = z.object({ message: z.string().min(1).max(200).optional() }).strict();

type Input = z.infer<typeof schema>;

export type CheckpointData =
  | { id: string; kind: "git"; ref: string; commit: string; fileCount: number }
  | { id: string; kind: "backup"; location: string; fileCount: number };

/** A fresh checkpoint id (timestamp + short random suffix). */
export function newCheckpointId(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `${stamp}-${randomUUID().slice(0, 4)}`;
}

function checkpointId(): string {
  return newCheckpointId();
}

interface GitRunResult {
  stdout: string;
  exitCode: number;
  stderr: string;
}

/** git with an argument array and an explicit environment (never a shell). */
function runGitEnv(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<GitRunResult> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "git",
      args,
      { cwd, env, timeout: LIMITS.gitTimeoutMs, maxBuffer: LIMITS.maxGitOutputBytes * 4 },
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
        resolvePromise({ stdout: stdout ?? "", exitCode, stderr: stderr ?? "" });
      },
    );
  });
}

async function gitOrThrow(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  const r = await runGitEnv(cwd, args, env);
  if (r.exitCode !== 0) {
    throw new ForgeError(
      "GIT_ERROR",
      `git ${args[0] ?? ""} failed: ${r.stderr.slice(0, 500) || r.stdout.slice(0, 500)}`,
    );
  }
  return r.stdout.trim();
}

interface CheckpointFile {
  path: string;
  size: number;
}

/**
 * Lists the files a checkpoint will contain, using the workspace lister so
 * the sandbox rules apply exactly: excluded directories (.git,
 * node_modules, .forgeagent, …) are never walked and secret files are
 * never listed — so a secret can never end up inside a checkpoint.
 */
async function listCheckpointFiles(workspace: Workspace): Promise<CheckpointFile[]> {
  const { entries } = await workspace.listFiles(".", LIMITS.maxListEntries);
  const files: CheckpointFile[] = [];
  for (const e of entries) {
    if (e.type === "file") files.push({ path: e.path, size: e.size ?? 0 });
  }
  if (files.length > LIMITS.maxCheckpointFiles) {
    throw new ForgeError(
      "LIMIT_EXCEEDED",
      `Checkpoint would contain ${files.length} files, over the limit of ${LIMITS.maxCheckpointFiles}. Nothing was created.`,
    );
  }
  return files;
}

/**
 * Git checkpoint: snapshots the workspace files into a commit object that
 * is reachable ONLY from refs/forgeagent/checkpoints/<id>. A temporary
 * GIT_INDEX_FILE is used throughout, so the user's index, HEAD, current
 * branch and working tree are never touched. Restore is a user-run,
 * explicit git command (see README).
 */
async function gitCheckpoint(
  workspace: Workspace,
  id: string,
  files: CheckpointFile[],
): Promise<CheckpointData> {
  const root = workspace.root;
  const indexPath = join(tmpdir(), `forgeagent-index-${randomUUID()}`);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_INDEX_FILE: indexPath,
    // commit-tree needs an identity even on machines where the user has
    // not configured one; the checkpoint author is ForgeAgent itself.
    GIT_AUTHOR_NAME: "ForgeAgent",
    GIT_AUTHOR_EMAIL: "forgeagent@local",
    GIT_COMMITTER_NAME: "ForgeAgent",
    GIT_COMMITTER_EMAIL: "forgeagent@local",
  };
  try {
    // Stage exactly the listed files (chunked to bound argument length).
    for (let i = 0; i < files.length; i += 200) {
      const chunk = files.slice(i, i + 200).map((f) => f.path);
      // -f: snapshot exactly the lister-visible files, even ones the repo's
      // .gitignore would skip. Secrets can never be among them — the
      // workspace lister never lists secret files in the first place.
      if (chunk.length > 0) await gitOrThrow(root, ["add", "-f", "--", ...chunk], env);
    }
    const tree = await gitOrThrow(root, ["write-tree"], env);
    const commit = await gitOrThrow(
      root,
      ["commit-tree", tree, "-m", `ForgeAgent checkpoint ${id}`],
      env,
    );
    const ref = `refs/forgeagent/checkpoints/${id}`;
    await gitOrThrow(root, ["update-ref", ref, commit], env);
    return { id, kind: "git", ref, commit, fileCount: files.length };
  } finally {
    await rm(indexPath, { force: true }).catch(() => undefined);
    await rm(`${indexPath}.lock`, { force: true }).catch(() => undefined);
  }
}

/**
 * Backup checkpoint for non-git workspaces: copies the listed files into
 * .forgeagent/checkpoints/<id>/files/ with a manifest.json of SHA-256
 * hashes. Bounded by file-count and total-byte limits; if a bound is hit
 * the partial copy is removed and a typed error is returned.
 */
async function backupCheckpoint(
  workspace: Workspace,
  id: string,
  files: CheckpointFile[],
): Promise<CheckpointData> {
  const root = workspace.root;
  const location = `.forgeagent/checkpoints/${id}`;
  const destDir = join(root, ".forgeagent", "checkpoints", id);
  const manifestFiles: Array<{ path: string; bytes: number; sha256: string }> = [];
  let totalBytes = 0;
  try {
    for (const f of files) {
      const abs = join(root, ...f.path.split("/"));
      const st = await stat(abs);
      totalBytes += st.size;
      if (totalBytes > LIMITS.maxCheckpointBytes) {
        throw new ForgeError(
          "LIMIT_EXCEEDED",
          `Backup checkpoint would exceed ${LIMITS.maxCheckpointBytes} bytes. Nothing was kept.`,
        );
      }
      const buf = await readFile(abs);
      const target = join(destDir, "files", ...f.path.split("/"));
      await mkdir(dirname(target), { recursive: true });
      await copyFile(abs, target);
      manifestFiles.push({
        path: f.path,
        bytes: buf.length,
        sha256: createHash("sha256").update(buf).digest("hex"),
      });
    }
    await mkdir(destDir, { recursive: true });
    await writeFile(
      join(destDir, "manifest.json"),
      JSON.stringify({ id, createdAt: new Date().toISOString(), files: manifestFiles }, null, 2),
      "utf8",
    );
  } catch (err) {
    // Never leave a partial checkpoint behind.
    await rm(destDir, { recursive: true, force: true }).catch(() => undefined);
    throw err;
  }
  return { id, kind: "backup", location, fileCount: manifestFiles.length };
}

/**
 * Creates one checkpoint snapshot with NO approval gate and NO audit —
 * the shared machinery. The create_checkpoint TOOL wraps this with its
 * approval gate (the agent asked, so the user decides); the desktop
 * host's per-turn auto-checkpoints (v1.6) call it directly, because
 * that safety net is the app's own action on the user's behalf, not an
 * agent-initiated write. See SECURITY.md for the distinction.
 */
export async function createCheckpointSnapshot(
  workspace: Workspace,
  id: string,
): Promise<CheckpointData> {
  const files = await listCheckpointFiles(workspace);
  const status = await getGitStatus(workspace.root);
  return status.isRepo
    ? gitCheckpoint(workspace, id, files)
    : backupCheckpoint(workspace, id, files);
}

/**
 * Creates a recovery checkpoint of the workspace (PRD FR-05/FR-08),
 * approval-gated like every write. In a git repository the checkpoint is
 * a commit on a dedicated ref (working tree, index, HEAD and branch are
 * untouched); outside git it is a bounded file backup under .forgeagent/.
 * Secret files and excluded directories are never included (the workspace
 * lister already omits them).
 */
export const createCheckpointTool: Tool<Input, CheckpointData> = {
  name: "create_checkpoint",
  description:
    "Create a recovery checkpoint of the workspace before substantial edits. Git workspaces get a commit on refs/forgeagent/checkpoints/<id> (index/HEAD/working tree untouched); other workspaces get a bounded backup copy under .forgeagent/checkpoints/. Requires explicit user approval. Secret files are never included.",
  risk: "write",
  schema,
  parameters: {
    type: "object",
    properties: { message: { type: "string" } },
    additionalProperties: false,
  },
  async execute(ctx, input) {
    const approved = await ctx.approvals({
      tool: "create_checkpoint",
      summary: "Create a recovery checkpoint of the workspace",
      ...(input.message ? { detail: input.message } : {}),
    });
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "approval",
      tool: "create_checkpoint",
      summary: approved ? "Approved checkpoint creation" : "Denied checkpoint creation",
      ok: approved,
    });
    if (!approved) {
      throw new ForgeError(
        "APPROVAL_DENIED",
        "The user did not approve creating a checkpoint. Nothing was created.",
      );
    }

    const id = checkpointId();
    const data = await createCheckpointSnapshot(ctx.workspace, id);

    ctx.store.recordCheckpoint({
      id: data.id,
      sessionId: ctx.sessionId,
      workspaceRoot: ctx.workspace.root,
      label: "manual",
      kind: data.kind,
      ref: data.kind === "git" ? data.ref : null,
      location: data.kind === "backup" ? data.location : null,
      auto: false,
    });
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "tool_call",
      tool: "create_checkpoint",
      summary: `Checkpoint created: ${id} (${data.kind}, ${data.fileCount} files)`,
      ok: true,
      detail: { id, kind: data.kind, fileCount: data.fileCount },
    });
    return data;
  },
};
