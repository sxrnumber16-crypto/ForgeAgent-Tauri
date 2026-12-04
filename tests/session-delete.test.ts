import { describe, expect, test } from "bun:test";
import { ForgeService } from "../src/service/service.js";
import { ForgeStore } from "../src/storage/db.js";
import type { ForgeConfig } from "../src/shared/config.js";
import { makeTempWorkspace } from "./helpers.js";

/**
 * Session deletion (owner report: extra sessions pile up with no way
 * to remove them). sessions:delete removes the record permanently;
 * deleting the LIVE session stops its run first, and the deleted
 * run's transcript must not leak into the fresh successor session.
 */

interface Push {
  channel: string;
  payload: never;
}

function toolCallResponse(name: string, args: unknown, id = "c1"): Response {
  return Response.json({
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          content: null,
          tool_calls: [{ id, function: { name, arguments: JSON.stringify(args) } }],
        },
      },
    ],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}
function textResponse(text: string): Response {
  return Response.json({
    choices: [{ finish_reason: "stop", message: { content: text } }],
    usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
  });
}

async function waitFor<T>(fn: () => T | undefined, timeoutMs = 30000): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = fn();
    if (v !== undefined) return v;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 25));
  }
}

describe("sessions:delete", () => {
  test("deleting a non-live session removes it and its transcript; the live session is untouched", async () => {
    let calls = 0;
    const stub = Bun.serve({
      port: 0,
      async fetch(req) {
        if (new URL(req.url).pathname !== "/v1/chat/completions") {
          return new Response("nope", { status: 404 });
        }
        await req.json();
        calls++;
        return textResponse(`answer ${calls}`);
      },
    });
    const pushes: Push[] = [];
    const store = new ForgeStore(":memory:");
    const config: ForgeConfig = {
      provider: { baseUrl: `http://127.0.0.1:${stub.port}/v1`, model: "stub-model", timeoutMs: 30000 },
      dbPath: ":memory:",
      maxAgentIterations: 25,
    };
    const service = new ForgeService({
      store,
      baseConfig: config,
      emit: (channel, payload) => pushes.push({ channel, payload: payload as never }),
    });
    const ws = await makeTempWorkspace();
    try {
      const info = await service.openWorkspacePath({ path: ws.root });
      const sessionA = info.sessionId as string;
      // Give A a stored transcript.
      await service.runAgent({ task: "hello from A" });
      await waitFor(() =>
        pushes.some((p) => p.channel === "agent:done") ? true : undefined,
      );
      expect(store.loadSessionMessages(sessionA)).not.toBeNull();
      // B becomes the live session.
      const { sessionId: sessionB } = await service.newSession();
      expect(sessionB).not.toBe(sessionA);

      const res = await service.deleteSession({ id: sessionA });
      expect(res).toMatchObject({ deleted: true, wasLive: false, stoppedRun: false, sessionId: sessionB });
      expect(store.getSession(sessionA)).toBeNull();
      expect(store.loadSessionMessages(sessionA)).toBeNull();
      expect(store.listSessions().map((s) => s.id)).not.toContain(sessionA);
      expect(service.agentStatus().sessionId).toBe(sessionB);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("deleting the LIVE session stops its run first, and the dead run's transcript does not leak into the successor session", async () => {
    let calls = 0;
    const stub = Bun.serve({
      port: 0,
      async fetch(req) {
        if (new URL(req.url).pathname !== "/v1/chat/completions") {
          return new Response("nope", { status: 404 });
        }
        await req.json();
        calls++;
        if (calls === 1) {
          return toolCallResponse("run_command", {
            command: "node",
            args: ["-e", "setTimeout(()=>{},2000)"],
          });
        }
        return textResponse("post-abort text");
      },
    });
    const pushes: Push[] = [];
    const store = new ForgeStore(":memory:");
    const config: ForgeConfig = {
      provider: { baseUrl: `http://127.0.0.1:${stub.port}/v1`, model: "stub-model", timeoutMs: 30000 },
      dbPath: ":memory:",
      maxAgentIterations: 25,
    };
    const service = new ForgeService({
      store,
      baseConfig: config,
      emit: (channel, payload) => pushes.push({ channel, payload: payload as never }),
    });
    const ws = await makeTempWorkspace();
    try {
      const info = await service.openWorkspacePath({ path: ws.root });
      const live = info.sessionId as string;
      await service.runAgent({ task: "slow job" });
      await waitFor(() =>
        service.agentStatus().activeRun ? true : undefined,
      );

      const res = await service.deleteSession({ id: live });
      expect(res.wasLive).toBe(true);
      expect(res.stoppedRun).toBe(true);
      expect(res.sessionId).toBeTruthy();
      expect(res.sessionId).not.toBe(live);
      expect(store.getSession(live)).toBeNull();
      expect(service.agentStatus().sessionId).toBe(res.sessionId);

      // The aborted run still reports its end…
      const done = await waitFor(() => {
        const d = pushes.find((p) => p.channel === "agent:done");
        return d?.payload as { result: { stopReason: string } } | undefined;
      });
      expect(done.result.stopReason).toBe("aborted");
      // …but its transcript was NOT written into the successor session.
      expect(store.loadSessionMessages(res.sessionId as string)).toBeNull();
      expect(store.listSessionEvents(live).length).toBe(0);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("deleting an unknown session is a typed NOT_FOUND", async () => {
    const store = new ForgeStore(":memory:");
    const config: ForgeConfig = {
      provider: { baseUrl: "http://127.0.0.1:9/v1", model: "stub-model", timeoutMs: 30000 },
      dbPath: ":memory:",
      maxAgentIterations: 25,
    };
    const service = new ForgeService({ store, baseConfig: config });
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      let err: unknown;
      try {
        await service.deleteSession({ id: "no-such-session" });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(Error);
      expect((err as { code?: string }).code).toBe("NOT_FOUND");
    } finally {
      store.close();
      await ws.cleanup();
    }
  });
});
