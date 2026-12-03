import { z } from "zod";
import { getGitStatus } from "../git/git.js";
import type { Tool } from "./types.js";

const schema = z.object({}).strict();
type Input = z.infer<typeof schema>;

export const getGitStatusTool: Tool<Input, unknown> = {
  name: "get_git_status",
  description:
    "Show the workspace's git branch and working-tree status. Reports isRepo=false when the workspace is not a git repository.",
  risk: "read",
  schema,
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute(ctx) {
    return getGitStatus(ctx.workspace.root);
  },
};
