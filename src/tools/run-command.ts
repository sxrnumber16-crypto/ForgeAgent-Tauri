import { spawn, type ChildProcess } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join } from "node:path";
import { z } from "zod";
import {
  commandApprovalPolicy,
  outsideReferencedPaths,
  referencedPaths,
} from "../agent/approval-policy.js";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { isEscapeError, isSecretPath, lexicalAbsolutePath } from "../workspace/paths.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    command: z.string().min(1).max(500),
    args: z.array(z.string().max(2000)).max(64).optional(),
    cwd: z.string().min(1).max(500).optional(),
    timeoutMs: z.number().int().positive().max(LIMITS.commandTimeoutMs).optional(),
    reason: z.string().max(500).optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export type CommandRiskLevel = "standard" | "elevated";

/**
 * Machine-readable risk categories. The approval policy
 * (src/agent/approval-policy.ts) keys its ask/auto decision off these:
 * install, publish, privilege, download_exec, credential, disk,
 * shutdown, and upload always ask; deletion and destructive ask only
 * when they reach outside the workspace.
 */
export type CommandCategory =
  | "install"
  | "publish"
  | "privilege"
  | "download_exec"
  | "credential"
  | "disk"
  | "shutdown"
  | "upload"
  | "deletion"
  | "destructive";

export interface CommandRisk {
  level: CommandRiskLevel;
  reasons: string[];
  categories: CommandCategory[];
}

const EXECUTABLE_SUFFIX = /\.(exe|cmd|bat|com|ps1)$/i;

function executableName(command: string): string {
  return basename(command).toLowerCase().replace(EXECUTABLE_SUFFIX, "");
}

function hasShortFlag(args: string[], letters: string): boolean {
  return args.some((a) => /^-[a-z]+$/i.test(a) && [...letters].some((l) => a.includes(l)));
}

/**
 * Classifies a command for the approval policy and prompt (PRD FR-06;
 * categories extended in v1.2 for the smart approval policy). The
 * classifier never blocks anything itself: it reports a level, human
 * reasons, and machine categories; src/agent/approval-policy.ts decides
 * from those (plus the paths the command references) whether the user
 * must approve. Package installs are "install" category — under the
 * v1.2 policy they always ask, because they run third-party code and
 * change the machine, unlike the build/test loop's own commands.
 */
