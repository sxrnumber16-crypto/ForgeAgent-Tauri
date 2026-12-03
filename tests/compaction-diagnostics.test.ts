import { describe, expect, test } from "bun:test";
import {
  COMPACTION_KEEP_MESSAGES,
  compactMessages,
  contextPercent,
  estimateTokens,
  shouldCompact,
} from "../src/agent-core/context.js";
import type { ChatMessage } from "../src/providers/types.js";
import { MockProvider } from "../src/providers/mock.js";
import { detectDiagnostics } from "../src/agent-core/diagnostics.js";
import { Workspace } from "../src/workspace/workspace.js";
import { makeTempWorkspace } from "./helpers.js";

describe("context estimation + compaction", () => {
  test("estimateTokens is ~chars/4 and monotonic", () => {
    expect(estimateTokens("")).toBe(0);
    expect(estimateTokens("12345678")).toBe(2);
    expect(estimateTokens("x".repeat(400))).toBe(100);
  });

  test("contextPercent clamps sanely", () => {
    expect(contextPercent(50, 100)).toBe(50);
    expect(contextPercent(0, 100)).toBe(0);
  });

  test("shouldCompact fires only past the threshold", () => {
    const small: ChatMessage[] = [{ role: "user", content: "hi" }];
    expect(shouldCompact(small, 32768)).toBe(false);
    const big: ChatMessage[] = [
      { role: "system", content: "sys" },
      ...Array.from({ length: 30 }, (_, i) => ({
        role: "user" as const,
        content: `message ${i} ` + "x".repeat(4000),
      })),
    ];
    expect(shouldCompact(big, 32768)).toBe(true);
  });

  test("compactMessages summarizes the old and keeps the last N verbatim", async () => {
    const provider = new MockProvider([{ type: "text", text: "SUMMARY: user asked for a thing; agent did steps." }]);
    const messages: ChatMessage[] = [
      { role: "system", content: "You are ForgeAgent." },
      ...Array.from({ length: 12 }, (_, i) => ({
        role: (i % 2 === 0 ? "user" : "assistant") as "user" | "assistant",
        content: `turn ${i}`,
      })),
    ];
    const result = await compactMessages(provider, messages);
    expect(result.summary).toContain("SUMMARY");
    expect(result.messages[0]?.role).toBe("system");
    expect(result.messages[1]?.content).toContain("context compaction");
    expect(result.messages[1]?.content).toContain("SUMMARY");
    const kept = result.messages.slice(2);
    expect(kept.length).toBe(COMPACTION_KEEP_MESSAGES);
    expect(kept[kept.length - 1]?.content).toBe("turn 11");
  });

  test("compactMessages refuses when there is nothing to compact", async () => {
    const provider = new MockProvider([{ type: "text", text: "x" }]);
    const messages: ChatMessage[] = [
      { role: "system", content: "s" },
      { role: "user", content: "only one" },
    ];
    await expect(compactMessages(provider, messages)).rejects.toThrow();
  });
});

describe("project diagnostics detection", () => {
  test("prefers the project's own typecheck script", async () => {
    const ws = await makeTempWorkspace({
      "package.json": JSON.stringify({
        name: "x",
        scripts: { typecheck: "tsc --noEmit", test: "bun test" },
      }),
    });
    try {
      const w = await Workspace.open(ws.root);
      const d = await detectDiagnostics(w);
      expect(d.check?.label).toBe("npm run typecheck");
      expect(d.scripts.test).toBe(true);
    } finally {
      await ws.cleanup();
    }
  });

  test("falls back to tsc when tsconfig + typescript dep exist", async () => {
    const ws = await makeTempWorkspace({
      "package.json": JSON.stringify({ name: "x", devDependencies: { typescript: "^5" } }),
      "tsconfig.json": "{}",
    });
    try {
      const w = await Workspace.open(ws.root);
      const d = await detectDiagnostics(w);
      expect(d.check?.command).toBe("npx");
      expect(d.check?.args).toContain("tsc");
    } finally {
      await ws.cleanup();
    }
  });

  test("reports no check honestly for an empty project", async () => {
    const ws = await makeTempWorkspace({ "README.md": "hi" });
    try {
      const w = await Workspace.open(ws.root);
      const d = await detectDiagnostics(w);
      expect(d.check).toBeNull();
    } finally {
      await ws.cleanup();
    }
  });
});
