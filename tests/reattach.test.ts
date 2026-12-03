import { describe, expect, test } from "bun:test";
import { startServer } from "../src/server/main.js";
import { ForgeStore } from "../src/storage/db.js";
import { makeTempWorkspace } from "./helpers.js";

/**
 * The v1.1 regression suite for the v1.0.1 failure the owner hit:
 * start a task, open Settings, come back — conversation gone, run
 * wedged on an approval nobody could answer. The scenario is replayed
 * at the HTTP level exactly as a client lives it: subscribe, start a
 * run that parks on an approval, DROP every subscriber (the view is
 * gone), then re-attach through the snapshot + replay RPCs and finish
 * the run. If any of status / pending-state / event-log / incremental
 * persistence regresses, this test fails.
 */

async function rpc(base: string, method: string, payload: unknown = {}, token?: string) {
  const res = await fetch(`${base}/api/rpc/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-forge-token": token } : {}),
    },
    body: JSON.stringify(payload),
  });
  return res.json() as Promise<{
    ok: boolean;
    data?: never;
    error?: { code: string; message: string };
  }>;
}

interface SseEvent {
  event: string;
  data: string;
}

/** Opens an SSE subscription and collects its events until cancelled. */
async function subscribe(base: string, token: string): Promise<{
  seen: SseEvent[];
  cancel: () => Promise<void>;
}> {
  const res = await fetch(`${base}/api/events?token=${token}`);
  expect(res.status).toBe(200);
  const reader = res.body!.getReader();
  const decoder = new TextDecoder();
  const seen: SseEvent[] = [];
  let buffer = "";
  const loop = (async () => {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let idx;
      while ((idx = buffer.indexOf("\n\n")) >= 0) {
        const block = buffer.slice(0, idx);
        buffer = buffer.slice(idx + 2);
        const ev = /^event: (.+)$/m.exec(block)?.[1];
        const data = /^data: (.+)$/m.exec(block)?.[1];
        if (ev && data) seen.push({ event: ev, data });
      }
    }
  })();
  // A reset at teardown (server stopping) must never surface as an
  // unhandled rejection; cancel() awaits the loop explicitly.
  void loop.catch(() => undefined);
  return {
    seen,
    cancel: async () => {
      await reader.cancel().catch(() => undefined);
      await loop.catch(() => undefined);
    },
  };
}

async function waitFor<T>(
  fn: () => T | undefined | null | Promise<T | undefined | null>,
  timeoutMs = 20000,
): Promise<T> {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v !== undefined && v !== null) return v;
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timed out");
    await new Promise((r) => setTimeout(r, 40));
  }
}

interface StatusData {
  sessionId: string | null;
  activeRun: { runId: string; sessionId: string; startedAt: string } | null;
  pendingApproval: { approvalId: string; tool: string; summary: string } | null;
  pendingQuestion: unknown;
  plan: unknown[];
  eventSeq: number;
}

describe("session event log (store level)", () => {
  test("append/list/latest with monotonic seq and sinceSeq filtering", () => {
    const store = new ForgeStore(":memory:");
    try {
      const s1 = store.createSession("/tmp/ws", "t");
      const a = store.appendSessionEvent(s1, "r1", "agent:event", { n: 1 });
      const b = store.appendSessionEvent(s1, "r1", "approval:request", { n: 2 });
      const c = store.appendSessionEvent(s1, "r1", "agent:done", { n: 3 });
      expect(a).toBeLessThan(b);
      expect(b).toBeLessThan(c);
      expect(store.latestSessionEventSeq(s1)).toBe(c);
      const all = store.listSessionEvents(s1, 0);
      expect(all.map((e) => e.channel)).toEqual([
        "agent:event",
        "approval:request",
        "agent:done",
      ]);
      expect(all[1]!.payload).toEqual({ n: 2 });
      const after = store.listSessionEvents(s1, b);
      expect(after.map((e) => e.seq)).toEqual([c]);
      // A different session sees none of it.
      const s2 = store.createSession("/tmp/ws2", "t");
      expect(store.listSessionEvents(s2, 0)).toEqual([]);
      expect(store.latestSessionEventSeq(s2)).toBe(0);
    } finally {
      store.close();
    }
  });
});

describe("re-attach after the view goes away (the v1.0.1 bug)", () => {
  test(
    "run parked on approval survives losing every subscriber; status + replay finish it",
    async () => {
      let calls = 0;
      const stub = Bun.serve({
        port: 0,
        async fetch(req) {
          if (new URL(req.url).pathname !== "/v1/chat/completions") {
            return new Response("nope", { status: 404 });
          }
          await req.json();
          calls++;
          if (calls % 2 === 1) {
            // Odd completions ask to run a command that references a
            // path outside the workspace -> approval required.
            return Response.json({
              choices: [
                {
                  finish_reason: "tool_calls",
                  message: {
                    content: null,
                    tool_calls: [
                      {
                        id: "call_outside",
                        function: {
                          name: "run_command",
                          arguments: JSON.stringify({
                            command: "node",
                            args: ["-e", "console.log('outside-ok')", "/etc/hostname"],
                          }),
                        },
                      },
                    ],
                  },
                },
              ],
              usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
            });
          }
          return Response.json({
            choices: [
              { finish_reason: "stop", message: { content: "reattach final answer" } },
            ],
            usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
          });
        },
      });
      process.env["FORGEAGENT_PROVIDER_URL"] = `http://127.0.0.1:${stub.port}/v1`;
      process.env["FORGEAGENT_MODEL"] = "stub-model";
      const ws = await makeTempWorkspace({ "x.txt": "x" });
      const server = await startServer({
        port: 0,
        dbPath: `${ws.root}/reattach-test.sqlite`,
        token: "tok123",
      });
      const status = async () =>
        (await rpc(server.url, "agent:status", {}, "tok123")).data as unknown as StatusData;
      try {
        const opened = await rpc(server.url, "workspace:openPath", { path: ws.root }, "tok123");
        expect(opened.ok).toBe(true);

        // Client 1: subscribe, start the run, watch it park on approval.
        const sub1 = await subscribe(server.url, "tok123");
        const run = await rpc(server.url, "agent:run", { task: "read the hostname file" }, "tok123");
        expect(run.ok).toBe(true);
        const parked = await waitFor(async () => {
          const s = await status();
          return s.pendingApproval ? s : undefined;
        });
        const approvalId = parked.pendingApproval!.approvalId;
        expect(parked.activeRun).not.toBeNull();
        expect(
          sub1.seen.some(
            (e) =>
              e.event === "approval:request" &&
              (JSON.parse(e.data) as { approvalId: string }).approvalId === approvalId,
          ),
        ).toBe(true);

        // THE BUG SCENARIO: the view goes away (Settings opened, the
        // component unmounted, every SSE subscriber dropped).
        await sub1.cancel();
        await new Promise((r) => setTimeout(r, 300));

        // The run is NOT dead and NOT lost: it is still parked, and the
        // pending approval is queryable state.
        const after = await status();
        expect(after.activeRun).not.toBeNull();
        expect(after.activeRun!.runId).toBe(parked.activeRun!.runId);
        expect(after.pendingApproval?.approvalId).toBe(approvalId);

        // The transcript was persisted INCREMENTALLY: the user message
        // is already in the store while the run is still blocked.
        const midMsgs = (await rpc(server.url, "sessions:messages", {}, "tok123")).data as unknown as {
          hasMessages: boolean;
          messages: Array<{ role: string; content: string }>;
          lastEventSeq: number;
        };
        expect(midMsgs.hasMessages).toBe(true);
        expect(midMsgs.messages.some((m) => m.role === "user" && m.content.includes("read the hostname file"))).toBe(true);

        // No completion has been logged yet — the run is blocked, not done.
        const midEvents = (await rpc(server.url, "sessions:events", { sinceSeq: 0 }, "tok123")).data as unknown as {
          events: Array<{ seq: number; channel: string; payload: never }>;
          latestSeq: number;
        };
        expect(midEvents.events.some((e) => e.channel === "approval:request")).toBe(true);
        expect(midEvents.events.some((e) => e.channel === "agent:done")).toBe(false);

        // Answer the approval through the plain RPC (as a re-attached
        // client would) and let the run finish.
        const answered = await rpc(
          server.url,
          "approval:respond",
          { approvalId, approved: true },
          "tok123",
        );
        expect(answered.ok).toBe(true);
        const finished = await waitFor(async () => {
          const s = await status();
          return s.activeRun === null ? s : undefined;
        });
        expect(finished.pendingApproval).toBeNull();

        // Replay tells the whole story, in order, with increasing seq.
        const replay = (await rpc(server.url, "sessions:events", { sinceSeq: 0 }, "tok123")).data as unknown as {
          events: Array<{ seq: number; channel: string; payload: { approvalId?: string; event?: { type: string; name?: string } } }>;
          latestSeq: number;
        };
        const channels = replay.events.map((e) => e.channel);
        const askIdx = channels.indexOf("approval:request");
        const resIdx = channels.indexOf("approval:resolved");
        const doneIdx = channels.indexOf("agent:done");
        expect(askIdx).toBeGreaterThanOrEqual(0);
        expect(resIdx).toBeGreaterThan(askIdx);
        expect(doneIdx).toBeGreaterThan(resIdx);
        expect(
          replay.events.some(
            (e) =>
              e.channel === "agent:event" &&
              e.payload.event?.type === "tool_call" &&
              e.payload.event?.name === "run_command",
          ),
        ).toBe(true);
        for (let i = 1; i < replay.events.length; i++) {
          expect(replay.events[i]!.seq).toBeGreaterThan(replay.events[i - 1]!.seq);
        }
        // sinceSeq filtering: replaying from the ask excludes the ask.
        const askSeq = replay.events[askIdx]!.seq;
        const tail = (await rpc(server.url, "sessions:events", { sinceSeq: askSeq }, "tok123")).data as unknown as {
          events: Array<{ seq: number }>;
        };
        expect(tail.events.every((e) => e.seq > askSeq)).toBe(true);
        expect(tail.events.length).toBeGreaterThan(0);

        // The finished transcript includes the tool row (resume fidelity).
        const finalMsgs = (await rpc(server.url, "sessions:messages", {}, "tok123")).data as unknown as {
          messages: Array<{ role: string; content: string; name?: string }>;
          lastEventSeq: number;
        };
        expect(
          finalMsgs.messages.some((m) => m.role === "tool" && m.name === "run_command"),
        ).toBe(true);
        expect(
          finalMsgs.messages.some(
            (m) => m.role === "assistant" && m.content.includes("reattach final answer"),
          ),
        ).toBe(true);
        expect(finalMsgs.lastEventSeq).toBeGreaterThan(0);

        // Re-delivery: park a second run on approval, then connect a
        // FRESH subscriber — the pending request is pushed to it
        // immediately, without it asking.
        const run2 = await rpc(server.url, "agent:run", { task: "again please" }, "tok123");
        expect(run2.ok).toBe(true);
        const parked2 = await waitFor(async () => {
          const s = await status();
          return s.pendingApproval ? s : undefined;
        });
        const sub2 = await subscribe(server.url, "tok123");
        const redelivered = await waitFor(() =>
          sub2.seen.find(
            (e) =>
              e.event === "approval:request" &&
              (JSON.parse(e.data) as { approvalId: string }).approvalId ===
                parked2.pendingApproval!.approvalId,
          ),
        );
        expect(redelivered).toBeTruthy();
        await sub2.cancel();
        // Deny run 2's approval so the suite leaves nothing parked.
        await rpc(
          server.url,
          "approval:respond",
          { approvalId: parked2.pendingApproval!.approvalId, approved: false },
          "tok123",
        );
        await waitFor(async () => {
          const s = await status();
          return s.activeRun === null ? s : undefined;
        });
      } finally {
        server.stop();
        stub.stop(true);
        await ws.cleanup();
        delete process.env["FORGEAGENT_PROVIDER_URL"];
        delete process.env["FORGEAGENT_MODEL"];
      }
    },
    90_000,
  );
});
