import { z } from "zod";
import { Agent, type AgentEvent } from "../agent-core/agent.js";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { PlanStore } from "./plan.js";
import { ProposalStore } from "./proposals.js";
import type { Tool, ToolContext } from "./types.js";

const schema = z
  .object({
    prompt: z.string().min(1).max(8000),
  })
  .strict();

type Input = z.infer<typeof schema>;

export interface TaskToolData {
  /** The child run's own session id (a child of the current session). */
  childSessionId: string;
  /** The child run's final summary text. */
  summary: string;
  stopReason: string;
  /** The child run's steps, for the nested/collapsed Activity view. */
  steps: Array<{ type: string; name?: string; ok?: boolean }>;
  toolCalls: Array<{ name: string; ok: boolean }>;
}

/**
 * The task tool (#19, v1.5): delegates a focused sub-task to a child
 * run of the same agent runner. The child gets:
 *  - its OWN session record, created as a child of the current session
 *    (sessions.parent_session_id) with audit events in both sessions
 *    linking parent ↔ child;
 *  - the same workspace, provider, approval policy, skills, MCP
 *    servers and instructions as the parent;
 *  - its own proposal + plan stores, so its intermediate state never
 *    clobbers the parent's;
 *  - NO task tool: depth is capped at 1 — the child is not offered the
 *    tool and a call at depth ≥ 1 is refused with LIMIT_EXCEEDED.
 * In Plan mode the tool is refused by the agent loop like every other
 * non-read-only tool (it is not in the Plan-mode allowlist).
 * The child's final text comes back as this tool's result.
 */
export const taskTool: Tool<Input, TaskToolData> = {
  name: "task",
  description:
    "Delegate a focused sub-task to a subagent: a child run of this same agent with its own session, the same workspace and approval policy, and a bounded iteration budget. The child cannot spawn further subagents. Returns the child's final summary. Use for self-contained pieces of work (investigate X, implement Y, verify Z).",
  risk: "execute",
  schema,
  parameters: {
    type: "object",
    properties: {
      prompt: {
        type: "string",
        description: "The focused task for the subagent, stated completely and self-contained",
      },
    },
    required: ["prompt"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if ((ctx.depth ?? 0) >= 1) {
      throw new ForgeError(
        "LIMIT_EXCEEDED",
        "Subagents cannot spawn subagents: the task tool is not available inside a child run (depth is capped at 1). Do the work directly with the other tools.",
      );
    }
    if (!ctx.provider) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        "The task tool needs the run's model provider, and none is wired into this context. Subagent runs are available from the desktop app and `forgeagent ask`.",
      );
    }
    const childSessionId = ctx.store.createSession(
      ctx.workspace.root,
      `task: ${input.prompt.slice(0, 80)}`,
      {
        parentSessionId: ctx.sessionId,
      },
    );
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "session",
      summary: `Spawned subagent session ${childSessionId} for task: ${input.prompt.slice(0, 120)}`,
      ok: true,
      detail: { childSessionId },
    });
    ctx.store.recordAudit({
      sessionId: childSessionId,
      kind: "session",
      summary: `Subagent session spawned by parent session ${ctx.sessionId}`,
      ok: true,
      detail: { parentSessionId: ctx.sessionId },
    });

    const childCtx: ToolContext = {
      ...ctx,
      sessionId: childSessionId,
      depth: (ctx.depth ?? 0) + 1,
      proposals: new ProposalStore(),
      plan: new PlanStore(),
    };
    delete childCtx.diagnostics;

    const steps: TaskToolData["steps"] = [];
    const onEvent = (e: AgentEvent): void => {
      if (steps.length < 100) {
        steps.push({
          type: e.type,
          ...(e.name ? { name: e.name } : {}),
          ...(e.ok !== undefined ? { ok: e.ok } : {}),
        });
      }
    };
    const child = new Agent(ctx.provider, childCtx);
    const result = await child.run(input.prompt, {
      maxIterations: LIMITS.maxSubagentIterations,
      ...(ctx.signal ? { signal: ctx.signal } : {}),
      onEvent,
    });
    ctx.store.saveSessionMessages(childSessionId, result.messages);
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "session",
      summary: `Subagent session ${childSessionId} finished (${result.stopReason})`,
      ok: result.stopReason === "final",
      detail: { childSessionId, stopReason: result.stopReason },
    });
    return {
      childSessionId,
      summary: result.finalText,
      stopReason: result.stopReason,
      steps,
      toolCalls: result.toolCalls,
    };
  },
};
