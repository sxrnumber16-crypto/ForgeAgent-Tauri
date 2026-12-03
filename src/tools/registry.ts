import type { ToolDefinition } from "../providers/types.js";
import { applyFileEditTool } from "./apply-file-edit.js";
import { askUserTool } from "./ask-user.js";
import { projectDiagnosticsTool } from "./project-diagnostics.js";
import { webFetchTool, webSearchTool } from "./web.js";
import { createCheckpointTool } from "./create-checkpoint.js";
import { getGitDiffTool } from "./get-git-diff.js";
import { getGitStatusTool } from "./get-git-status.js";
import { listFilesTool } from "./list-files.js";
import { loadSkillTool } from "./load-skill.js";
import { updatePlanTool } from "./plan.js";
import { proposeFileEditTool } from "./propose-file-edit.js";
import { readFileTool } from "./read-file.js";
import { readProjectManifestTool } from "./read-project-manifest.js";
import { requestUserApprovalTool } from "./request-user-approval.js";
import { runCommandTool } from "./run-command.js";
import { searchFilesTool } from "./search-files.js";
import { showDiffTool } from "./show-diff.js";
import { taskTool } from "./task.js";
import type { Tool } from "./types.js";

/**
 * The 12 PRD tools plus load_skill (#13, v1.2), update_plan (#14) and
 * ask_user (#15, v1.3), project_diagnostics (#16), web_fetch (#17) and
 * web_search (#18, v1.4), and task (#19, v1.5). MCP tools are NOT in
 * this registry — they are discovered per run and dispatched through
 * src/mcp/dispatch.ts.
 */
export const ALL_TOOLS: Array<Tool<never, unknown>> = [
  listFilesTool as Tool<never, unknown>,
  readFileTool as Tool<never, unknown>,
  searchFilesTool as Tool<never, unknown>,
  readProjectManifestTool as Tool<never, unknown>,
  proposeFileEditTool as Tool<never, unknown>,
  applyFileEditTool as Tool<never, unknown>,
  showDiffTool as Tool<never, unknown>,
  runCommandTool as Tool<never, unknown>,
  getGitStatusTool as Tool<never, unknown>,
  getGitDiffTool as Tool<never, unknown>,
  createCheckpointTool as Tool<never, unknown>,
  requestUserApprovalTool as Tool<never, unknown>,
  loadSkillTool as Tool<never, unknown>,
  updatePlanTool as Tool<never, unknown>,
  askUserTool as Tool<never, unknown>,
  projectDiagnosticsTool as Tool<never, unknown>,
  webFetchTool as Tool<never, unknown>,
  webSearchTool as Tool<never, unknown>,
  taskTool as Tool<never, unknown>,
];

export function getTool(name: string): Tool<never, unknown> | undefined {
  return ALL_TOOLS.find((t) => t.name === name);
}

export function toolDefinitions(): ToolDefinition[] {
  return ALL_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    parameters: t.parameters,
  }));
}
