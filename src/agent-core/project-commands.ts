import type { Workspace } from "../workspace/workspace.js";

export interface CheckCommand {
  /** What the command verifies: a test run, a build, or a typecheck. */
  kind: "test" | "build" | "typecheck";
  /** Executable name (no shell), matching run_command's input shape. */
  command: string;
  args: string[];
  /** Short human-readable label, e.g. "npm run test". */
  label: string;
}

/** package.json script names recognised as checks, in suggestion order. */
const SCRIPT_KINDS: Array<{ script: string; kind: CheckCommand["kind"] }> = [
  { script: "test", kind: "test" },
  { script: "build", kind: "build" },
  { script: "typecheck", kind: "typecheck" },
];

async function fileExists(workspace: Workspace, path: string): Promise<boolean> {
  try {
    await workspace.readFile(path, 1);
    return true;
  } catch {
    return false;
  }
}

/**
 * Detects the project's check commands (PRD FR-07: the agent may propose
 * build/test commands based on project files). Detection is evidence-based
 * only — a command is suggested solely because the manifest that defines
 * it exists:
 *  - package.json scripts: test / build / typecheck → `npm run <script>`
 *  - otherwise pyproject.toml or pytest.ini → `pytest`
 *  - otherwise Cargo.toml → `cargo test`
 * Returns an ordered list (possibly empty). Suggestions are NOT approvals:
 * every run still goes through run_command's approval gate.
 */
export async function detectCheckCommands(workspace: Workspace): Promise<CheckCommand[]> {
  let pkgRaw: string | undefined;
  try {
    pkgRaw = (await workspace.readFile("package.json")).content;
  } catch {
    pkgRaw = undefined;
  }
  if (pkgRaw !== undefined) {
    let scripts: Record<string, unknown> = {};
    try {
      const pkg = JSON.parse(pkgRaw) as { scripts?: Record<string, unknown> };
      if (pkg.scripts && typeof pkg.scripts === "object") scripts = pkg.scripts;
    } catch {
      scripts = {}; // malformed package.json: no script-based suggestions
    }
    const out: CheckCommand[] = [];
    for (const { script, kind } of SCRIPT_KINDS) {
      if (typeof scripts[script] === "string") {
        out.push({
          kind,
          command: "npm",
          args: ["run", script],
          label: `npm run ${script}`,
        });
      }
    }
    return out;
  }
  if (
    (await fileExists(workspace, "pyproject.toml")) ||
    (await fileExists(workspace, "pytest.ini"))
  ) {
    return [{ kind: "test", command: "pytest", args: [], label: "pytest" }];
  }
  if (await fileExists(workspace, "Cargo.toml")) {
    return [{ kind: "test", command: "cargo", args: ["test"], label: "cargo test" }];
  }
  return [];
}