export function classifyCommand(command: string, args: string[]): CommandRisk {
  const reasons: string[] = [];
  const categories = new Set<CommandCategory>();
  const flag = (reason: string, category: CommandCategory): void => {
    reasons.push(reason);
    categories.add(category);
  };
  const exe = executableName(command);
  const lowerArgs = args.map((a) => a.toLowerCase());
  const joined = lowerArgs.join(" ");
  const sub = lowerArgs[0] ?? "";

  // Broad / recursive / forced deletion.
  if (
    exe === "rm" &&
    (hasShortFlag(lowerArgs, "r") ||
      hasShortFlag(lowerArgs, "f") ||
      lowerArgs.includes("--recursive") ||
      lowerArgs.includes("--force"))
  ) {
    flag("recursive or forced deletion (rm)", "deletion");
  }
  if (
    (exe === "del" || exe === "erase") &&
    (lowerArgs.includes("/s") || lowerArgs.includes("/q"))
  ) {
    flag("recursive or quiet deletion (del /s /q)", "deletion");
  }
  if ((exe === "rmdir" || exe === "rd") && lowerArgs.includes("/s")) {
    flag("recursive directory deletion (rmdir /s)", "deletion");
  }
  if (
    (joined.includes("remove-item") || exe === "remove-item") &&
    (joined.includes("-recurse") || joined.includes("-force"))
  ) {
    flag("recursive or forced deletion (Remove-Item)", "deletion");
  }

  // Disk / format tools.
  if (
    exe === "format" ||
    exe === "diskpart" ||
    exe === "dd" ||
    exe.startsWith("mkfs") ||
    exe === "fdisk" ||
    exe === "parted"
  ) {
    flag("disk or format tool", "disk");
  }

  // Privilege escalation.
  if (["sudo", "runas", "su", "doas", "pkexec"].includes(exe)) {
    flag("privilege escalation", "privilege");
  }

  // Shutdown / reboot.
  if (["shutdown", "reboot", "halt", "poweroff"].includes(exe)) {
    flag("shutdown or reboot", "shutdown");
  }

  // Credential / secret access: naming a secret file, a credential store,
  // or dumping the whole environment.
  const namesSecret = args.some((a) => {
    const base = basename(a.replace(/\\/g, "/"));
    return isSecretPath(base) || base === ".env" || a.toLowerCase().includes("credential");
  });
  if (namesSecret || joined.includes("id_rsa") || joined.includes("id_ed25519")) {
    flag("names a secret file or credential store", "credential");
  }
  if ((exe === "env" || exe === "printenv") && args.length === 0) {
    flag("dumps the full process environment", "credential");
  }
  if (exe === "set" && args.length === 0) {
    flag("dumps the full shell environment", "credential");
  }
  if (
    ["cmdkey", "secret-tool"].includes(exe) ||
    (exe === "security" && lowerArgs.includes("find-generic-password"))
  ) {
    flag("accesses an OS credential store", "credential");
  }

  // Package installs / adds (v1.2): npm/pnpm/yarn/bun install|add,
  // pip install, gem/bundle install, cargo add|install, go get|install,
  // and the OS package managers. A -g/--global flag on any of these is
  // the same category — it is already covered by the subcommand match.
  const nodePm = ["npm", "pnpm", "bun"].includes(exe) && ["install", "add", "i"].includes(sub);
  const yarnAdd =
    exe === "yarn" &&
    (sub === "add" || sub === "install" || (sub === "global" && lowerArgs[1] === "add"));
  const pipInstall =
    (["pip", "pip3"].includes(exe) && sub === "install") ||
    (["python", "python3", "py"].includes(exe) &&
      lowerArgs[0] === "-m" &&
      lowerArgs[1] === "pip" &&
      lowerArgs[2] === "install");
  const rubyInstall = ["gem", "bundle"].includes(exe) && sub === "install";
  const cargoInstall = exe === "cargo" && (sub === "add" || sub === "install");
  const goInstall = exe === "go" && (sub === "get" || sub === "install");
  const osInstall =
    (["apt", "apt-get", "brew", "choco", "scoop"].includes(exe) && sub === "install") ||
    (exe === "winget" && (sub === "install" || sub === "add"));
  if (nodePm || yarnAdd || pipInstall || rubyInstall || cargoInstall || goInstall || osInstall) {
    flag("package install or add (runs third-party code, changes the machine)", "install");
  }

  // Publishing / deploy (v1.2): anything that sends work off this machine.
  if (["npm", "pnpm", "yarn", "bun"].includes(exe) && sub === "publish") {
    flag("publishes a package", "publish");
  }
  if (exe === "docker" && sub === "push") {
    flag("pushes a container image", "publish");
  }
  if (exe === "gh" && sub === "release") {
    flag("creates or uploads a GitHub release", "publish");
  }
  if (
    ["vercel", "netlify", "firebase", "wrangler", "flyctl", "fly", "heroku", "surge"].includes(
      exe,
    ) &&
    (lowerArgs.includes("deploy") || lowerArgs.length === 0)
  ) {
    flag("deploys to a remote service", "publish");
  }

  // Download-and-execute (v1.2): a shell handed remote content, a piped
  // download, or PowerShell Invoke-Expression over fetched content.
  // (ForgeAgent itself never uses a shell; these patterns appear inside
  // `bash -c "…"` / `powershell -Command "…"` argument strings.)
  const hasUrl = lowerArgs.some((a) => a.includes("http://") || a.includes("https://"));
  if (["sh", "bash", "zsh", "dash"].includes(exe) && hasUrl) {
    flag("shell executing remote content", "download_exec");
  }
  if (
    (joined.includes("curl") || joined.includes("wget")) &&
    (joined.includes("| sh") ||
      joined.includes("|sh") ||
      joined.includes("| bash") ||
      joined.includes("|bash") ||
      joined.includes("$("))
  ) {
    flag("download piped into a shell", "download_exec");
  }
  if (
    joined.includes("invoke-expression") ||
    joined.includes("downloadstring") ||
    (["powershell", "pwsh"].includes(exe) &&
      hasUrl &&
      (joined.includes("iex") || joined.includes("invoke-restmethod") || joined.includes("irm")))
  ) {
    flag("Invoke-Expression on remote content", "download_exec");
  }

  // Destructive git operations (history rewrite / work discard / publish).
  if (exe === "git" && lowerArgs.length > 0) {
    if (sub === "push") flag("git push publishes history", "publish");
    if (sub === "reset" && lowerArgs.includes("--hard")) {
      flag("git reset --hard discards work", "destructive");
    }
    if (sub === "clean" && hasShortFlag(lowerArgs.slice(1), "f")) {
      flag("git clean -f deletes untracked files", "destructive");
    }
    if (sub === "checkout" && lowerArgs.includes("--") && lowerArgs.includes(".")) {
      flag("git checkout -- . discards local changes", "destructive");
    }
    if (sub === "branch" && lowerArgs.includes("-d")) {
      flag("git branch -D force-deletes a branch", "destructive");
    }
  }

  // Network tools carrying an upload payload (plain downloads stay standard).
  // Note: curl's upload flag is the capital "-F" (--form); the lowercase
  // "-f" is --fail and is NOT an upload, so case matters for that one flag.
  if (exe === "curl" || exe === "wget") {
    const hasUpload = args.some((a) => {
      const la = a.toLowerCase();
      return (
        la === "-d" ||
        la === "-t" ||
        la.startsWith("--data") ||
        la.startsWith("--upload-file") ||
        a === "-F" ||
        la === "--form" ||
        la.startsWith("--form=")
      );
    });
    if (hasUpload) flag("network request with an upload payload", "upload");
  }

  return {
    level: reasons.length > 0 ? "elevated" : "standard",
    reasons,
    categories: [...categories],
  };
}

