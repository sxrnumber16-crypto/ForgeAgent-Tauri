import { z } from "zod";
import { getGitDiff } from "../git/git.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    staged: z.boolean().optional(),
    path: z.string().min(1).max(500).optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const getGitDiffTool: Tool<Input, unknown> = {
  name: "get_git_diff",
  description:
    "Show the workspace's git diff (working tree by default, staged with staged=true). Output is size-capped.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      staged: { type: "boolean" },
      path: { type: "string", description: "Optional workspace-relative path filter" },
    },
    additionalProperties: false,
  },
  async execute(ctx, input) {
    let rel: string | undefined;
    if (input.path) {
      // Validates the path stays inside the workspace before git sees it.
      rel = ctx.workspace.resolve(input.path).rel;
    }
    return getGitDiff(ctx.workspace.root, {
      ...(input.staged !== undefined ? { staged: input.staged } : {}),
      ...(rel !== undefined ? { path: rel } : {}),
    });
  },
};
