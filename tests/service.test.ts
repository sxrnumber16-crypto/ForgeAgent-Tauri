import { describe, expect, test } from "bun:test";
import { ForgeService } from "../src/service/service.js";
import { ForgeStore } from "../src/storage/db.js";
import type { ForgeConfig } from "../src/shared/config.js";
import { makeTempWorkspace } from "./helpers.js";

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

describe("ForgeService runs", () => {
  test("steer + queue while a run is in flight; a bare second run is refused", async () => {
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
        if (calls === 2) return textResponse("first run done");
        return textResponse("queued run done");
      },
    });
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      const started = await service.runAgent({ task: "do the slow thing" });
      expect(started.runId).toBeTruthy();

      await new Promise((r) => setTimeout(r, 400));
      const steered = await service.runAgent({ task: "also check the readme", disposition: "steer" });
      expect(steered.steered).toBe(true);
      const queued = await service.runAgent({ task: "follow up task", disposition: "queue" });
      expect(queued.queued).toBe(true);
      let refusal: unknown;
      try {
        await service.runAgent({ task: "third" });
      } catch (err) {
        refusal = err;
      }
      expect(refusal).toBeInstanceOf(Error);
      expect((refusal as Error).message).toContain("already in progress");

      const dones = await waitFor(() => {
        const d = pushes.filter((p) => p.channel === "agent:done");
        return d.length >= 2 ? d : undefined;
      });
      expect(dones.length).toBe(2);
      const results = dones.map((d) => (d.payload as { result: { stopReason: string } }).result);
      expect(results.every((r) => r.stopReason === "final")).toBe(true);
      const sawSteering = pushes.some(
        (p) =>
          p.channel === "agent:event" &&
          (p.payload as { event: { type: string } }).event.type === "steering",
      );
      expect(sawSteering).toBe(true);
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });

  test("an install command pends on approval; denial reaches the model as a tool result", async () => {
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
          return toolCallResponse("run_command", { command: "npm", args: ["install", "left-pad"] });
        }
        return textResponse("understood, skipped the install");
      },
    });
    const pushes: Push[] = [];
    const { service, store } = makeService(stub.port!, pushes);
    const ws = await makeTempWorkspace();
    try {
      await service.openWorkspacePath({ path: ws.root });
      await service.runAgent({ task: "install left-pad" });
      const approvalPush = await waitFor(() =>
        pushes.find((p) => p.channel === "approval:request"),
      );
      const req = approvalPush.payload as { approvalId: string; tool: string; summary: string };
      expect(req.tool).toBe("run_command");
      expect(req.summary).toContain("npm install left-pad");

      service.respondApproval({ approvalId: req.approvalId, approved: false });
      const done = await waitFor(() => pushes.find((p) => p.channel === "agent:done"));
      const result = (done.payload as { result: { stopReason: string; toolCalls: { name: string; ok: boolean }[] } }).result;
      expect(result.stopReason).toBe("final");
      expect(result.toolCalls).toEqual([{ name: "run_command", ok: false }]);
      const audit = JSON.stringify(store.listAuditRecent(50));
      expect(audit).toContain("Denied");
    } finally {
      stub.stop(true);
      store.close();
      await ws.cleanup();
    }
  });
});