const SENSITIVE_ENV_NAME = /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i;

/**
 * Builds the child environment from the current process environment with
 * every variable whose name looks like a key, token, secret, password or
 * credential REMOVED (PRD §11: never expose environment secrets). This
 * keeps values such as FORGEAGENT_API_KEY out of the child process and
 * therefore out of anything it prints. Values are never logged.
 */
export function buildChildEnv(source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [name, value] of Object.entries(source)) {
    if (SENSITIVE_ENV_NAME.test(name)) continue;
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export interface SpawnTarget {
  command: string;
  args: string[];
  /** Extra environment variables the resolved spawn needs (Electron-as-node). */
  envPatch?: Record<string, string>;
}

/** First existing regular file among the candidates, else null. */
async function firstExistingFile(candidates: string[]): Promise<string | null> {
  for (const candidate of candidates) {
    try {
      const st = await stat(candidate);
      if (st.isFile()) return candidate;
    } catch {
      // Not there (or not stat-able): keep looking.
    }
  }
  return null;
}

function windowsPathDirs(env: NodeJS.ProcessEnv): string[] {
  const raw = env["PATH"] ?? env["Path"] ?? "";
  return raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function windowsPathExts(env: NodeJS.ProcessEnv): string[] {
  const raw = env["PATHEXT"] ?? env["PathExt"] ?? ".COM;.EXE;.BAT;.CMD";
  const exts = raw
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0)
    .map((s) => (s.startsWith(".") ? s : `.${s}`));
  return exts.length > 0 ? exts : [".COM", ".EXE", ".BAT", ".CMD"];
}

/**
 * Locates the executable file a Windows command refers to. A command with
 * a directory component is resolved against the working directory; a bare
 * name is searched through PATH only (never the working directory — a
 * workspace must not be able to plant a fake `npm.exe`), trying PATHEXT
 * extensions per directory, matching Windows' own search order.
 */
async function findWindowsExecutable(
  command: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string | null> {
  const base = basename(command);
  const hasExt = /\.[^\\/]+$/.test(base);
  const names = hasExt
    ? [base]
    : [...windowsPathExts(env).map((e) => base + e.toLowerCase()), base];
  if (/[\\/]/.test(command)) {
    const dir = dirname(isAbsolute(command) ? command : join(cwd, command));
    return firstExistingFile(names.map((n) => join(dir, n)));
  }
  const candidates: string[] = [];
  for (const dir of windowsPathDirs(env)) {
    for (const name of names) candidates.push(join(dir, name));
  }
  return firstExistingFile(candidates);
}

// Batch references the shim's folder as %dp0%\ (plain) or %~dp0\
// (tilde form — note it has no closing %). Both are matched.
const CMD_SHIM_JS = /%~?dp0%?\\([^"\r\n]+?\.(?:cjs|mjs|js))"/gi;
const SH_SHIM_JS = /"\$basedir\/([^"\r\n]+?\.(?:cjs|mjs|js))"/gi;

/**
 * Extracts the JavaScript entry a Node.js shim invokes, as a path
 * relative to the shim's own directory. npm's `.cmd` shims reference it
 * via `%dp0%` (`"%dp0%\..\pkg\bin\entry.cjs"`, or inside a quoted SET
 * assignment); the POSIX `sh` shims npm writes alongside use
 * `"$basedir/../pkg/bin/entry.cjs"`. When several entries appear
 * (npm.cmd names npm-prefix.js in a SET line before npm-cli.js), the
 * LAST one wins — the actual invocation is what runs the tool.
 * Pure and exported for tests.
 */
export function shimJsEntryFromText(text: string): string | null {
  let found: string | null = null;
  for (const re of [CMD_SHIM_JS, SH_SHIM_JS]) {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      if (m[1]) found = m[1];
    }
  }
  return found;
}

/** The Node executable to run a shim's JS entry with. */
async function nodeExecutableFor(shimDir: string): Promise<SpawnTarget> {
  // Mirrors the shims' own logic: a node.exe sitting next to the shim
  // (the standard Node install layout, where npm.cmd lives) wins.
  const sibling = join(shimDir, "node.exe");
  if (await firstExistingFile([sibling])) return { command: sibling, args: [] };
  // Under Electron, process.execPath is the app binary; ELECTRON_RUN_AS_NODE
  // makes it behave as plain Node. Under plain Node (CLI, tests) it IS node.
  const versions = process.versions as NodeJS.ProcessVersions & { electron?: string };
  if (versions.electron) {
    return { command: process.execPath, args: [], envPatch: { ELECTRON_RUN_AS_NODE: "1" } };
  }
  return { command: process.execPath, args: [] };
}

/** Resolves a Node.js shim file (.cmd/.bat or extensionless) to its JS entry. */
async function nodeShimEntry(shimFile: string): Promise<string | null> {
  const shimDir = dirname(shimFile);
  const base = basename(shimFile)
    .toLowerCase()
    .replace(/\.(cmd|bat)$/i, "");
  // npm/npx are bundled with Node at a deterministic location relative
  // to their .cmd shims — in the Node install dir AND in a standalone
  // %APPDATA%\npm install the layout is node_modules/npm/bin/<tool>-cli.js.
  if (base === "npm" || base === "npx") {
    const entry = join(
      shimDir,
      "node_modules",
      "npm",
      "bin",
      base === "npm" ? "npm-cli.js" : "npx-cli.js",
    );
    if (await firstExistingFile([entry])) return entry;
  }
  let text: string;
  try {
    text = (await readFile(shimFile)).subarray(0, 64 * 1024).toString("utf8");
  } catch {
    return null;
  }
  if (!/\.(cmd|bat)$/i.test(shimFile)) {
    // An extensionless file whose shebang names node IS the script
    // (hand-written .bin tools, test fixtures). An npm `sh` shim instead
    // points at the real entry, extracted below.
    const firstLine = text.split("\n", 1)[0] ?? "";
    if (/^#!.*\bnode\b/.test(firstLine) && !/^#!.*\b(?:sh|bash|zsh)\b/.test(firstLine)) {
      return shimFile;
    }
  }
  const rel = shimJsEntryFromText(text);
  if (!rel) return null;
  const entry = join(shimDir, rel);
  return (await firstExistingFile([entry])) ? entry : null;
}

/**
 * Windows spawn resolution (v1.6.1). ForgeAgent always spawns with
 * `shell: false` — arguments are never interpreted by a shell. On
 * Windows that collides with how the Node ecosystem is installed:
 * `npm`, `npx` and every `node_modules/.bin` tool are `.cmd` batch
 * shims, and since the CVE-2024-27980 fix Node refuses to spawn
 * `.cmd`/`.bat` files without a shell (`spawn EINVAL`). The commands
 * therefore failed to START on Windows while working on Linux, where
 * the same shims are kernel-executed shebang scripts.
 *
 * The fix keeps `shell: false` and resolves instead:
 *  - a real `.exe`/`.com` is spawned directly;
 *  - a Node.js shim (npm, npx, .bin tools) is run as
 *    `node <the shim's own JS entry>` — exactly what the shim itself
 *    would have executed;
 *  - a genuine batch program (not a Node shim) is refused with a typed
 *    error: it cannot run without a shell, and ForgeAgent never uses
 *    one. Nothing is silently rerouted through cmd.exe.
 * On every other platform this is a pass-through.
 */
export async function resolveSpawnTarget(
  command: string,
  args: string[],
  opts: { cwd: string; env: NodeJS.ProcessEnv },
): Promise<SpawnTarget> {
  if (process.platform !== "win32") return { command, args };
  if (/\.(exe|com)$/i.test(command)) return { command, args };
  const found = await findWindowsExecutable(command, opts.cwd, opts.env);
  if (!found) return { command, args }; // spawn produces its usual ENOENT
  if (/\.(exe|com)$/i.test(found)) return { command: found, args };
  const isBatch = /\.(cmd|bat)$/i.test(found);
  const isExtensionless = !/\.[^\\/]+$/.test(basename(found));
  if (isBatch || isExtensionless) {
    const entry = await nodeShimEntry(found);
    if (entry) {
      const node = await nodeExecutableFor(dirname(found));
      return {
        command: node.command,
        args: [entry, ...args],
        ...(node.envPatch ? { envPatch: node.envPatch } : {}),
      };
    }
    if (isBatch) {
      throw new ForgeError(
        "COMMAND_ERROR",
        `"${command}" resolved to the Windows batch file ${found}, which is not a Node.js shim. ForgeAgent never runs commands through a shell, and batch files cannot run without one — run the underlying .exe or script instead.`,
      );
    }
  }
  return { command: found, args };
}

/** Kills a spawned process and its whole tree, on both Windows and POSIX. */
function killProcessTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32") {
    // taskkill /T kills the tree rooted at the pid; /F forces termination.
    const killer = spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], {
      shell: false,
      stdio: "ignore",
    });
    killer.on("error", () => child.kill("SIGKILL"));
    return;
  }
  // The child was spawned detached on POSIX, so it leads its own process
  // group; killing the negative pid kills the whole group.
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

