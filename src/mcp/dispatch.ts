import { mcpApprovalPolicy } from "../agent/approval-policy.js";
import { ForgeError } from "../shared/errors.js";
import type { ToolDefinition } from "../providers/types.js";
import { fail, ok, type ToolContext, type ToolResult } from "../tools/types.js";
import { parseMcpToolName } from "./types.js";

/**
 * The bridge between the agent loop and the MCP manager (v1.5). MCP
 * tools are not in the static registry — they are discovered per run —
 * so the agent loop routes any `mcp__<server>__<tool>` call here. Every
 * call goes through the approval policy as the "mcp" category (ask by
 * default; auto for servers the user marked Trusted; Strict mode asks
 * for all), and the decision plus the call outcome are audited exactly
 * like a built-in tool call. Server env values are never part of any
 * summary, detail, or result produced here.
 */

export async function mcpToolDefinitions(ctx: ToolContext): Promise<ToolDefinition[]> {
  if (!ctx.mcp) return [];
  try {
    return await ctx.mcp.toolDefinitions();
  } catch {
    return [];
  }
}

export async function dispatchMcpTool(
  ctx: ToolContext,
  name: string,
  rawArgs: unknown,
): Promise<ToolResult> {
  const parsed = parseMcpToolName(name);
  if (!parsed) {
    return fail("MCP_ERROR", `Malformed MCP tool name: ${name}`);
  }
  if (!ctx.mcp) {
    return fail("MCP_ERROR", `MCP tool ${name} was called but no MCP manager is configured.`);
  }
  const args =
    typeof rawArgs === "object" && rawArgs !== null && !Array.isArray(rawArgs)
      ? (rawArgs as Record<string, unknown>)
      : {};
  const config = ctx.mcp.configFor(parsed.server);
  if (!config) {
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "tool_call",
      tool: name,
      summary: `${name} failed: MCP_ERROR`,
      ok: false,
      detail: { code: "MCP_ERROR" },
    });
    return fail("MCP_ERROR", `No MCP server named "${parsed.server}" is configured.`);
  }

  const outcome = mcpApprovalPolicy({
    trusted: config.trusted,
    strict: ctx.policy?.strictApprovals ?? false,
  });
  if (outcome.needsApproval) {
    const approved = await ctx.approvals({
      tool: name,
      kind: "mcp",
      summary: `Call MCP tool "${parsed.tool}" on server "${parsed.server}"`,
      detail: [
        `Server: ${parsed.server} (${config.transport})`,
        `Tool: ${parsed.tool}`,
        `Arguments: ${JSON.stringify(args).slice(0, 1000)}`,
        `Approval required: ${outcome.reasons.join("; ")}`,
      ].join("\n"),
    });
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "approval",
      tool: name,
      summary: approved
        ? `Approved MCP call: ${parsed.server}/${parsed.tool}`
        : `Denied MCP call: ${parsed.server}/${parsed.tool}`,
      ok: approved,
      detail: { decision: "user", granted: approved, policy: outcome.reasons, category: "mcp" },
    });
    if (!approved) {
      ctx.store.recordAudit({
        sessionId: ctx.sessionId,
        kind: "tool_call",
        tool: name,
        summary: `${name} failed: APPROVAL_DENIED`,
        ok: false,
        detail: { code: "APPROVAL_DENIED" },
      });
      return fail(
        "APPROVAL_DENIED",
        `The user did not approve the MCP call ${parsed.server}/${parsed.tool}. Nothing was executed.`,
      );
    }
  } else {
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "approval",
      tool: name,
      summary: `Auto-approved MCP call: ${parsed.server}/${parsed.tool}`,
      ok: true,
      detail: { decision: "auto", policy: outcome.reasons, category: "mcp" },
    });
  }

  try {
    const result = await ctx.mcp.callTool(parsed.server, parsed.tool, args);
    if (result.isError) {
      ctx.store.recordAudit({
        sessionId: ctx.sessionId,
        kind: "tool_call",
        tool: name,
        summary: `${name} failed: MCP_ERROR`,
        ok: false,
        detail: { code: "MCP_ERROR" },
      });
      return fail(
        "MCP_ERROR",
        `MCP tool ${parsed.server}/${parsed.tool} reported an error: ${result.text.slice(0, 2000)}`,
      );
    }
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "tool_call",
      tool: name,
      summary: `${name} succeeded`,
      ok: true,
    });
    return ok({
      server: parsed.server,
      tool: parsed.tool,
      text: result.text.slice(0, 8000),
    });
  } catch (err) {
    const fe = err instanceof ForgeError ? err : new ForgeError("MCP_ERROR", String(err));
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "tool_call",
      tool: name,
      summary: `${name} failed: ${fe.code}`,
      ok: false,
      detail: { code: fe.code },
    });
    return fail(fe.code, fe.message);
  }
}
