import { describe, expect, test } from "bun:test";
import { Agent, boundToolResultContent } from "../src/agent-core/agent.js";
import { compactMessages, isContextOverflowError } from "../src/agent-core/context.js";
import { MockProvider } from "../src/providers/mock.js";
import type { ChatMessage } from "../src/providers/types.js";
import { ok } from "../src/tools/types.js";
import { makeContext, makeTempWorkspace } from "./helpers.js";

describe("compaction hardening", () => {
  test("isContextOverflowError recognises provider phrasings, not other errors", () => {
    expect(isContextOverflowError(new Error("context_length_exceeded"))).toBe(true);
    expect(isContextOverflowError(new Error("This model's maximum context length is 8192"))).toBe(
      true,
    );
    expect(isContextOverflowError(new Error("Prompt is too long"))).toBe(true);
    expect(isContextOverflowError(new Error("rate limit reached"))).toBe(false);
    expect(isContextOverflowError(new Error("connection reset"))).toBe(false);
  });

  test("compactMessages never leaves an orphan tool message at the tail start", async () => {
    const provider = new MockProvider([{ type: "text", text: "SUMMARY" }]);
    const messages: ChatMessage[] = [
      { role: "system", content: "sys" },
      { role: "user", content: "u1" },
      { role: "assistant", content: "a1" },
      { role: "user", content: "u2" },
      { role: "assistant", content: "" },
      { role: "tool", toolCallId: "c1", name: "read_file", content: "tool result" },
      { role: "user", content: "u3" },
      { role: "assistant", content: "a3" },
      { role: "user", content: "u4" },
      { role: "assistant", content: "a4" },
      { role: "user", content: "u5" },
    ];
    const result = await compactMessages(provider, messages);
    // [system, summary, ...tail] — the tail must not start with the tool
    // message (its calling assistant message was summarised away).
    expect(result.messages[1]?.content).toContain("context compaction");
    expect(result.messages[2]?.role).not.toBe("tool");
    expect(result.messages[2]?.content).toBe("u3");
  });

  test("agent recovers from a context-overflow error by compacting and retrying the step", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        { type: "error", message: "context_length_exceeded: input too long" },
        { type: "text", text: "SUMMARY OF OLD TURNS" },
        { type: "text", text: "recovered answer" },
      ]);
      const history: ChatMessage[] = [];
      for (let i = 0; i < 5; i++) {
        history.push({ role: "user", content: `old question ${i}` });
        history.push({ role: "assistant", content: `old answer ${i}` });
      }
      const agent = new Agent(provider, ctx);
      const result = await agent.run("next question", { history });
      expect(result.stopReason).toBe("final");
      expect(result.finalText).toBe("recovered answer");
      expect(result.context.compacted).toBe(true);
    } finally {
      await ws.cleanup();
    }
  });

  test("agent does not retry non-overflow provider errors", async () => {
    const ws = await makeTempWorkspace();
    try {
      const { ctx } = await makeContext(ws.root);
      const provider = new MockProvider([
        { type: "error", message: "model exploded" },
        { type: "text", text: "should never be used" },
      ]);
      const agent = new Agent(provider, ctx);
      const result = await agent.run("go");
      expect(result.stopReason).toBe("provider_error");
      expect(provider.requests.length).toBe(1);
    } finally {
      await ws.cleanup();
    }
  });
});

describe("boundToolResultContent", () => {
  test("small results pass through unchanged", () => {
    const r = ok({ a: 1 });
    expect(boundToolResultContent(r)).toBe(JSON.stringify(r));
  });

  test("oversized string fields are head+tail truncated with a marker, JSON stays valid", () => {
    const big = "HEAD" + "x".repeat(10_000) + "TAIL";
    const content = boundToolResultContent(ok({ output: big }));
    expect(content.length).toBeLessThanOrEqual(8000);
    const parsed = JSON.parse(content) as { ok: boolean; data: { output: string } };
    expect(parsed.ok).toBe(true);
    expect(parsed.data.output).toContain("HEAD");
    expect(parsed.data.output).toContain("TAIL");
    expect(parsed.data.output).toContain("[truncated");
  });
});
