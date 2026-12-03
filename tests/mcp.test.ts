import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { McpManager } from "../src/mcp/manager.js";

const FIXTURE = join(import.meta.dir, "fixtures", "mcp-echo-server.mjs");

describe("MCP client against the echo fixture (stdio)", () => {
  test("connects, lists namespaced tools, calls echo + fail", async () => {
    const manager = new McpManager();
    manager.setServers([
      {
        name: "echo",
        transport: "stdio",
        command: process.execPath,
        args: [FIXTURE],
        trusted: false,
      },
    ]);
    try {
      const defs = await manager.toolDefinitions();
      const names = defs.map((d) => d.name);
      expect(names).toContain("mcp__echo__echo");
      expect(names).toContain("mcp__echo__fail");

      const status = manager.status().find((s) => s.name === "echo");
      expect(status?.state).toBe("ready");

      const ok = await manager.callTool("echo", "echo", { text: "hello mcp" });
      expect(ok.isError).toBe(false);
      expect(ok.text).toContain("hello mcp");

      const bad = await manager.callTool("echo", "fail", {});
      expect(bad.isError).toBe(true);
    } finally {
      await manager.closeAll();
    }
  });

  test("a crashing server reports failed state instead of hanging", async () => {
    const manager = new McpManager();
    manager.setServers([
      {
        name: "crashy",
        transport: "stdio",
        command: process.execPath,
        args: [FIXTURE],
        env: { FIXTURE_MODE: "crash" },
        trusted: false,
      },
    ]);
    try {
      // toolDefinitions tolerates per-server failure by design (the run
      // continues with the remaining servers); the failure shows in status.
      const defs = await manager.toolDefinitions();
      expect(defs).toEqual([]);
      const status = manager.status().find((s) => s.name === "crashy");
      expect(status?.state).toBe("failed");
      expect(status?.error).toBeTruthy();
      // A direct call to the dead server does surface the error.
      await expect(manager.callTool("crashy", "echo", { text: "x" })).rejects.toThrow();
    } finally {
      await manager.closeAll();
    }
  });
});
