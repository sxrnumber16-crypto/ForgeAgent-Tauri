import { describe, expect, test } from "bun:test";
import { ForgeService } from "../src/service/service.js";
import { ForgeStore } from "../src/storage/db.js";
import type { ForgeConfig } from "../src/shared/config.js";
import { makeTempWorkspace } from "./helpers.js";

/**
 * Plan→Build handover (the OpenCode mode contract): a Plan-mode run
 * that finishes with a plan must ASK — through the question broker —
 * whether to switch to Build and execute it. Approve flips the
 * session mode and auto-starts a build run seeded with the plan;
 * decline/cancel leaves everything untouched in Plan mode. Before
 * this, a finished plan-mode run simply stopped: the user had to
 * switch modes by hand and re-prompt.
 */

interface Push {
  channel: string;
  payload: never;
}

const APPROVE = "Switch to Build & execute plan";
const DECLINE = "Stay in Plan mode";
const PLAN_ITEMS = [
  { text: "Inspect the project layout", status: "done" },
  { text: "Create the portfolio page", status: "pending" },
] as const;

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

function makeService(stubPort: number, pushes: Push[]): { service: ForgeService; store: ForgeStore } {
  const store = new ForgeStore(":memory:");
  const config: ForgeConfig = {
    provider: { baseUrl: `http://127.0.0.1:${stubPort}/v1`, model: "stub-model", timeoutMs: 30000 },
    dbPath: ":memory:",
    maxAgentIterations: 25,
  };
  const service = new ForgeService({
    store,
    baseConfig: config,
    emit: (channel, payload) => pushes.push({ channel, payload: payload as never }),
  });
  return { service, store };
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

function dones(pushes: Push[]): Push[] {
  return pushes.filter((p) => p.channel === "agent:done");
}
function handoverQuestion(pushes: Push[]): { questionId: string; question: string; options?: string[] } | undefined {
  const q = pushes.find((p) => p.channel === "question:request");
  return q?.payload as { questionId: string; question: string; options?: string[] } | undefined;
}

/** A stub whose first two calls are a complete plan-mode run:
 * update_plan, then the plan as final text. Later calls are the
 * test's own script. */
function planRunStub(extra: (call: number, body: { messages: Array<{ role: string; content?: string | null }> }) => Response | undefined) {
  let calls = 0;
  const requests: Array<{ messages: Array<{ role: string; content?: string | null }> }> = [];
  const stub = Bun.serve({
    port: 0,
    async fetch(req) {
      if (new URL(req.url).pathname !== "/v1/chat/completions") {
        return new Response("nope", { status: 404 });
      }
      const body = (await req.json()) as { messages: Array<{ role: string; content?: string | null }> };
      requests.push(body);
      calls++;
      if (calls === 1) return toolCallResponse("update_plan", { items: PLAN_ITEMS });
      if (calls === 2) return textResponse("Here is the plan — see the checklist.");
      const r = extra(calls, body);
      return r ?? textResponse("extra call");
    },
  });
  return { stub, requests, callCount: () => calls };
}

describe("Plan→Build handover", () => {
  test("approve: mode flips to Build and a seeded run executes the plan, ticking the checklist", async () => {
    const { stub, requests, callCount } = planRunStub((call) => {
      if (call === 3) {
        // The seeded build run ticks both items off, then reports.
        return toolCallResponse("update_plan", {
          items: PLAN_ITEMS.map((i) => ({ ...i, status: "done" })),
        });
      }
      if (call === 4) return textResponse("Executed the plan.");
      return undefined;
    });
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "plan my portfolio page", mode: "plan" });

      // The plan-mode run finished; the handover question was raised
      // through the broker and is queryable pending state.
      const q = await waitFor(() => handoverQuestion(pushes));
      expect(q.question).toContain("Switch to Build mode");
      expect(q.options).toEqual([APPROVE, DECLINE]);
      expect(service.agentStatus().pendingQuestion?.questionId).toBe(q.questionId);
      expect(service.agentStatus().mode).toBe("plan");
      expect(service.agentStatus().plan).toEqual(PLAN_ITEMS.map((i) => ({ ...i })));

      // Approve: no re-prompting — the build run starts on its own.
      const accepted = await service.respondQuestion({ questionId: q.questionId, answer: APPROVE });
      expect(accepted.accepted).toBe(true);
      await waitFor(() => (dones(pushes).length >= 2 ? true : undefined));

      expect(callCount()).toBe(4);
      // The build run was seeded with the approved plan as its task.
      const seeded = requests[2]?.messages.filter((m) => m.role === "user").pop();
      expect(seeded?.content).toContain("Execute the plan we just made in Plan mode");
      expect(seeded?.content).toContain("Create the portfolio page");
      // Mode flipped and persisted; the plan carried over and was
      // ticked off by the executing run.
      expect(service.getMode().mode).toBe("build");
      expect(service.agentStatus().mode).toBe("build");
      expect(service.agentStatus().plan.every((i) => i.status === "done")).toBe(true);
      const results = dones(pushes).map(
        (d) => (d.payload as { result: { stopReason: string; mode?: string } }).result,
      );
      expect(results[0]?.mode).toBe("plan");
      expect(results[1]?.mode).toBe("build");
      expect(results.every((r) => r.stopReason === "final")).toBe(true);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("decline: stays in Plan mode, nothing executes, the plan remains", async () => {
    const { stub, callCount } = planRunStub(() => undefined);
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "plan it", mode: "plan" });
      const q = await waitFor(() => handoverQuestion(pushes));
      await service.respondQuestion({ questionId: q.questionId, answer: DECLINE });
      await new Promise((r) => setTimeout(r, 400));
      expect(callCount()).toBe(2);
      expect(dones(pushes).length).toBe(1);
      expect(service.getMode().mode).toBe("plan");
      expect(service.agentStatus().plan).toEqual(PLAN_ITEMS.map((i) => ({ ...i })));
      expect(service.agentStatus().pendingQuestion).toBeNull();
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("cancel (Skip): same as decline — Plan mode, no execution", async () => {
    const { stub, callCount } = planRunStub(() => undefined);
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "plan it", mode: "plan" });
      const q = await waitFor(() => handoverQuestion(pushes));
      await service.respondQuestion({ questionId: q.questionId, answer: null });
      await new Promise((r) => setTimeout(r, 400));
      expect(callCount()).toBe(2);
      expect(dones(pushes).length).toBe(1);
      expect(service.getMode().mode).toBe("plan");
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("a plan-mode run that produces NO plan raises no handover question", async () => {
    let calls = 0;
    const stub = Bun.serve({
      port: 0,
      async fetch(req) {
        if (new URL(req.url).pathname !== "/v1/chat/completions") {
          return new Response("nope", { status: 404 });
        }
        await req.json();
        calls++;
        return textResponse("I looked around; nothing worth planning.");
      },
    });
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "look around", mode: "plan" });
      await waitFor(() => (dones(pushes).length >= 1 ? true : undefined));
      await new Promise((r) => setTimeout(r, 300));
      expect(calls).toBe(1);
      expect(handoverQuestion(pushes)).toBeUndefined();
      expect(service.agentStatus().pendingQuestion).toBeNull();
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("a manual mode switch cancels a pending handover — it never fires afterwards", async () => {
    const { stub, callCount } = planRunStub(() => undefined);
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "plan it", mode: "plan" });
      const q = await waitFor(() => handoverQuestion(pushes));
      // The user switches modes by hand: the offer goes stale.
      service.setMode({ mode: "build" });
      expect(service.agentStatus().pendingQuestion).toBeNull();
      // A late answer to the dead question is refused and starts nothing.
      const res = await service.respondQuestion({ questionId: q.questionId, answer: APPROVE });
      expect(res.accepted).toBe(false);
      await new Promise((r) => setTimeout(r, 400));
      expect(callCount()).toBe(2);
      expect(dones(pushes).length).toBe(1);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("plan state is live DURING a build run, not only at run end", async () => {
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
          return toolCallResponse("update_plan", {
            items: [
              { text: "Step one", status: "in_progress" },
              { text: "Step two", status: "pending" },
            ],
          });
        }
        if (calls === 2) {
          return toolCallResponse("run_command", {
            command: "node",
            args: ["-e", "setTimeout(()=>{},1500)"],
          });
        }
        return textResponse("all done");
      },
    });
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "two-step job", mode: "build" });
      // While the slow command is still executing, the status snapshot
      // already carries the checklist the first step set.
      const midPlan = await waitFor(() => {
        const p = service.agentStatus().plan;
        return p.length === 2 ? p : undefined;
      });
      expect(midPlan[0]).toEqual({ text: "Step one", status: "in_progress" });
      expect(dones(pushes).length).toBe(0);
      await waitFor(() => (dones(pushes).length >= 1 ? true : undefined));
      // And the event stream carried the plan update before the done.
      const planPushIdx = pushes.findIndex(
        (p) =>
          p.channel === "agent:event" &&
          (p.payload as { event: { type: string; name?: string } }).event.type === "tool_result" &&
          (p.payload as { event: { name?: string } }).event.name === "update_plan",
      );
      const doneIdx = pushes.findIndex((p) => p.channel === "agent:done");
      expect(planPushIdx).toBeGreaterThanOrEqual(0);
      expect(planPushIdx).toBeLessThan(doneIdx);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });
});
