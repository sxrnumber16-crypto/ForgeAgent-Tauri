import { access, readFile } from "node:fs/promises";
import { join } from "node:path";
import { getTool } from "../tools/registry.js";
import { runTool, type ToolContext } from "../tools/types.js";

/**
 * Post-edit formatter (v1.5): after a successful apply_file_edit, when
 * the workspace has Prettier — a config file, a `prettier` key in
 * package.json, or the prettier dependency — Prettier runs on JUST the
 * edited file, through the real run_command machinery (classifier,
 * smart approval policy: a workspace-local formatter run auto-approves;
 * strict mode asks). A formatter failure is NON-FATAL: it is reported
 * as a typed outcome the agent loop surfaces in Activity, and the run
 * continues. No Prettier → nothing runs and nothing is claimed.
 */
export interface FormatterOutcome {
  status: "formatted" | "failed" | "skipped";
  file: string;
  /** Why it was skipped, or the failure's tail — present unless formatted. */
  message?: string;
}

const PRETTIER_CONFIG_FILES = [
  ".prettierrc",
  ".prettierrc.json",
  ".prettierrc.yml",
  ".prettierrc.yaml",
  ".prettierrc.json5",
  ".prettierrc.js",
  ".prettierrc.cjs",
  ".prettierrc.mjs",
  ".prettierrc.toml",
  "prettier.config.js",
  "prettier.config.cjs",
  "prettier.config.mjs",
];

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** True when the workspace declares Prettier by config file or dependency. */
export async function detectPrettier(workspaceRoot: string): Promise<boolean> {
  for (const f of PRETTIER_CONFIG_FILES) {
    if (await exists(join(workspaceRoot, f))) return true;
  }
  try {
    const raw = await readFile(join(workspaceRoot, "package.json"), "utf8");
    const pkg = JSON.parse(raw) as Record<string, unknown>;
    if ("prettier" in pkg) return true;
    for (const section of ["dependencies", "devDependencies"]) {
      const deps = pkg[section];
      if (typeof deps === "object" && deps !== null && "prettier" in deps) return true;
    }
  } catch {
    // No (readable) package.json and no config file → no Prettier.
  }
  return false;
}

/**
 * Runs Prettier on one workspace-relative file. Prefers the
 * workspace-local binary (node_modules/.bin/prettier) so nothing is
 * ever downloaded; falls back to `npx prettier` when the dependency is
 * declared but the local binary is missing. On Windows npm installs
 * both a `prettier.cmd` batch shim and the extensionless shim, and
 * either may be the one present — both are probed (run_command's
 * Windows spawn resolution runs whichever it gets as the Node entry
 * the shim wraps; see resolveSpawnTarget in tools/run-command.ts).
 */
export async function runFormatter(ctx: ToolContext, relPath: string): Promise<FormatterOutcome> {
  if (!(await detectPrettier(ctx.workspace.root))) {
    return { status: "skipped", file: relPath, message: "no Prettier detected in this workspace" };
  }
  const binCandidates =
    process.platform === "win32"
      ? ["node_modules/.bin/prettier.cmd", "node_modules/.bin/prettier"]
      : ["node_modules/.bin/prettier"];
  let binRel: string | null = null;
  for (const candidate of binCandidates) {
    if (await exists(join(ctx.workspace.root, candidate))) {
      binRel = candidate;
      break;
    }
  }
  const tool = getTool("run_command");
  if (!tool) {
    return { status: "failed", file: relPath, message: "run_command tool is not registered" };
  }
  const result = await runTool(tool, ctx, {
    command: binRel ?? "npx",
    args: binRel ? ["--write", relPath] : ["prettier", "--write", relPath],
    reason: "formatter: Prettier after apply_file_edit",
  });
  if (!result.ok) {
    return {
      status: "failed",
      file: relPath,
      message: `${result.error.code}: ${result.error.message}`,
    };
  }
  const data = result.data as {
    exitCode: number | null;
    timedOut: boolean;
    stderr: string;
    stdout: string;
  };
  if (data.exitCode === 0 && !data.timedOut) {
    return { status: "formatted", file: relPath };
  }
  const tail = (data.stderr || data.stdout || "")
    .trim()
    .split("\n")
    .slice(-3)
    .join(" ")
    .slice(0, 300);
  return {
    status: "failed",
    file: relPath,
    message: `Prettier exited with code ${data.exitCode ?? "none"}${data.timedOut ? " (timed out)" : ""}${tail ? `: ${tail}` : ""}`,
  };
}
