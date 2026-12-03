import { z } from "zod";
import { runProjectDiagnostics } from "../agent-core/run-diagnostics.js";
import type { Tool } from "./types.js";

const schema = z.object({}).strict();

type Input = z.infer<typeof schema>;

/**
 * Project diagnostics (tool #16, v1.4). Auto-detects the workspace's
 * check — a package.json `typecheck` script first, then `tsc --noEmit`
 * when a tsconfig and the typescript dependency exist, then the
 * project's lint script / eslint config — and runs it through the real
 * run_command machinery (smart approval policy, sandbox, caps). When
 * nothing is detected it says so honestly instead of inventing a check.
 * The agent loop also runs this automatically after every applied edit
 * and feeds failures into the bounded repair loop.
 */
export const projectDiagnosticsTool: Tool<Input, unknown> = {
  name: "project_diagnostics",
  description:
    "Run the project's own diagnostics check (auto-detected: npm run typecheck, else tsc --noEmit, else the lint script / eslint). Returns whether a check was detected, its exit status, an error count, and the tail of its output. If no check is detected, it reports that honestly.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {},
    additionalProperties: false,
  },
  async execute(ctx) {
    return runProjectDiagnostics(ctx);
  },
};
