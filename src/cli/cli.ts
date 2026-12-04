import { createInterface } from "node:readline/promises";
import { startServer, type RunningServer } from "../server/main.js";

/**
 * ForgeAgent CLI — a thin client of the same server core the desktop
 * shell and web UI use (the OpenCode client–server model). `run` either
 * attaches to a running server (--server) or boots an ephemeral one
 * in-process and still talks to it over real HTTP + SSE, so the CLI can
 * never drift from the server's behaviour.
 */

interface RpcError {
  code: string;
  message: string;
}

type RpcResult<T> = { ok: true; data: T } | { ok: false; error: RpcError };

class ServerClient {
  constructor(
    private readonly baseUrl: string,
    private readonly token?: string,
  ) {}

  async rpc<T>(method: string, payload: unknown = {}): Promise<T> {
    const res = await fetch(`${this.baseUrl}/api/rpc/${method}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(this.token ? { "x-forge-token": this.token } : {}),
      },
      body: JSON.stringify(payload),
    });
    const body = (await res.json()) as RpcResult<T>;
    if (!body.ok) throw new Error(`${body.error.code}: ${body.error.message}`);
    return body.data;
  }

  /** Subscribes to the SSE event stream; returns a close function. */
  connectEvents(onEvent: (channel: string, payload: unknown) => void | Promise<void>): () => void {
    const controller = new AbortController();
    const url = `${this.baseUrl}/api/events${this.token ? `?token=${encodeURIComponent(this.token)}` : ""}`;
    void (async () => {
      try {
        const res = await fetch(url, { signal: controller.signal });
        if (!res.ok || !res.body) return;
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = "";
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          let idx = buffer.indexOf("\n\n");
          while (idx >= 0) {
            const block = buffer.slice(0, idx);
            buffer = buffer.slice(idx + 2);
            let channel = "message";
            let data = "";
            for (const line of block.split("\n")) {
              if (line.startsWith("event: ")) channel = line.slice(7).trim();
              else if (line.startsWith("data: ")) data += line.slice(6);
            }
            if (data) {
              try {
                await onEvent(channel, JSON.parse(data) as unknown);
              } catch {
                // A malformed frame never kills the client loop.
              }
            }
            idx = buffer.indexOf("\n\n");
          }
        }
      } catch {
        // Aborted or server went away — the run command notices via its
        // own completion tracking and reports honestly.
      }
    })();
    return () => controller.abort();
  }
}

function parseFlags(args: string[]): { positional: string[]; flags: Map<string, string | true> } {
  const positional: string[] = [];
  const flags = new Map<string, string | true>();
  for (let i = 0; i < args.length; i++) {
    const a = args[i] as string;
    if (a.startsWith("--")) {
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith("--")) {
        flags.set(a, next);
        i++;
      } else {
        flags.set(a, true);
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

const HELP = `ForgeAgent (Tauri rebuild) — local-first AI coding agent

Usage:
  forgeagent serve [--port 4096] [--host 127.0.0.1] [--token <t>]
      Start the server core (the desktop shell runs this as a sidecar).
  forgeagent run <task...> [--cwd <path>] [--plan] [--yes]
             [--server <url>] [--token <t>] [--db <path>]
             [--base-url <url>] [--model <id>] [--api-key <key>]
      Run one task in a workspace and stream the result. Without
      --server an ephemeral server is started for the run. Approvals
      prompt on a TTY and are denied when unattended, unless --yes.
  forgeagent sessions [--server <url>] [--token <t>] [--db <path>]
      List recorded sessions.
  forgeagent models [--base-url <url>] [--model <id>] [--api-key <key>]
             [--db <path>]
      Test the configured provider endpoint and list its models.
  forgeagent version

Environment: FORGEAGENT_PROVIDER_URL, FORGEAGENT_MODEL, FORGEAGENT_API_KEY,
FORGEAGENT_DB, FORGEAGENT_PORT, FORGEAGENT_TOKEN (same as the old app).
`;

interface AgentEventLike {
  type: string;
  name?: string;
  ok?: boolean;
  message?: string;
  detail?: string;
}

async function cmdRun(args: string[]): Promise<number> {
  const { positional, flags } = parseFlags(args);
  const task = positional.join(" ").trim();
  if (!task) {
    console.error("run: a task is required. See `forgeagent help`.");
    return 2;
  }
  const token = (flags.get("--token") as string) || process.env["FORGEAGENT_TOKEN"];
  let ephemeral: RunningServer | undefined;
  let baseUrl = flags.get("--server") as string | undefined;
  if (!baseUrl) {
    ephemeral = startServer({
      port: 0,
      ...(flags.get("--db") ? { dbPath: flags.get("--db") as string } : {}),
      ...(token ? { token } : {}),
    });
    baseUrl = ephemeral.url;
  }
  const client = new ServerClient(baseUrl, token);
  const autoYes = flags.get("--yes") === true;
  const rl = process.stdin.isTTY
    ? createInterface({ input: process.stdin, output: process.stderr })
    : null;

  let exitCode = 1;
  let finished = false;
  let resolveDone: (() => void) | undefined;
  const donePromise = new Promise<void>((r) => (resolveDone = r));

  const closeEvents = client.connectEvents(async (channel, payload) => {
    if (channel === "agent:event") {
      const push = payload as { runId: string; event: AgentEventLike };
      const e = push.event;
      if (e.type === "text_delta" && e.message) {
        process.stdout.write(e.message);
      } else if (e.type === "tool_call") {
        console.error(`\n[tool] ${e.name ?? ""} ${e.detail ? e.detail.slice(0, 300) : ""}`);
      } else if (e.type === "tool_result") {
        console.error(`[result] ${e.name ?? ""} ${e.ok ? "ok" : "FAILED"}`);
      } else if (e.type === "steering") {
        console.error(`[steering] ${e.message ?? ""}`);
      } else if (e.type === "step_retry") {
        // The partial text above was abandoned mid-stream; the step is
        // being re-issued, so its replacement text follows.
        console.error(`\n[retry] ${e.message ?? ""}`);
      } else if (e.type === "provider_error") {
        console.error(`[provider error] ${e.message ?? ""}`);
      }
    } else if (channel === "approval:request") {
      const req = payload as { approvalId: string; tool: string; summary: string };
      let approved = false;
      if (autoYes) {
        approved = true;
        console.error(`[approval] auto-approved (--yes): ${req.summary}`);
      } else if (rl) {
        const answer = await rl.question(`Approve? ${req.summary} [y/N] `);
        approved = /^y(es)?$/i.test(answer.trim());
      } else {
        console.error(`[approval] denied (unattended): ${req.summary}`);
      }
      await client.rpc("approval:respond", { approvalId: req.approvalId, approved });
    } else if (channel === "question:request") {
      const req = payload as {
        questionId: string;
        question: string;
        options?: string[];
        allowFreeText: boolean;
      };
      let answer: string | null = null;
      if (rl) {
        const opts = req.options?.length ? ` (${req.options.join(" / ")})` : "";
        const text = await rl.question(`Question: ${req.question}${opts}\nAnswer (empty cancels): `);
        answer = text.trim() ? text.trim() : null;
      } else {
        console.error(`[question] unanswered (unattended): ${req.question}`);
      }
      await client.rpc("question:respond", { questionId: req.questionId, answer });
    } else if (channel === "agent:done") {
      const push = payload as {
        runId: string;
        result: {
          finalText: string;
          stopReason: string;
          iterations: number;
          toolCalls: Array<{ name: string; ok: boolean }>;
          checks: { status: string; attempts: number };
          context?: { percent: number; estimatedTokens: number; contextWindow: number };
        };
      };
      const r = push.result;
      // The final text already streamed as deltas when the provider
      // supports streaming; print it whole only if nothing streamed.
      console.error(
        `\n[done] stop=${r.stopReason} iterations=${r.iterations} tools=${r.toolCalls.length} ` +
          `checks=${r.checks.status} (${r.checks.attempts} run)` +
          (r.context
            ? ` context=${r.context.estimatedTokens}/${r.context.contextWindow} tok (${r.context.percent}%)`
            : ""),
      );
      exitCode = r.stopReason === "final" ? 0 : 1;
      finished = true;
      resolveDone?.();
    }
  });

  try {
    const cwd = (flags.get("--cwd") as string) || process.cwd();
    await client.rpc("workspace:openPath", { path: cwd });
    const patch: Record<string, string> = {};
    if (flags.get("--base-url")) patch["provider.baseUrl"] = flags.get("--base-url") as string;
    if (flags.get("--model")) patch["provider.model"] = flags.get("--model") as string;
    if (Object.keys(patch).length > 0) await client.rpc("settings:set", patch);
    if (flags.get("--api-key")) {
      await client.rpc("provider:setSessionApiKey", { apiKey: flags.get("--api-key") });
    }
    if (flags.get("--plan") === true) {
      await client.rpc("agent:setMode", { mode: "plan" });
    }
    await client.rpc("agent:run", { task });
    // Watchdog: if the event stream dies without a done event, do not
    // hang forever — poll the run state via audit-independent means:
    // sessions list still works; simply wait for done with a ceiling.
    const ceiling = setTimeout(() => resolveDone?.(), 30 * 60 * 1000);
    await donePromise;
    clearTimeout(ceiling);
    if (!finished) {
      console.error("[done] event stream ended before the run finished.");
      exitCode = 1;
    }
  } catch (err) {
    console.error(`run failed: ${err instanceof Error ? err.message : String(err)}`);
    exitCode = 1;
  } finally {
    closeEvents();
    rl?.close();
    ephemeral?.stop();
  }
  return exitCode;
}

async function withClient<T>(
  flags: Map<string, string | true>,
  fn: (client: ServerClient, stop: () => void) => Promise<T>,
): Promise<T> {
  const token = (flags.get("--token") as string) || process.env["FORGEAGENT_TOKEN"];
  let ephemeral: RunningServer | undefined;
  let baseUrl = flags.get("--server") as string | undefined;
  if (!baseUrl) {
    ephemeral = startServer({
      port: 0,
      ...(flags.get("--db") ? { dbPath: flags.get("--db") as string } : {}),
      ...(token ? { token } : {}),
    });
    baseUrl = ephemeral.url;
  }
  try {
    return await fn(new ServerClient(baseUrl, token), () => ephemeral?.stop());
  } finally {
    ephemeral?.stop();
  }
}

async function cmdSessions(args: string[]): Promise<number> {
  const { flags } = parseFlags(args);
  return withClient(flags, async (client) => {
    const sessions = await client.rpc<
      Array<{ id: string; createdAt: string; workspaceRoot: string | null; title: string | null }>
    >("sessions:list");
    if (sessions.length === 0) {
      console.log("No sessions recorded.");
      return 0;
    }
    for (const s of sessions) {
      console.log(`${s.id}  ${s.createdAt}  ${s.workspaceRoot ?? "(no workspace)"}  ${s.title ?? ""}`);
    }
    return 0;
  });
}

async function cmdModels(args: string[]): Promise<number> {
  const { flags } = parseFlags(args);
  return withClient(flags, async (client) => {
    const patch: Record<string, string> = {};
    if (flags.get("--base-url")) patch["provider.baseUrl"] = flags.get("--base-url") as string;
    if (flags.get("--model")) patch["provider.model"] = flags.get("--model") as string;
    if (Object.keys(patch).length > 0) await client.rpc("settings:set", patch);
    if (flags.get("--api-key")) {
      await client.rpc("provider:setSessionApiKey", { apiKey: flags.get("--api-key") });
    }
    const report = await client.rpc<{
      ok: boolean;
      baseUrl: string;
      model: string;
      models?: string[];
      error?: string;
      warnings: string[];
      latencyMs: number;
    }>("provider:test");
    console.log(`Endpoint: ${report.baseUrl} (${report.latencyMs} ms)`);
    for (const w of report.warnings) console.log(`  warning: ${w}`);
    if (!report.ok) {
      console.log(`Connection failed: ${report.error ?? "unknown error"}`);
      return 1;
    }
    console.log(`Models (${report.models?.length ?? 0}):`);
    for (const m of report.models ?? []) console.log(`  ${m}`);
    return 0;
  });
}

export async function runCli(argv: string[]): Promise<number> {
  const [cmd, ...rest] = argv;
  switch (cmd) {
    case "serve": {
      const { flags } = parseFlags(rest);
      const token = (flags.get("--token") as string) || process.env["FORGEAGENT_TOKEN"];
      const running = startServer({
        ...(flags.get("--port") ? { port: Number(flags.get("--port")) } : {}),
        ...(flags.get("--host") ? { hostname: flags.get("--host") as string } : {}),
        ...(token ? { token } : {}),
      });
      console.log(`ForgeAgent server listening at ${running.url}${token ? " (token required)" : ""}`);
      await new Promise<void>((resolve) => {
        process.on("SIGINT", () => resolve());
        process.on("SIGTERM", () => resolve());
      });
      running.stop();
      return 0;
    }
    case "run":
    case "ask":
      return cmdRun(rest);
    case "sessions":
      return cmdSessions(rest);
    case "models":
      return cmdModels(rest);
    case "version":
    case "--version":
    case "-v": {
      const pkg = (await import("../../package.json", { with: { type: "json" } })) as {
        default: { version: string };
      };
      console.log(pkg.default.version);
      return 0;
    }
    case "help":
    case "--help":
    case "-h":
    case undefined:
      console.log(HELP);
      return 0;
    default:
      console.error(`Unknown command: ${cmd}\n\n${HELP}`);
      return 2;
  }
}
