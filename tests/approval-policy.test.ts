import { describe, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import {
  commandApprovalPolicy,
  editApprovalPolicy,
  mcpApprovalPolicy,
  networkApprovalPolicy,
  outsideReferencedPaths,
  referencedPaths,
} from "../src/agent/approval-policy.js";
import { isPlanModeAllowed, requiresApproval, riskForTool } from "../src/policy/policy.js";
import { classifyCommand } from "../src/tools/run-command.js";
import { makeTempWorkspace } from "./helpers.js";

describe("smart approval policy — commands", () => {
  test("a plain workspace-local command is auto-approved", () => {
    const risk = classifyCommand("echo", ["hello"]);
    const out = commandApprovalPolicy({ risk, outsidePaths: [], strict: false });
    expect(out.needsApproval).toBe(false);
  });

  test("package installs always ask", () => {
    const risk = classifyCommand("npm", ["install", "left-pad"]);
    expect(risk.categories.includes("install")).toBe(true);
    const out = commandApprovalPolicy({ risk, outsidePaths: [], strict: false });
    expect(out.needsApproval).toBe(true);
    expect(out.reasons.join(" ")).toContain("install");
  });

  test("publishing asks (git push / npm publish)", () => {
    for (const [cmd, args] of [
      ["git", ["push", "origin", "main"]],
      ["npm", ["publish"]],
    ] as const) {
      const risk = classifyCommand(cmd, [...args]);
      const out = commandApprovalPolicy({ risk, outsidePaths: [], strict: false });
      expect(out.needsApproval).toBe(true);
    }
  });

  test("a command referencing an outside path asks", () => {
    const risk = classifyCommand("cat", ["/etc/hostname"]);
    const out = commandApprovalPolicy({
      risk,
      outsidePaths: ["/etc/hostname"],
      strict: false,
    });
    expect(out.needsApproval).toBe(true);
    expect(out.reasons.join(" ")).toContain("outside the workspace");
  });

  test("strict mode asks for every command", () => {
    const risk = classifyCommand("echo", ["hi"]);
    const out = commandApprovalPolicy({ risk, outsidePaths: [], strict: true });
    expect(out.needsApproval).toBe(true);
    expect(out.reasons.join(" ")).toContain("strict");
  });

  test("outsideReferencedPaths only flags paths outside the root", async () => {
    const ws = await makeTempWorkspace({ "a.txt": "x" });
    try {
      const refs = referencedPaths([
        "a.txt",
        "/etc/hostname",
        join(ws.root, "a.txt"),
        "--flag",
        "https://x.dev/a",
      ]);
      const outside = outsideReferencedPaths(refs, ws.root, ws.root);
      // The expected value is the platform-resolved form of the outside
      // reference, exactly as outsideReferencedPaths computes it: on
      // POSIX "/etc/hostname" stays "/etc/hostname"; on Windows a rooted
      // but driveless path resolves against the current drive
      // ("D:\etc\hostname") — still outside the workspace, so it must be
      // flagged, just under its resolved name. The absolute in-workspace
      // path above must NOT be flagged.
      expect(outside).toEqual([resolve("/etc/hostname")]);
    } finally {
      await ws.cleanup();
    }
  });
});

describe("smart approval policy — edits, network, MCP", () => {
  test("in-workspace edits are auto; strict edits ask", () => {
    expect(editApprovalPolicy({ outside: false, strict: false }).needsApproval).toBe(false);
    expect(editApprovalPolicy({ outside: false, strict: true }).needsApproval).toBe(true);
  });

  test("outside edits do not double-ask (granted at propose time)", () => {
    expect(editApprovalPolicy({ outside: true, strict: false }).needsApproval).toBe(false);
    expect(editApprovalPolicy({ outside: true, strict: true }).needsApproval).toBe(true);
  });

  test("network tools ask under the smart policy", () => {
    expect(networkApprovalPolicy({ strict: false }).needsApproval).toBe(true);
    expect(networkApprovalPolicy({ strict: true }).needsApproval).toBe(true);
  });

  test("MCP calls ask unless the server is Trusted; strict always asks", () => {
    expect(mcpApprovalPolicy({ trusted: false, strict: false }).needsApproval).toBe(true);
    expect(mcpApprovalPolicy({ trusted: true, strict: false }).needsApproval).toBe(false);
    expect(mcpApprovalPolicy({ trusted: true, strict: true }).needsApproval).toBe(true);
  });
});

describe("tool risk classes and Plan mode", () => {
  test("risk classes: reads are read, edits write, commands execute", () => {
    expect(riskForTool("read_file")).toBe("read");
    expect(riskForTool("apply_file_edit")).toBe("write");
    expect(riskForTool("run_command")).toBe("execute");
    expect(riskForTool("some_unknown_tool")).toBe("execute");
  });

  test("requiresApproval gates write+execute only", () => {
    expect(requiresApproval("read_file")).toBe(false);
    expect(requiresApproval("apply_file_edit")).toBe(true);
    expect(requiresApproval("run_command")).toBe(true);
  });

  test("Plan mode allows inspection and refuses mutation/execution", () => {
    for (const t of ["read_file", "list_files", "search_files", "update_plan", "ask_user", "load_skill"]) {
      expect(isPlanModeAllowed(t)).toBe(true);
    }
    for (const t of ["apply_file_edit", "run_command", "task", "create_checkpoint"]) {
      expect(isPlanModeAllowed(t)).toBe(false);
    }
  });
});