class OutputCollector {
  private chunks: Buffer[] = [];
  private kept = 0;
  truncated = false;

  constructor(private readonly cap: number) {}

  push(chunk: Buffer): void {
    if (this.kept >= this.cap) {
      this.truncated = true;
      return; // keep draining the pipe, but store nothing more
    }
    const room = this.cap - this.kept;
    if (chunk.length > room) {
      this.chunks.push(chunk.subarray(0, room));
      this.kept += room;
      this.truncated = true;
    } else {
      this.chunks.push(chunk);
      this.kept += chunk.length;
    }
  }

  text(): string {
    return Buffer.concat(this.chunks, this.kept).toString("utf8");
  }
}

export interface RunCommandData {
  command: string;
  args: string[];
  /**
   * Working directory, forward slashes: workspace-relative ("" = root)
   * for in-workspace runs; the absolute path when an approved
   * outside-workspace cwd was used.
   */
  cwd: string;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  aborted: boolean;
  durationMs: number;
  startedAt: string;
  stdout: string;
  stderr: string;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
  risk: CommandRisk;
}

/**
 * Terminal execution under the smart approval policy (PRD FR-06; policy
 * revised in v1.2 — see src/agent/approval-policy.ts). Safety choices,
 * all deliberate and documented:
 *  - spawn with `shell: false`: the command is an executable name/path and
 *    args are a separate array, so shell metacharacters in arguments are
 *    NEVER interpreted by a shell.
 *  - The approval POLICY decides per command: workspace-local, non-
 *    installing commands run without a prompt; installs, publishing,
 *    privilege escalation, download-and-execute, credential access, and
 *    anything referencing paths outside the workspace ask first, with a
 *    request showing the exact command, args, cwd and classification.
 *    Strict mode asks for every command. Either way the decision —
 *    auto or user, granted or denied — is written to the audit trail.
 *  - cwd is resolved through the workspace sandbox; an outside cwd is
 *    only used after an approved outside_access request.
 *  - The child environment has secret-named variables stripped.
 *  - stdout/stderr are captured separately with per-stream byte caps;
 *    timeout and caller cancellation kill the whole process tree.
 * A non-zero exit code is a normal result (data), not a tool error — the
 * build/test loop needs the real output either way. Timeouts likewise
 * return a result with `timedOut: true` rather than throwing.
 */
