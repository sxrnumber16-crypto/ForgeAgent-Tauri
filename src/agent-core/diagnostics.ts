import type { Workspace } from "../workspace/workspace.js";

export interface DiagnosticsCheck {
  /** Executable name (no shell), matching run_command's input shape. */
  command: string;
  args: string[];
  /** Short human-readable label, e.g. "npm run typecheck". */
  label: string;
  /** How the check was detected, for honest reporting. */
  source: "package.json script" | "tsconfig + typescript dependency" | "eslint config";
}

export interface DiagnosticsDetection {
  /** The narrowest real check for this workspace, or null when none exists. */
  check: DiagnosticsCheck | null;
  /** package.json script names that exist (typecheck/lint/test presence). */
  scripts: { typecheck: boolean; lint: boolean; test: boolean };
  hasTsconfig: boolean;
  hasTypescriptDep: boolean;
  hasEslint: boolean;
}

const ESLINT_CONFIGS = [
  "eslint.config.js",
  "eslint.config.mjs",
  "eslint.config.cjs",
  "eslint.config.ts",
  ".eslintrc",
  ".eslintrc.js",
  ".eslintrc.cjs",
  ".eslintrc.json",
  ".eslintrc.yml",
  ".eslintrc.yaml",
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
 * Detects the workspace's diagnostics check (v1.4). Evidence-based only —
 * a check is reported solely because the files that define it exist:
 *  1. package.json with a `typecheck` script → `npm run typecheck`
 *     (the narrowest real check a JS/TS project defines for itself);
 *  2. else a tsconfig.json AND typescript in dependencies/devDependencies
 *     → `npx tsc --noEmit`;
 *  3. else an eslint config file (or an eslintConfig key / eslint
 *     dependency in package.json) → `npx eslint .`;
 *  4. else no check — reported honestly as "no check detected".
 * The lint/test script presence is reported alongside so callers (and
 * the UI) can describe what the project offers even when another check
 * was chosen.
 */
export async function detectDiagnostics(workspace: Workspace): Promise<DiagnosticsDetection> {
  let scripts: Record<string, unknown> = {};
  let deps: Record<string, unknown> = {};
  let hasEslintConfigKey = false;
  let pkgRaw: string | undefined;
  try {
    pkgRaw = (await workspace.readFile("package.json")).content;
  } catch {
    pkgRaw = undefined;
  }
  if (pkgRaw !== undefined) {
    try {
      const pkg = JSON.parse(pkgRaw) as {
        scripts?: Record<string, unknown>;
        dependencies?: Record<string, unknown>;
        devDependencies?: Record<string, unknown>;
        eslintConfig?: unknown;
      };
      if (pkg.scripts && typeof pkg.scripts === "object") scripts = pkg.scripts;
      deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
      hasEslintConfigKey = pkg.eslintConfig !== undefined;
    } catch {
      scripts = {}; // malformed package.json: no script-based detection
      deps = {};
    }
  }
  const has = (name: string): boolean => typeof scripts[name] === "string";
  const presence = { typecheck: has("typecheck"), lint: has("lint"), test: has("test") };
  const hasTsconfig = await fileExists(workspace, "tsconfig.json");
  const hasTypescriptDep = typeof deps["typescript"] === "string";
  let hasEslint = hasEslintConfigKey || typeof deps["eslint"] === "string";
  if (!hasEslint) {
    for (const cfg of ESLINT_CONFIGS) {
      if (await fileExists(workspace, cfg)) {
        hasEslint = true;
        break;
      }
    }
  }

  let check: DiagnosticsCheck | null = null;
  if (presence.typecheck) {
    check = {
      command: "npm",
      args: ["run", "typecheck"],
      label: "npm run typecheck",
      source: "package.json script",
    };
  } else if (hasTsconfig && hasTypescriptDep) {
    check = {
      command: "npx",
      args: ["tsc", "--noEmit"],
      label: "npx tsc --noEmit",
      source: "tsconfig + typescript dependency",
    };
  } else if (presence.lint) {
    // The project's own lint script is its eslint wiring — narrower and
    // more truthful than a bare `npx eslint .` guess.
    check = {
      command: "npm",
      args: ["run", "lint"],
      label: "npm run lint",
      source: "package.json script",
    };
  } else if (hasEslint) {
    check = {
      command: "npx",
      args: ["eslint", "."],
      label: "npx eslint .",
      source: "eslint config",
    };
  }
  return { check, scripts: presence, hasTsconfig, hasTypescriptDep, hasEslint };
}
