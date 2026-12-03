import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import type { CheckpointRecord, ForgeStore } from "../storage/db.js";
import { createCheckpointSnapshot, newCheckpointId } from "../tools/create-checkpoint.js";
import type { Workspace } from "../workspace/workspace.js";

/**
 * Per-turn auto-checkpoints + Undo (v1.6).
 *
 * Before each user-prompt run the desktop host snapshots the workspace
 * with the same machinery as the create_checkpoint tool — but WITHOUT
 * an approval prompt. That is deliberate and is NOT a policy bypass:
 * the tool's gate exists because checkpoint creation there is
 * AGENT-initiated (the model asked to write state). An auto-checkpoint
 * is the app's own safety net, created on the user's behalf before the
 * user's own prompt runs — the same category as an editor's local
 * history. The destructive direction is the opposite one: RESTORING
 * (Undo) always asks the user in the UI first. See SECURITY.md.
 *
 * Auto-checkpoints are labelled auto/<sessionId>/<turn> and pruned to
 * the newest LIMITS.maxAutoCheckpointsPerWorkspace per workspace.
 */

export interface AutoCheckpointDeps {
  workspace: Workspace;
  store: ForgeStore;
  sessionId: string;
}

/** The label an auto-checkpoint carries: auto/<sessionId>/<turn>. */
export function autoCheckpointLabel(sessionId: string, turn: number): string {
  return `auto/${sessionId}/${turn}`;
}

/**
 * Creates one auto-checkpoint for the session's next turn and prunes
 * the workspace's auto-checkpoints back to the cap. Returns the record.
 * Snapshot failures propagate as typed errors — the caller (the run
 * starter) decides whether a failed safety net blocks the run (the
 * desktop host does NOT block: it audits the failure and runs anyway,
 * saying so in Activity).
 */
export async function createAutoCheckpoint(
  deps: AutoCheckpointDeps,
  turn: number,
): Promise<CheckpointRecord> {
  const { workspace, store, sessionId } = deps;
  const id = newCheckpointId();
  const data = await createCheckpointSnapshot(workspace, id);
  const record: CheckpointRecord = {
    id: data.id,
    sessionId,
    workspaceRoot: workspace.root,
    label: autoCheckpointLabel(sessionId, turn),
    kind: data.kind,
    ref: data.kind === "git" ? data.ref : null,
    location: data.kind === "backup" ? data.location : null,
    auto: true,
    createdAt: new Date().toISOString(),
  };
  store.recordCheckpoint(record);
  store.recordAudit({
    sessionId,
    kind: "session",
    summary: `Auto-checkpoint created before turn ${turn}: ${record.label} (${data.kind}, ${data.fileCount} files)`,
    ok: true,
    detail: { id: data.id, kind: data.kind, fileCount: data.fileCount, auto: true },
  });
  await pruneAutoCheckpoints(deps);
  return record;
}

/** Deletes a checkpoint's snapshot (git ref or backup folder). Best-effort:
 * a snapshot that is already gone is not an error — the record is what
 * the app tracks, and pruning must never fail a run. */
export async function deleteCheckpointSnapshot(
  workspace: Workspace,
  record: CheckpointRecord,
): Promise<void> {
  try {
    if (record.kind === "git" && record.ref) {
      await runGit(workspace.root, ["update-ref", "-d", record.ref]);
    } else if (record.kind === "backup" && record.location) {
      const abs = join(workspace.root, ...record.location.split("/"));
      await rm(abs, { recursive: true, force: true });
    }
  } catch {
    // Pruning/cleanup is best-effort; an orphaned ref or folder is
    // harmless and stays discoverable via git / the .forgeagent folder.
  }
}

/**
 * Keeps at most LIMITS.maxAutoCheckpointsPerWorkspace auto-checkpoints
 * per workspace, deleting the OLDEST snapshots + records beyond the cap.
 * Returns how many were pruned.
 */
export async function pruneAutoCheckpoints(deps: {
  workspace: Workspace;
  store: ForgeStore;
}): Promise<number> {
  const all = deps.store.listCheckpoints({
    workspaceRoot: deps.workspace.root,
    autoOnly: true,
  });
  const excess = all.slice(LIMITS.maxAutoCheckpointsPerWorkspace);
  for (const record of excess) {
    await deleteCheckpointSnapshot(deps.workspace, record);
    deps.store.deleteCheckpointRecord(record.id);
  }
  return excess.length;
}

/** The newest auto-checkpoint for a session — the Undo target — or null. */
export function latestAutoCheckpoint(
  store: ForgeStore,
  sessionId: string,
): CheckpointRecord | null {
  const rows = store.listCheckpoints({ sessionId, autoOnly: true });
  return rows[0] ?? null;
}

