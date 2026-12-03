import { describe, expect, test } from "bun:test";
import { execFile } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  createAutoCheckpoint,
  latestAutoCheckpoint,
  restoreCheckpoint,
} from "../src/agent-core/checkpoints.js";
import { ForgeStore } from "../src/storage/db.js";
import { Workspace } from "../src/workspace/workspace.js";
import { makeTempWorkspace } from "./helpers.js";

const exec = promisify(execFile);

async function gitInit(root: string): Promise<void> {
  await exec("git", ["init", "-q"], { cwd: root });
  await exec("git", ["config", "user.email", "t@local"], { cwd: root });
  await exec("git", ["config", "user.name", "T"], { cwd: root });
  await exec("git", ["add", "-A"], { cwd: root });
  await exec("git", ["commit", "-qm", "init"], { cwd: root });
}

describe("checkpoints + undo", () => {
  test("git workspace: checkpoint then restore undoes edits and deletes new files", async () => {
    const ws = await makeTempWorkspace({ "a.txt": "original\n" });
    const store = new ForgeStore(":memory:");
    try {
      await gitInit(ws.root);
      const workspace = await Workspace.open(ws.root);
      const sessionId = store.createSession(ws.root, "ckpt");
      const record = await createAutoCheckpoint({ workspace, store, sessionId }, 1);
      expect(record.kind).toBe("git");
      expect(record.label).toBe(`auto/${sessionId}/1`);
      expect(latestAutoCheckpoint(store, sessionId)?.id).toBe(record.id);

      await writeFile(join(ws.root, "a.txt"), "changed\n");
      await writeFile(join(ws.root, "b.txt"), "brand new\n");

      const res = await restoreCheckpoint(workspace, record);
      expect(res.filesRestored).toBeGreaterThanOrEqual(1);
      expect(await readFile(join(ws.root, "a.txt"), "utf8")).toBe("original\n");
      // b.txt was created after the checkpoint: the restore removes it.
      await expect(readFile(join(ws.root, "b.txt"), "utf8")).rejects.toThrow();
    } finally {
      store.close();
      await ws.cleanup();
    }
  });

  test("non-git workspace: backup checkpoint restores contents", async () => {
    const ws = await makeTempWorkspace({ "doc.md": "v1\n" });
    const store = new ForgeStore(":memory:");
    try {
      const workspace = await Workspace.open(ws.root);
      const sessionId = store.createSession(ws.root, "ckpt2");
      const record = await createAutoCheckpoint({ workspace, store, sessionId }, 1);
      expect(record.kind).toBe("backup");
      await writeFile(join(ws.root, "doc.md"), "v2\n");
      await restoreCheckpoint(workspace, record);
      expect(await readFile(join(ws.root, "doc.md"), "utf8")).toBe("v1\n");
    } finally {
      store.close();
      await ws.cleanup();
    }
  });
});
