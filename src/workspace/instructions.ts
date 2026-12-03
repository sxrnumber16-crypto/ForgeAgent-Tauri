import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { LIMITS } from "../shared/limits.js";

export type InstructionSource = "global" | "parent" | "workspace" | "fallback";

export interface InstructionFile {
  /** Absolute path of the loaded file. */
  path: string;
  /** Display name: workspace-relative where possible, else the basename. */
  name: string;
  source: InstructionSource;
  chars: number;
}

export interface LoadedInstructions {
  files: InstructionFile[];
  /** Combined instruction text (budget-capped), or "" when none loaded. */
  text: string;
  truncated: boolean;
}

/**
 * Loads AGENTS.md instruction files for a workspace (v1.3):
 *  1. the global ~/.forgeagent/AGENTS.md (never created automatically),
 *  2. AGENTS.md files in parent directories from the git root down to
 *     (but excluding) the workspace root,
 *  3. the workspace-root AGENTS.md — or, only when the root has no
 *     AGENTS.md, a root CLAUDE.md (OpenCode-compatible fallback).
 * Later files come later in the combined text, so the most specific
 * (workspace) instructions are read last. The combined text is capped
 * at LIMITS.instructionsBudgetChars with an explicit truncation note.
 * Unreadable files are skipped, never fatal.
 */
export async function loadInstructions(
  workspaceRoot: string,
  opts: { homeDir?: string } = {},
): Promise<LoadedInstructions> {
  const home = opts.homeDir ?? homedir();
  const candidates: Array<{ path: string; source: InstructionSource }> = [];

  const globalPath = join(home, ".forgeagent", "AGENTS.md");
  if (existsSync(globalPath)) candidates.push({ path: globalPath, source: "global" });

  // Parent chain: walk up from the workspace's parent to the git root
  // (the first ancestor containing a .git entry), inclusive; without a
  // git root, walk to the filesystem root. Collected root-first.
  const parents: string[] = [];
  let dir = dirname(workspaceRoot);
  for (;;) {
    parents.push(dir);
    if (existsSync(join(dir, ".git"))) break;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  parents.reverse();
  for (const p of parents) {
    const f = join(p, "AGENTS.md");
    if (existsSync(f)) candidates.push({ path: f, source: "parent" });
  }

  const rootAgents = join(workspaceRoot, "AGENTS.md");
  if (existsSync(rootAgents)) {
    candidates.push({ path: rootAgents, source: "workspace" });
  } else {
    const rootClaude = join(workspaceRoot, "CLAUDE.md");
    if (existsSync(rootClaude)) candidates.push({ path: rootClaude, source: "fallback" });
  }

  const files: InstructionFile[] = [];
  const sections: string[] = [];
  for (const c of candidates) {
    try {
      const st = await stat(c.path);
      if (!st.isFile()) continue;
      const content = await readFile(c.path, "utf8");
      files.push({
        path: c.path,
        name: c.path.startsWith(workspaceRoot)
          ? c.path.slice(workspaceRoot.length).replace(/^[\\/]+/, "")
          : basename(c.path),
        source: c.source,
        chars: content.length,
      });
      sections.push(`--- ${c.path} ---\n${content}`);
    } catch {
      // Unreadable instruction file: skipped, never fatal.
    }
  }

  let text = sections.join("\n\n");
  let truncated = false;
  if (text.length > LIMITS.instructionsBudgetChars) {
    truncated = true;
    text =
      text.slice(0, LIMITS.instructionsBudgetChars) +
      "\n\n[ForgeAgent: instruction files exceeded the " +
      `${LIMITS.instructionsBudgetChars}-character budget and were truncated here.]`;
  }
  return { files, text, truncated };
}
