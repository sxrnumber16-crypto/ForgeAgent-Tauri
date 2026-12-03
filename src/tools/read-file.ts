import { z } from "zod";
import { LIMITS } from "../shared/limits.js";
import { isEscapeError } from "../workspace/paths.js";
import { requestOutsideAccess } from "./outside-access.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    path: z.string().min(1).max(500),
    maxBytes: z
      .number()
      .int()
      .min(1)
      .max(LIMITS.maxReadBytes * 4)
      .optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const readFileTool: Tool<Input, unknown> = {
  name: "read_file",
  description:
    "Read a text file. Paths are normally workspace-relative; a path outside the workspace asks the user for an outside-access approval first (secret files are refused everywhere, approval cannot override). Size-capped; binary files are refused.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string", description: "Workspace-relative file path" },
      maxBytes: { type: "integer", minimum: 1 },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    try {
      return await ctx.workspace.readFile(input.path, input.maxBytes);
    } catch (err) {
      if (!isEscapeError(err)) throw err;
      const abs = await requestOutsideAccess(ctx, {
        userPath: input.path,
        access: "read",
        tool: "read_file",
        reason: "read_file was given a path outside the open workspace.",
      });
      return ctx.workspace.readFileAt(abs, input.maxBytes);
    }
  },
};
