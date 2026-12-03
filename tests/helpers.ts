import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { approveAllApprovals, type ApprovalHandler } from "../src/policy/policy.js";
import { ForgeStore } from "../src/storage/db.js";
import { PlanStore } from "../src/tools/plan.js";
import { ProposalStore } from "../src/tools/proposals.js";
import type { ToolContext } from "../src/tools/types.js";
import { Workspace } from "../src/workspace/workspace.js";

export interface TempWorkspace {
  root: string;
  cleanup: () => Promise<void>;
}

/**
 * Removes a temp workspace tree, tolerating Windows file-lock lag.
 *
 * On Windows a just-closed handle is released asynchronously: a
 * bun:sqlite database (or a just-stopped server's files) can keep the
 * temp dir locked for a short while after close(), and a single rm
 * then fails with EBUSY. Every test closes its stores/servers before
 * cleanup, so the lock is transient — retry briefly with a short delay.
 * If the tree is still locked after all retries on Windows, tolerate
 * it: the directory lives under the OS temp area, which the CI runner
 * discards anyway. On POSIX a failed removal is a real problem and
 * still throws.
 */
async function removeTree(root: string): Promise<void> {
  let lastErr: unknown;
  for (let attempt = 0; attempt < 10; attempt++) {
    try {
      await rm(root, { recursive: true, force: true });
      return;
    } catch (err) {
      lastErr = err;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  if (process.platform !== "win32") throw lastErr;
}

/** Creates a real temp directory populated with the given relative files. */
export async function makeTempWorkspace(
  files: Record<string, string> = {},
): Promise<TempWorkspace> {
  // Canonicalise the root the same way the product does (Workspace.open
  // realpaths every root). On Windows runners tmpdir() hands back the
  // 8.3 short form (C:\Users\RUNNER~1\...) while realpath yields the
  // long form — tests that compare a product-returned root against
  // ws.root must compare canonical-to-canonical.
  const root = await realpath(await mkdtemp(join(tmpdir(), "forgeagent-test-")));
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(root, rel);
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, content, "utf8");
  }
  return {
    root,
    cleanup: () => removeTree(root),
  };
}

export interface TestContext {
  ctx: ToolContext;
  store: ForgeStore;
}

export interface MakeContextOptions {
  /** v1.2: Strict mode — every edit and command asks (pre-v1.2 behaviour). */
  strictApprovals?: boolean;
  /** v1.2: skills directory for the load_skill tool / system manifest. */
  skillsDir?: string;
  disabledSkills?: string[];
  /** v1.3: ask_user handler. */
  askUser?: ToolContext["askUser"];
  /** v1.3: loaded AGENTS.md instructions. */
  instructions?: ToolContext["instructions"];
  /** v1.3: shared plan store (defaults to a fresh one). */
  plan?: ToolContext["plan"];
  /** v1.5: provider for the task tool / agent runs. */
  provider?: ToolContext["provider"];
  /** v1.5: MCP manager. */
  mcp?: ToolContext["mcp"];
  /** v1.5: formatters.auto (default on). */
  formatterAuto?: boolean;
  /** v1.5: composer mode. */
  mode?: ToolContext["mode"];
}

/** Builds a ToolContext over a real workspace with an in-memory audit DB. */
export async function makeContext(
  root: string,
  approvals: ApprovalHandler = approveAllApprovals,
  opts: MakeContextOptions = {},
): Promise<TestContext> {
  const workspace = await Workspace.open(root);
  const store = new ForgeStore(":memory:");
  const sessionId = store.createSession(workspace.root, "test");
  const ctx: ToolContext = {
    workspace,
    store,
    sessionId,
    approvals,
    proposals: new ProposalStore(),
    policy: { strictApprovals: opts.strictApprovals ?? false },
    plan: opts.plan ?? new PlanStore(),
    ...(opts.askUser ? { askUser: opts.askUser } : {}),
    ...(opts.instructions ? { instructions: opts.instructions } : {}),
    ...(opts.skillsDir
      ? { skills: { dir: opts.skillsDir, disabled: new Set(opts.disabledSkills ?? []) } }
      : {}),
    ...(opts.provider ? { provider: opts.provider } : {}),
    ...(opts.mcp ? { mcp: opts.mcp } : {}),
    ...(opts.mode ? { mode: opts.mode } : {}),
    formatter: { auto: opts.formatterAuto ?? true },
  };
  return { ctx, store };
}
