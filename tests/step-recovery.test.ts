import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Agent, type AgentEvent } from "../src/agent-core/agent.js";
import { ForgeError } from "../src/shared/errors.js";
import type {
  CompletionRequest,
  CompletionResponse,
  ConnectionReport,
  ModelProvider,
} from "../src/providers/types.js";
import { makeContext, makeTempWorkspace } from "./helpers.js";

/**
 * Mid-stream step recovery (owner's real run, 2026-12-05): the
 * OpenRouter stream timed out AFTER partial text had streamed, and the
 * whole run died as provider_error even though every prior step had
 * succeeded. The provider layer cannot retry past the first delta (it
 * must never re-emit text the user saw), so the agent loop re-issues
 * the STEP: the failed attempt never touched the message list, so the
 * retry request is identical and nothing is duplicated.
 */

interface StreamOutcome {
  /** Text deltas emitted before the attempt resolves or fails. */
  emit?: string[];
  /** When set, the attempt throws this after emitting. */
  error?: ForgeError;
  /** The assembled response when the attempt succeeds. */
  response?: CompletionResponse;
}

/** A streaming provider scripted per call number; requests are frozen. */
class ScriptedStreamProvider implements ModelProvider {
  readonly id = "scripted-stream";
  readonly isLocal = true;
  readonly requests: CompletionRequest[] = [];
  constructor(private handler: (req: CompletionRequest, callNo: number) => StreamOutcome) {}
  async testConnection(): Promise<ConnectionReport> {
    return {
      ok: true,
      providerId: this.id,
      isLocal: true,
      baseUrl: "mock://local",
      model: "scripted-stream",
      toolCalling: "supported",
      warnings: [],
      latencyMs: 0,
    };
  }
  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    return this.completeStreaming(req, undefined, () => {});
  }
  async completeStreaming(
    req: CompletionRequest,
    _signal: AbortSignal | undefined,
    onTextDelta: (delta: string) => void,
  ): Promise<CompletionResponse> {
    const frozen = JSON.parse(JSON.stringify(req)) as CompletionRequest;
    this.requests.push(frozen);
    const outcome = this.handler(frozen, this.requests.length);
    for (const d of outcome.emit ?? []) onTextDelta(d);
    if (outcome.error) throw outcome.error;
    return outcome.response ?? { text: "scripted-stream: unscripted call", toolCalls: [] };
  }
}

const fastRecovery = { baseDelayMs: 1, maxDelayMs: 2, sleep: async () => {} };
const timeoutError = () =>
  new ForgeError("PROVIDER_UNREACHABLE", "Streaming response failed: The operation timed out.");

describe("mid-stream step recovery", () => {
  test("a stream that drops mid-response is retried as a step; the run completes and no partial text is persisted", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new ScriptedStreamProvider((req, callNo) => {
        if (callNo === 1) {
          // Step 1, attempt 1: partial text streams, then the
          // connection dies — the failure shape from Salman's run.
          return { emit: ["Creating the file", " now…"], error: timeoutError() };
        }
        if (callNo === 2) {
          // Step 1, recovery attempt: the model asks to create the file.
          return {
            response: {
              text: null,
              toolCalls: [
                {
                  id: "c1",
                  name: "propose_file_edit",
                  arguments: { path: "hello.txt", newContent: "hello\n" },
                },
              ],
            },
          };
        }
        if (callNo === 3) {
          // Step 2: apply the proposal created in step 1.
          const toolMsg = [...req.messages]
            .reverse()
            .find((m) => m.role === "tool" && m.name === "propose_file_edit");
          const parsed = JSON.parse(toolMsg?.content ?? "{}") as {
            data?: { proposalId?: string };
          };
          return {
            response: {
              text: null,
              toolCalls: [
                {
                  id: "c2",
                  name: "apply_file_edit",
                  arguments: { proposalId: parsed.data?.proposalId },
                },
              ],
            },
          };
        }
        return {
          emit: ["Done — "],
          response: { text: "Done — hello.txt created.", toolCalls: [] },
        };
      });
      const events: AgentEvent[] = [];
      const snapshots: string[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("create hello.txt", {
        onEvent: (e) => events.push(e),
        onStep: (messages) => snapshots.push(JSON.stringify(messages)),
        stepRetryPolicy: fastRecovery,
      });

      expect(result.stopReason).toBe("final");
      expect(result.finalText).toBe("Done — hello.txt created.");
      // The step's file work still happened, in the selected workspace.
      expect(existsSync(join(ws.root, "hello.txt"))).toBe(true);
      expect(readFileSync(join(ws.root, "hello.txt"), "utf8")).toBe("hello\n");
      expect(result.toolCalls).toEqual([
        { name: "propose_file_edit", ok: true },
        { name: "apply_file_edit", ok: true },
      ]);
      // Exactly one recovery notice was surfaced.
      expect(events.filter((e) => e.type === "step_retry").length).toBe(1);
      // The retry re-issued the step with the conversation EXACTLY as
      // it stood before the failed attempt.
      expect(provider.requests.length).toBe(4);
      expect(JSON.stringify(provider.requests[1]?.messages)).toBe(
        JSON.stringify(provider.requests[0]?.messages),
      );
      // The partial text of the failed attempt is nowhere: not in the
      // final transcript and not in any incremental persistence
      // snapshot taken while the run was live.
      for (const m of result.messages) {
        expect(m.content).not.toContain("Creating the file");
      }
      for (const snap of snapshots) {
        expect(snap).not.toContain("Creating the file");
      }
      // The successful final answer appears exactly once.
      const finals = result.messages.filter(
        (m) => m.role === "assistant" && m.content.includes("hello.txt created"),
      );
      expect(finals.length).toBe(1);
    } finally {
      await ws.cleanup();
    }
  });

  test("recovery is capped: a step whose stream keeps dropping ends the run as provider_error", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new ScriptedStreamProvider(() => ({
        emit: ["Half a sentence"],
        error: timeoutError(),
      }));
      const events: AgentEvent[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go", {
        onEvent: (e) => events.push(e),
        stepRetryPolicy: fastRecovery,
      });
      expect(result.stopReason).toBe("provider_error");
      // 1 initial attempt + 2 recovery attempts, then it gives up.
      expect(provider.requests.length).toBe(3);
      expect(events.filter((e) => e.type === "step_retry").length).toBe(2);
      expect(events.some((e) => e.type === "provider_error")).toBe(true);
      for (const m of result.messages) {
        expect(m.content).not.toContain("Half a sentence");
      }
    } finally {
      await ws.cleanup();
    }
  });

  test("a non-retryable error after partial text is NOT recovered", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new ScriptedStreamProvider(() => ({
        emit: ["partial"],
        error: new ForgeError("PROVIDER_ERROR", "unauthorized", { status: 401 }),
      }));
      const events: AgentEvent[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go", {
        onEvent: (e) => events.push(e),
        stepRetryPolicy: fastRecovery,
      });
      expect(result.stopReason).toBe("provider_error");
      expect(provider.requests.length).toBe(1);
      expect(events.some((e) => e.type === "step_retry")).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });

  test("a retryable failure with NO streamed text is left to the provider layer (no step recovery)", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new ScriptedStreamProvider(() => ({ error: timeoutError() }));
      const events: AgentEvent[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go", {
        onEvent: (e) => events.push(e),
        stepRetryPolicy: fastRecovery,
      });
      expect(result.stopReason).toBe("provider_error");
      expect(provider.requests.length).toBe(1);
      expect(events.some((e) => e.type === "step_retry")).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });
});
