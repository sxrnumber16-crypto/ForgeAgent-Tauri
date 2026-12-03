import { z } from "zod";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { unifiedDiff } from "../workspace/diff.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    proposalId: z.string().min(1).optional(),
    path: z.string().min(1).max(500).optional(),
    newContent: z.string().max(LIMITS.maxEditContentChars).optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const showDiffTool: Tool<Input, unknown> = {
  name: "show_diff",
  description:
    "Show a unified diff: either for a stored proposal (proposalId) or for hypothetical new content against the current file (path + newContent).",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      proposalId: { type: "string" },
      path: { type: "string" },
      newContent: { type: "string" },
    },
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if (input.proposalId) {
      const p = ctx.proposals.get(input.proposalId);
      if (!p) {
        throw new ForgeError("PROPOSAL_NOT_FOUND", `No proposal with id ${input.proposalId}.`);
      }
      return { path: p.path, diff: p.diff, truncated: p.diffTruncated };
    }
    if (input.path && input.newContent !== undefined) {
      let before = "";
      try {
        const r = await ctx.workspace.readFile(input.path, LIMITS.maxEditContentChars);
        before = r.content;
      } catch (err) {
        if (err instanceof ForgeError && err.code === "NOT_FOUND") {
          before = "";
        } else {
          throw err;
        }
      }
      const d = unifiedDiff(input.path, before, input.newContent);
      return { path: input.path, diff: d.diff, truncated: d.truncated };
    }
    throw new ForgeError("INVALID_INPUT", "Provide either proposalId, or path + newContent.");
  },
};
