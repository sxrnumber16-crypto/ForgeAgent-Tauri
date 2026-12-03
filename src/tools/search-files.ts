import { z } from "zod";
import { LIMITS } from "../shared/limits.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    query: z.string().min(1).max(200),
    maxResults: z.number().int().min(1).max(500).optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const searchFilesTool: Tool<Input, unknown> = {
  name: "search_files",
  description:
    "Search file contents in the workspace (case-insensitive substring). Secret and excluded files are never searched. Results are bounded.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      query: { type: "string", description: "Text to search for" },
      maxResults: { type: "integer", minimum: 1, maximum: 500 },
    },
    required: ["query"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    return ctx.workspace.searchFiles(input.query, input.maxResults ?? LIMITS.maxSearchResults);
  },
};
