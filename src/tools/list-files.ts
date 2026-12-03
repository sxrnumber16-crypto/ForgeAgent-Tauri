import { z } from "zod";
import { LIMITS } from "../shared/limits.js";
import { isEscapeError } from "../workspace/paths.js";
import { requestOutsideAccess } from "./outside-access.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    path: z.string().min(1).max(500).optional(),
    maxEntries: z.number().int().min(1).max(LIMITS.maxListEntries).optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const listFilesTool: Tool<Input, unknown> = {
  name: "list_files",
  description:
    "List files and folders inside the workspace. A folder outside the workspace asks the user for an outside-access approval first. Excluded directories (.git, node_modules, build, dist, …) and secret files (.env, keys, credentials) are never listed.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Workspace-relative folder, default '.'" },
      maxEntries: { type: "integer", minimum: 1, maximum: LIMITS.maxListEntries },
    },
    additionalProperties: false,
  },
  async execute(ctx, input) {
    try {
      const r = await ctx.workspace.listFiles(input.path ?? ".", input.maxEntries);
      return { root: ctx.workspace.root, entries: r.entries, truncated: r.truncated };
    } catch (err) {
      if (!isEscapeError(err)) throw err;
      const abs = await requestOutsideAccess(ctx, {
        userPath: input.path ?? ".",
        access: "read",
        tool: "list_files",
        reason: "list_files was given a folder outside the open workspace.",
      });
      const r = await ctx.workspace.listFilesAt(abs, input.maxEntries);
      return { root: abs, entries: r.entries, truncated: r.truncated };
    }
  },
};
