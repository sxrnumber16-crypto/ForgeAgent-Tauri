import { z } from "zod";
import type { Tool } from "./types.js";

const schema = z
  .object({
    action: z.string().min(1).max(200),
    summary: z.string().min(1).max(500),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const requestUserApprovalTool: Tool<Input, unknown> = {
  name: "request_user_approval",
  description:
    "Ask the user to approve a described action. Returns the real decision; the decision is recorded in the audit log.",
  risk: "meta",
  schema,
  parameters: {
    type: "object",
    properties: { action: { type: "string" }, summary: { type: "string" } },
    required: ["action", "summary"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    const approved = await ctx.approvals({ tool: input.action, summary: input.summary });
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "approval",
      tool: input.action,
      summary: `${approved ? "Approved" : "Denied"}: ${input.summary}`,
      ok: approved,
    });
    return { approved };
  },
};