export const runCommandTool: Tool<Input, RunCommandData> = {
  name: "run_command",
  description:
    "Run a terminal command inside the workspace. No shell is used: the command is an executable plus a separate argument array. Workspace-local build/test/git/file commands run directly; installs, publishing, privilege escalation, download-and-execute, and commands touching paths outside the workspace ask the user for approval first. Returns exit code, timedOut flag, and capped stdout/stderr.",
  risk: "execute",
  schema,
  parameters: {
    type: "object",
    properties: {
      command: { type: "string", description: "Executable name or path (no shell syntax)" },
      args: { type: "array", items: { type: "string" } },
      cwd: { type: "string", description: "Workspace-relative working directory" },
      timeoutMs: { type: "number", description: "Timeout in milliseconds (capped)" },
      reason: { type: "string", description: "Why this command is being run" },
    },
    required: ["command"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    const args = input.args ?? [];
    // Resolve the working directory through the sandbox. An escaping cwd
    // is not an immediate refusal under the v1.2 policy: it becomes an
    // outside_access approval, and the command only runs there if the
    // user grants it.
    let cwdAbs: string;
    let cwdRel: string;
    let cwdOutside = false;
    try {
      const r = ctx.workspace.resolve(input.cwd ?? ".");
      cwdAbs = r.abs;
      cwdRel = r.rel;
    } catch (err) {
      if (!isEscapeError(err)) throw err;
      cwdAbs = lexicalAbsolutePath(ctx.workspace.root, input.cwd ?? ".");
      cwdRel = cwdAbs.split("\\").join("/");
      cwdOutside = true;
    }
    const risk = classifyCommand(input.command, args);
    const timeoutMs = Math.min(input.timeoutMs ?? LIMITS.commandTimeoutMs, LIMITS.commandTimeoutMs);
    const commandLine = [input.command, ...args].join(" ");

    const outsidePaths = outsideReferencedPaths(referencedPaths(args), cwdAbs, ctx.workspace.root);
    if (cwdOutside) outsidePaths.unshift(cwdAbs);
    const outcome = commandApprovalPolicy({
      risk,
      outsidePaths,
      strict: ctx.policy?.strictApprovals ?? false,
    });
    const cwdDisplay = cwdOutside ? cwdAbs : cwdRel === "" ? "(workspace root)" : cwdRel;

    if (outcome.needsApproval) {
      const approved = await ctx.approvals({
        tool: "run_command",
        ...(outsidePaths.length > 0 ? { kind: "outside_access" } : {}),
        summary: `Run command: ${commandLine}`,
        detail: [
          `Command: ${commandLine}`,
          `Working directory: ${cwdDisplay}`,
          `Risk: ${risk.level}${risk.reasons.length > 0 ? ` — ${risk.reasons.join("; ")}` : ""}`,
          `Approval required: ${outcome.reasons.join("; ")}`,
          `Timeout: ${timeoutMs} ms`,
          ...(input.reason ? [`Reason: ${input.reason}`] : []),
        ].join("\n"),
      });
      ctx.store.recordAudit({
        sessionId: ctx.sessionId,
        kind: "approval",
        tool: "run_command",
        summary: approved ? `Approved command: ${commandLine}` : `Denied command: ${commandLine}`,
        ok: approved,
        detail: {
          decision: "user",
          granted: approved,
          risk: risk.level,
          reasons: risk.reasons,
          policy: outcome.reasons,
          cwd: cwdRel,
        },
      });
      if (!approved) {
        throw new ForgeError(
          "APPROVAL_DENIED",
          `The user did not approve running: ${commandLine}. Nothing was executed.`,
        );
      }
    } else {
      ctx.store.recordAudit({
        sessionId: ctx.sessionId,
        kind: "approval",
        tool: "run_command",
        summary: `Auto-approved command: ${commandLine}`,
        ok: true,
        detail: {
          decision: "auto",
          risk: risk.level,
          reasons: risk.reasons,
          policy: outcome.reasons,
          cwd: cwdRel,
        },
      });
    }
    if (cwdOutside) {
      const st = await stat(cwdAbs).catch(() => null);
      if (!st || !st.isDirectory()) {
        throw new ForgeError(
          "COMMAND_ERROR",
          `The approved working directory does not exist or is not a folder: ${cwdAbs}`,
        );
      }
    }

    // Windows: resolve npm/npx/.bin batch shims to the Node entry they
    // wrap (see resolveSpawnTarget) — still `shell: false` throughout.
    const childEnv = buildChildEnv();
    const target = await resolveSpawnTarget(input.command, args, { cwd: cwdAbs, env: childEnv });
    const spawnEnv = target.envPatch ? { ...childEnv, ...target.envPatch } : childEnv;

    const startedAt = new Date();
    const result = await new Promise<RunCommandData>((resolvePromise, rejectPromise) => {
      const child = spawn(target.command, target.args, {
        cwd: cwdAbs,
        shell: false,
        env: spawnEnv,
        // Own process group on POSIX so the timeout can kill the tree.
        detached: process.platform !== "win32",
        windowsHide: true,
      });
      const stdout = new OutputCollector(LIMITS.maxCommandOutputBytes);
      const stderr = new OutputCollector(LIMITS.maxCommandOutputBytes);
      child.stdout?.on("data", (c: Buffer) => stdout.push(c));
      child.stderr?.on("data", (c: Buffer) => stderr.push(c));

      let timedOut = false;
      let aborted = false;
      let settled = false;
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessTree(child);
      }, timeoutMs);
      const onAbort = () => {
        aborted = true;
        killProcessTree(child);
      };
      if (ctx.signal) {
        if (ctx.signal.aborted) onAbort();
        else ctx.signal.addEventListener("abort", onAbort, { once: true });
      }

      child.on("error", (err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        rejectPromise(
          new ForgeError(
            "COMMAND_ERROR",
            `Could not start command "${input.command}": ${err.message}`,
          ),
        );
      });
      child.on("close", (code, signal) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        ctx.signal?.removeEventListener("abort", onAbort);
        resolvePromise({
          command: input.command,
          args,
          cwd: cwdRel,
          // When we terminated the process ourselves (timeout/abort) there is
          // no genuine exit code: Windows reports 1 for a taskkill-ed process
          // while POSIX reports null + signal. Normalise to null so results
          // are identical across platforms.
          exitCode: timedOut || aborted ? null : code,
          signal,
          timedOut,
          aborted,
          durationMs: Date.now() - startedAt.getTime(),
          startedAt: startedAt.toISOString(),
          stdout: stdout.text(),
          stderr: stderr.text(),
          stdoutTruncated: stdout.truncated,
          stderrTruncated: stderr.truncated,
          risk,
        });
      });
    });

    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "tool_call",
      tool: "run_command",
      summary: `Command finished: ${commandLine} (exit ${result.exitCode ?? "killed"})`,
      ok: result.exitCode === 0 && !result.timedOut,
      detail: {
        exitCode: result.exitCode,
        timedOut: result.timedOut,
        aborted: result.aborted,
        durationMs: result.durationMs,
        risk: result.risk.level,
      },
    });
    return result;
  },
};
