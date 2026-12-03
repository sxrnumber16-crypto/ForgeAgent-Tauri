import { describe, expect, test } from "bun:test";
import { ForgeStore } from "../src/storage/db.js";
import { makeTempWorkspace } from "./helpers.js";

describe("ForgeStore (bun:sqlite)", () => {
  test("session + message round-trip", () => {
    const store = new ForgeStore(":memory:");
    try {
      const id = store.createSession("/tmp/proj", "first session");
      const sessions = store.listSessions();
      expect(sessions.length).toBe(1);
      expect(sessions[0]?.id).toBe(id);
      expect(store.hasSessionMessages(id)).toBe(false);

      store.saveSessionMessages(id, [
        { role: "user", content: "hello" },
        { role: "assistant", content: "hi there" },
        { role: "tool", content: "result", name: "read_file" },
      ]);
      expect(store.hasSessionMessages(id)).toBe(true);
      const loaded = store.loadSessionMessages(id);
      expect(loaded?.length).toBe(3);
      expect(loaded?.[1]?.content).toBe("hi there");
      expect(loaded?.[2]?.name).toBe("read_file");
    } finally {
      store.close();
    }
  });

  test("audit events are recorded and listed newest-first", () => {
    const store = new ForgeStore(":memory:");
    try {
      const id = store.createSession("/tmp/proj");
      store.recordAudit({ sessionId: id, kind: "tool_call", tool: "read_file", summary: "read a", ok: true, detail: null });
      store.recordAudit({ sessionId: id, kind: "approval", tool: "run_command", summary: "approved", ok: true, detail: null });
      const recent = store.listAuditRecent(10);
      // createSession itself records a "session started" audit event.
      expect(recent.length).toBe(3);
      expect(recent[0]?.tool).toBe("run_command");
      expect(store.listAudit(id).length).toBe(3);
    } finally {
      store.close();
    }
  });

  test("settings round-trip and clearHistory counts", () => {
    const store = new ForgeStore(":memory:");
    try {
      expect(store.getSetting("ui.theme")).toBeNull();
      store.setSetting("ui.theme", "light");
      expect(store.getSetting("ui.theme")).toBe("light");
      const id = store.createSession("/tmp/p");
      store.recordAudit({ sessionId: id, kind: "session", tool: "", summary: "started", ok: true, detail: null });
      const cleared = store.clearHistory();
      expect(cleared.sessions).toBe(1);
      // The explicit event plus createSession's own "session started" event.
      expect(cleared.auditEvents).toBe(2);
      expect(store.listSessions().length).toBe(0);
      // Settings survive a history clear.
      expect(store.getSetting("ui.theme")).toBe("light");
    } finally {
      store.close();
    }
  });

  test("persists to a real file across reopen", async () => {
    const ws = await makeTempWorkspace();
    try {
      const path = `${ws.root}/test.sqlite`;
      const a = new ForgeStore(path);
      const id = a.createSession("/tmp/x", "persisted");
      a.setSetting("provider.model", "stub-model");
      a.close();
      const b = new ForgeStore(path);
      try {
        expect(b.getSession(id)?.title).toBe("persisted");
        expect(b.getSetting("provider.model")).toBe("stub-model");
      } finally {
        b.close();
      }
    } finally {
      await ws.cleanup();
    }
  });
});
