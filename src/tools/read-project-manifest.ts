import { z } from "zod";
import type { Tool } from "./types.js";

const schema = z.object({}).strict();

type Input = z.infer<typeof schema>;

export const readProjectManifestTool: Tool<Input, unknown> = {
  name: "read_project_manifest",
  description:
    "Detect and read common project manifest files at the workspace root (package.json, Cargo.toml, composer.json, pyproject.toml, …) and report the detected project types.",
  risk: "read",
  schema,
  parameters: { type: "object", properties: {}, additionalProperties: false },
  async execute(ctx) {
    return ctx.workspace.readManifests();
  },
};
