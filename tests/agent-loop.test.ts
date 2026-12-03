import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Agent, type AgentEvent } from "../src/agent-core/agent.js";
import { MockProvider, type MockStep } from "../src/providers/mock.js";
import { makeContext, makeTempWorkspace } from "./helpers.js";

describe("agent loop (MockProvider)", () => {
  test("tool call → result → final text, with events in order", async () => {
    const ws = await makeTempWorkspace({ "note.txt": "hello world" });
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        { type: "tool_calls", calls: [{ name: "read_file", arguments: { path: "note.txt" } }] },
        { type: "text", text: "The note says hello world." },
      ]);
      const events: AgentEvent[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("read the note", { onEvent: (e) => events.push(e) });
      expect(result.stopReason).toBe("final");
      expect(result.finalText).toContain("hello world");
      expect(result.toolCalls).toEqual([{ name: "read_file", ok: true }]);
      const types = events.map((e) => e.type);
      expect(types).toContain("tool_call");
      expect(types).toContain("tool_result");
      expect(types[types.length - 1]).toBe("final");
      // The tool result fed back to the model contains the file content.
      const secondRequest = provider.requests[1];
      const toolMsg = secondRequest?.messages.find((m) => m.role === "tool");
      expect(toolMsg?.content).toContain("hello world");
    } finally {
      await ws.cleanup();
    }
  });

  test("streaming deltas are forwarded as text_delta events", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([{ type: "text", text: "one two three" }]);
      const deltas: string[] = [];
      const agent = new Agent(provider, ctx);
      await agent.run("say it", {
        onEvent: (e) => {
          if (e.type === "text_delta") deltas.push(e.message ?? "");
        },
      });
      expect(deltas.join("")).toBe("one two three");
      expect(deltas.length).toBeGreaterThan(1);
    } finally {
      await ws.cleanup();
    }
  });

  test("steering injected mid-run reaches the model and emits an event", async () => {
    const ws = await makeTempWorkspace({ "a.txt": "A" });
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        { type: "tool_calls", calls: [{ name: "read_file", arguments: { path: "a.txt" } }] },
        { type: "text", text: "done with steering" },
      ]);
      let steered = false;
      const events: AgentEvent[] = [];
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go", {
        onEvent: (e) => events.push(e),
        pollSteering: () => {
          if (steered) return [];
          steered = true;
          return ["Actually, focus on file a.txt only."];
        },
      });
      expect(result.stopReason).toBe("final");
      expect(events.some((e) => e.type === "steering")).toBe(true);
      const second = provider.requests[1];
      const steerMsg = second?.messages.find(
        (m) => m.role === "user" && m.content.includes("focus on file a.txt"),
      );
      expect(steerMsg).toBeDefined();
    } finally {
      await ws.cleanup();
    }
  });

  test("max_iterations bounds a provider that never finishes", async () => {
    const ws = await makeTempWorkspace({ "a.txt": "A" });
    try {
      const { ctx } = await makeContext(ws.root);
      const loop: MockStep = {
        type: "tool_calls",
        calls: [{ name: "read_file", arguments: { path: "a.txt" } }],
      };
      const provider = new MockProvider([loop, loop, loop, loop, loop, loop, loop, loop]);
      const agent = new Agent(provider, ctx);
      const result = await agent.run("loop forever", { maxIterations: 3 });
      expect(result.stopReason).toBe("max_iterations");
      expect(result.iterations).toBe(3);
    } finally {
      await ws.cleanup();
    }
  });

  test("provider errors surface as provider_error stop reason", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([{ type: "error", message: "endpoint down" }]);
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go");
      expect(result.stopReason).toBe("provider_error");
    } finally {
      await ws.cleanup();
    }
  });
});

describe("Plan mode enforcement", () => {
  test("run_command is refused in Plan mode and never executes", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        {
          type: "tool_calls",
          calls: [
            {
              name: "run_command",
              arguments: {
                command: "node",
                args: ["-e", "require('fs').writeFileSync('nope.txt','')"],
              },
            },
          ],
        },
        { type: "text", text: "Understood, here is the plan instead." },
      ]);
      const agent = new Agent(provider, ctx);
      const result = await agent.run("make a file", { mode: "plan" });
      expect(result.stopReason).toBe("final");
      expect(result.toolCalls).toEqual([{ name: "run_command", ok: false }]);
      const second = provider.requests[1];
      const toolMsg = second?.messages.find((m) => m.role === "tool");
      expect(toolMsg?.content).toContain("PLAN_MODE");
      await expect(readFile(join(ws.root, "nope.txt"), "utf8")).rejects.toThrow();
    } finally {
      await ws.cleanup();
    }
  });

  test("the same command executes in Build mode", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        {
          type: "tool_calls",
          calls: [
            {
              name: "run_command",
              arguments: {
                command: "node",
                args: ["-e", "require('fs').writeFileSync('made.txt','')"],
              },
            },
          ],
        },
        { type: "text", text: "done" },
      ]);
      const agent = new Agent(provider, ctx);
      const result = await agent.run("make a file", { mode: "build" });
      expect(result.toolCalls).toEqual([{ name: "run_command", ok: true }]);
      expect(await readFile(join(ws.root, "made.txt"), "utf8")).toBe("");
    } finally {
      await ws.cleanup();
    }
  });
});
