import { describe, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { makeContext, makeTempWorkspace } from "./helpers.js";
import { runTool } from "../src/tools/types.js";
import { getTool } from "../src/tools/registry.js";

describe("propose_file_edit with tiered matching", () => {
  test("an LF oldText edits a CRLF file and the applied file stays CRLF", async () => {
    const ws = await makeTempWorkspace({ "a.txt": "one\r\ntwo\r\nthree\r\n" });
    try {
      const { ctx } = await makeContext(ws.root);
      const propose = getTool("propose_file_edit")!;
      const applied = getTool("apply_file_edit")!;
      const p = await runTool(propose, ctx, {
        path: "a.txt",
        replace: { oldText: "two", newText: "TWO" },
      });
      expect(p.ok).toBe(true);
      if (!p.ok) throw new Error("proposal unexpectedly failed");
      const a = await runTool(applied, ctx, {
        proposalId: (p.data as { proposalId: string }).proposalId,
      });
      expect(a.ok).toBe(true);
      expect(await readFile(join(ws.root, "a.txt"), "utf8")).toBe("one\r\nTWO\r\nthree\r\n");
    } finally {
      await ws.cleanup();
    }
  });

  test("a miss returns a hint with the closest lines", async () => {
    const ws = await makeTempWorkspace({
      "b.ts": "export function build(name: string) {\n      return make(name);\n}\n",
    });
    try {
      const { ctx } = await makeContext(ws.root);
      const propose = getTool("propose_file_edit")!;
      const p = await runTool(propose, ctx, {
        path: "b.ts",
        replace: {
          oldText: "export function build(name: string) {\n    return make(name);\n}",
          newText: "export function build(name: string) {\n    return make(name, 1);\n}",
        },
      });
      expect(p.ok).toBe(false);
      if (!p.ok) {
        expect(p.error.code).toBe("NOT_FOUND");
        expect(p.error.message).toContain("The closest lines in the file:");
      }
    } finally {
      await ws.cleanup();
    }
  });

  test("identical oldText/newText is refused before matching", async () => {
    const ws = await makeTempWorkspace({ "c.txt": "same\n" });
    try {
      const { ctx } = await makeContext(ws.root);
      const propose = getTool("propose_file_edit")!;
      const p = await runTool(propose, ctx, {
        path: "c.txt",
        replace: { oldText: "same", newText: "same" },
      });
      expect(p.ok).toBe(false);
      if (!p.ok) expect(p.error.code).toBe("INVALID_INPUT");
    } finally {
      await ws.cleanup();
    }
  });
});
