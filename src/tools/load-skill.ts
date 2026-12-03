import { z } from "zod";
import { ForgeError } from "../shared/errors.js";
import { listSkills, readSkillBody } from "../skills/skills.js";
import type { Tool } from "./types.js";

const schema = z.object({ name: z.string().min(1).max(100) }).strict();

type Input = z.infer<typeof schema>;

/**
 * Loads a bundled skill's full instructions (tool #13, v1.2). The name
 * is validated against the scanned, ENABLED skill set for the
 * configured skills directory — it is a lookup key, never a path — so
 * traversal (../, absolute paths, other folders) is refused as an
 * unknown skill. Skills the user disabled in Settings → Skills are
 * indistinguishable from unknown ones here: they are gone from the
 * model's world entirely.
 */
export const loadSkillTool: Tool<Input, unknown> = {
  name: "load_skill",
  description:
    "Load the full instructions of a bundled skill by its exact name (see the Available skills list in the system prompt). Use it when the task matches a skill's description, before starting that kind of work.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      name: { type: "string", description: "Exact skill name from the Available skills list" },
    },
    required: ["name"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if (!ctx.skills) {
      throw new ForgeError(
        "NOT_IMPLEMENTED",
        "Skills are not available in this context: no skills directory is configured.",
      );
    }
    const all = await listSkills(ctx.skills.dir);
    const enabled = all.filter((s) => !ctx.skills?.disabled.has(s.name));
    if (!enabled.some((s) => s.name === input.name)) {
      const available = enabled.map((s) => s.name).join(", ") || "(none)";
      throw new ForgeError(
        "NOT_FOUND",
        `No enabled skill named "${input.name}". Available skills: ${available}. Names must match exactly; skill names are looked up in the bundled set, never treated as file paths.`,
      );
    }
    const loaded = await readSkillBody(ctx.skills.dir, input.name);
    if (!loaded) {
      throw new ForgeError("NOT_FOUND", `Skill "${input.name}" could not be read.`);
    }
    return loaded;
  },
};