interface GitRunResult {
  stdout: string;
  exitCode: number;
  stderr: string;
}

function runGit(cwd: string, args: string[]): Promise<GitRunResult> {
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
        resolvePromise({ stdout: stdout ?? "", exitCode, stderr: stderr ?? "" });
      },
    );
  });
}

async function gitOrThrow(cwd: string, args: string[]): Promise<string> {
  const r = await runGit(cwd, args);
  if (r.exitCode !== 0) {
    throw new ForgeError(
      "GIT_ERROR",
      `git ${args[0] ?? ""} failed: ${r.stderr.slice(0, 500) || r.stdout.slice(0, 500)}`,
    );
  }
  return r.stdout;
}

/**
 * Restores the workspace to a checkpoint (the Undo operation). The
 * file SET becomes exactly the checkpoint's set, restricted — as
 * always — to the files the workspace lister can see: secret files and
 * excluded directories are never read, written, or deleted by a
 * restore, exactly as they are never included in a checkpoint.
 *
 * - git: each file's content is read from the checkpoint commit and
 *   written back; lister-visible files absent from the checkpoint are
 *   deleted. HEAD, the index, and the current branch are untouched.
 * - backup: files are copied back from .forgeagent/checkpoints/<id>/,
 *   verified against the manifest's file list; extra files deleted.
 *
 * Returns the number of files restored. This is a destructive write —
 * callers MUST have the user's explicit confirmation first (the Undo
 * button's confirmation card in the desktop UI).
 */
export async function restoreCheckpoint(
  workspace: Workspace,
  record: CheckpointRecord,
): Promise<{ filesRestored: number }> {
  const root = workspace.root;
  let snapshotFiles: string[];
  let readSnapshotFile: (rel: string) => Promise<Buffer>;

  if (record.kind === "git") {
    if (!record.ref) {
      throw new ForgeError("GIT_ERROR", `Checkpoint ${record.id} has no git ref to restore from.`);
    }
    const ref = record.ref;
    const tree = await gitOrThrow(root, ["ls-tree", "-r", "--name-only", ref]);
    snapshotFiles = tree.split("\n").filter((l) => l.length > 0);
    readSnapshotFile = (rel) =>
      // Buffer encoding: a checkpoint can contain binary files (the
      // lister lists them even though read_file refuses them), and a
      // string round-trip would corrupt their bytes.
      new Promise<Buffer>((resolvePromise, rejectPromise) => {
        execFile(
          "git",
          ["show", `${ref}:${rel}`],
          {
            cwd: root,
            timeout: LIMITS.gitTimeoutMs,
            maxBuffer: LIMITS.maxCheckpointBytes,
            encoding: "buffer",
          },
          (err, stdout) => {
            if (err) {
              rejectPromise(
                new ForgeError(
                  "GIT_ERROR",
                  `Could not read ${rel} from checkpoint ${record.id}: ${err.message.slice(0, 300)}`,
                ),
              );
              return;
            }
            resolvePromise(stdout as Buffer);
          },
        );
      });
  } else {
    if (!record.location) {
      throw new ForgeError(
        "WORKSPACE_ERROR",
        `Checkpoint ${record.id} has no backup location to restore from.`,
      );
    }
    const base = join(root, ...record.location.split("/"));
    let manifest: { files?: Array<{ path?: unknown }> };
    try {
      manifest = JSON.parse(await readFile(join(base, "manifest.json"), "utf8")) as {
        files?: Array<{ path?: unknown }>;
      };
    } catch {
      throw new ForgeError(
        "WORKSPACE_ERROR",
        `Backup checkpoint ${record.id} is missing or corrupt (no readable manifest.json). Nothing was restored.`,
      );
    }
    snapshotFiles = (manifest.files ?? [])
      .map((f) => f.path)
      .filter((p): p is string => typeof p === "string");
    readSnapshotFile = (rel) => readFile(join(base, "files", ...rel.split("/")));
  }

  const keep = new Set(snapshotFiles);
  // Delete lister-visible files the checkpoint does not contain (they
  // were created after the checkpoint). Secrets/excluded paths are not
  // listed, so they are never touched.
  const { entries } = await workspace.listFiles(".", LIMITS.maxListEntries);
  for (const entry of entries) {
    if (entry.type === "file" && !keep.has(entry.path)) {
      await rm(join(root, ...entry.path.split("/")), { force: true });
    }
  }
  let restored = 0;
  for (const rel of snapshotFiles) {
    const buf = await readSnapshotFile(rel);
    const target = join(root, ...rel.split("/"));
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, buf);
    restored++;
  }
  return { filesRestored: restored };
}
