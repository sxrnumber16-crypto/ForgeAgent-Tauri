import { spawn, type ChildProcess } from "node:child_process";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { buildChildEnv, resolveSpawnTarget } from "../tools/run-command.js";
import type { McpServerConfig, McpToolInfo } from "./types.js";

/**
 * A minimal MCP client (v1.5) over two transports sharing one JSON-RPC
 * core:
 *  - stdio: the server is spawned as a child process (no shell; the
 *    child environment is the secret-stripped environment plus the
 *    server's configured env) and spoken to with newline-delimited
 *    JSON-RPC over its stdin/stdout.
 *  - streamable HTTP: JSON-RPC POSTs to the configured URL, carrying
 *    the Mcp-Session-Id header the server issues at initialize; a
 *    response may be plain JSON or an SSE stream.
 *
 * Lifecycle: connect() performs initialize + notifications/initialized
 * + tools/list. A process exit, spawn failure, protocol error or
 * timeout fails the client with a typed MCP_ERROR; the manager marks
 * the server failed and offers Restart. close() kills the child (stdio)
 * or best-effort DELETEs the session (HTTP).
 */

const PROTOCOL_VERSION = "2024-11-05";

interface JsonRpcResponse {
  id?: number | string;
  result?: unknown;
  error?: { code?: number; message?: string };
}

type Pending = {
  resolve: (v: unknown) => void;
  reject: (e: ForgeError) => void;
  timer: NodeJS.Timeout;
};

function asRecord(v: unknown): Record<string, unknown> | null {
  return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : null;
}

/** Flattens an MCP tools/call result into text the model can read. */
export function mcpResultText(result: unknown): { text: string; isError: boolean } {
  const rec = asRecord(result);
  if (!rec) return { text: JSON.stringify(result ?? null), isError: false };
  const isError = rec["isError"] === true;
  const content = rec["content"];
  if (Array.isArray(content)) {
    const parts: string[] = [];
    for (const item of content) {
      const it = asRecord(item);
      if (!it) continue;
      if (it["type"] === "text" && typeof it["text"] === "string") parts.push(it["text"]);
      else parts.push(JSON.stringify(it).slice(0, 2000));
    }
    if (parts.length > 0) return { text: parts.join("\n"), isError };
  }
  if (typeof rec["text"] === "string") return { text: rec["text"], isError };
  return { text: JSON.stringify(rec).slice(0, 8000), isError };
}

export class McpClient {
  private readonly config: McpServerConfig;
  private child: ChildProcess | null = null;
  private buffer = "";
  private nextId = 1;
  private readonly pending = new Map<number, Pending>();
  private failed: ForgeError | null = null;
  private sessionId: string | null = null;
  tools: McpToolInfo[] = [];

  constructor(config: McpServerConfig) {
    this.config = config;
  }

  get name(): string {
    return this.config.name;
  }

  /** Throws the recorded failure when the transport has died. */
  private assertAlive(): void {
    if (this.failed) throw this.failed;
  }

  private failAll(err: ForgeError): void {
    if (!this.failed) this.failed = err;
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(this.failed);
    }
    this.pending.clear();
  }

  private send(message: Record<string, unknown>): void {
    const line = JSON.stringify(message);
    if (this.config.transport === "stdio") {
      this.assertAlive();
      if (!this.child?.stdin?.writable) {
        throw new ForgeError(
          "MCP_ERROR",
          `MCP server "${this.config.name}" is not running (no writable stdin).`,
        );
      }
      this.child.stdin.write(line + "\n");
      return;
    }
    // HTTP requests are one-shot POSTs; notifications are fire-and-forget.
    void this.postHttp(message).catch(() => undefined);
  }

  private request(method: string, params?: unknown): Promise<unknown> {
    this.assertAlive();
    const id = this.nextId++;
    if (this.config.transport === "http") {
      return this.postHttp({
        jsonrpc: "2.0",
        id,
        method,
        ...(params !== undefined ? { params } : {}),
      }).then((res) => this.unwrap(res, method));
    }
    return new Promise<unknown>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(
          new ForgeError(
            "MCP_ERROR",
            `MCP server "${this.config.name}" did not answer "${method}" within ${LIMITS.mcpTimeoutMs} ms.`,
          ),
        );
      }, LIMITS.mcpTimeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.send({ jsonrpc: "2.0", id, method, ...(params !== undefined ? { params } : {}) });
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof ForgeError ? err : new ForgeError("MCP_ERROR", String(err)));
      }
    });
  }

  private unwrap(res: JsonRpcResponse | null, method: string): unknown {
    if (!res) {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${this.config.name}" returned no response for "${method}".`,
      );
    }
    if (res.error) {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${this.config.name}" returned an error for "${method}": ${res.error.message ?? `code ${res.error.code ?? "?"}`}`,
      );
    }
    return res.result;
  }

  /** One streamable-HTTP JSON-RPC round trip; handles JSON and SSE bodies. */
  private async postHttp(message: Record<string, unknown>): Promise<JsonRpcResponse | null> {
    const url = this.config.url;
    if (!url) throw new ForgeError("MCP_ERROR", `MCP server "${this.config.name}" has no URL.`);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), LIMITS.mcpTimeoutMs);
    let res: Response;
    try {
      res = await fetch(url, {
        method: "POST",
        signal: controller.signal,
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
          ...(this.sessionId ? { "mcp-session-id": this.sessionId } : {}),
        },
        body: JSON.stringify(message),
      });
    } catch (err) {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${this.config.name}" HTTP request failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    } finally {
      clearTimeout(timer);
    }
    const sid = res.headers.get("mcp-session-id");
    if (sid) this.sessionId = sid;
    if (message["id"] === undefined) return null; // notification: no body expected
    if (!res.ok) {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${this.config.name}" answered HTTP ${res.status} for "${String(message["method"])}".`,
      );
    }
    const text = await res.text();
    const contentType = res.headers.get("content-type") ?? "";
    if (contentType.includes("text/event-stream")) {
      // SSE: the response is the data: line whose id matches ours.
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        try {
          const parsed = JSON.parse(line.slice(5).trim()) as JsonRpcResponse;
          if (parsed.id === message["id"]) return parsed;
        } catch {
          continue;
        }
      }
      return null;
    }
    if (!text.trim()) return null;
    try {
      return JSON.parse(text) as JsonRpcResponse;
    } catch {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${this.config.name}" returned a non-JSON response.`,
      );
    }
  }

  private onStdoutData(chunk: Buffer): void {
    this.buffer += chunk.toString("utf8");
    let idx: number;
    while ((idx = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line) this.onMessage(line);
    }
  }

  private onMessage(line: string): void {
    let msg: JsonRpcResponse & { method?: string; params?: unknown };
    try {
      msg = JSON.parse(line) as typeof msg;
    } catch {
      return; // Non-JSON noise on stdout: ignore, never fatal by itself.
    }
    if (msg.method && msg.id !== undefined) {
      // Server → client request: only ping is answered; anything else
      // gets a method-not-found error, per the protocol.
      const reply =
        msg.method === "ping"
          ? { jsonrpc: "2.0", id: msg.id, result: {} }
          : {
              jsonrpc: "2.0",
              id: msg.id,
              error: { code: -32601, message: `ForgeAgent does not implement ${msg.method}` },
            };
      try {
        this.child?.stdin?.write(JSON.stringify(reply) + "\n");
      } catch {
        // Server is going away; its exit handler records the failure.
      }
      return;
    }
    if (msg.id === undefined) return; // notification: nothing to do
    const p = typeof msg.id === "number" ? this.pending.get(msg.id) : undefined;
    if (!p) return;
    this.pending.delete(msg.id as number);
    clearTimeout(p.timer);
    try {
      p.resolve(this.unwrap(msg, "response"));
    } catch (err) {
      p.reject(err as ForgeError);
    }
  }

  async connect(): Promise<McpToolInfo[]> {
    if (this.config.transport === "stdio") {
      const command = this.config.command;
      if (!command) {
        throw new ForgeError("MCP_ERROR", `MCP server "${this.config.name}" has no command.`);
      }
      const env: NodeJS.ProcessEnv = {
        ...buildChildEnv(),
        ...(this.config.env ?? {}),
      };
      // Windows: configured commands are commonly `npx …` / npm .bin
      // shims, which are .cmd batch files that cannot be spawned with
      // shell: false — resolve them to the Node entry they wrap, the
      // same way run_command does (still no shell anywhere).
      let target;
      try {
        target = await resolveSpawnTarget(command, this.config.args ?? [], {
          cwd: process.cwd(),
          env,
        });
      } catch (err) {
        throw new ForgeError(
          "MCP_ERROR",
          `MCP server "${this.config.name}" failed to start (${command}): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
      const child = spawn(target.command, target.args, {
        shell: false,
        env: target.envPatch ? { ...env, ...target.envPatch } : env,
        stdio: ["pipe", "pipe", "pipe"],
        windowsHide: true,
      });
      this.child = child;
      child.stdout?.on("data", (c: Buffer) => this.onStdoutData(c));
      child.stderr?.on("data", () => undefined); // drained, never logged (may contain env echoes)
      child.on("error", (err) => {
        this.failAll(
          new ForgeError(
            "MCP_ERROR",
            `MCP server "${this.config.name}" failed to start (${command}): ${err.message}`,
          ),
        );
      });
      child.on("exit", (code, signal) => {
        this.failAll(
          new ForgeError(
            "MCP_ERROR",
            `MCP server "${this.config.name}" exited (code ${code ?? "none"}${signal ? `, signal ${signal}` : ""}). Restart it from Settings → MCP.`,
          ),
        );
      });
    }
    const initResult = await this.request("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "ForgeAgent", version: "1.5.0" },
    });
    void initResult;
    this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    const listResult = await this.request("tools/list", {});
    const rec = asRecord(listResult);
    const rawTools = Array.isArray(rec?.["tools"]) ? (rec["tools"] as unknown[]) : [];
    this.tools = rawTools.flatMap((t) => {
      const tr = asRecord(t);
      if (!tr || typeof tr["name"] !== "string") return [];
      return [
        {
          name: tr["name"],
          description: typeof tr["description"] === "string" ? tr["description"] : "",
          inputSchema: asRecord(tr["inputSchema"]) ?? { type: "object", properties: {} },
        },
      ];
    });
    return this.tools;
  }

  async callTool(
    tool: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    this.assertAlive();
    const result = await this.request("tools/call", { name: tool, arguments: args });
    return mcpResultText(result);
  }

  async close(): Promise<void> {
    if (this.config.transport === "http") {
      if (this.sessionId && this.config.url) {
        try {
          await fetch(this.config.url, {
            method: "DELETE",
            headers: { "mcp-session-id": this.sessionId },
          });
        } catch {
          // Best effort: the session expires server-side on its own.
        }
      }
      this.sessionId = null;
      return;
    }
    const child = this.child;
    this.child = null;
    if (child && child.exitCode === null) {
      try {
        child.stdin?.end();
      } catch {
        // Already gone.
      }
      child.kill("SIGTERM");
      // Give it a moment, then force it — children never outlive the app.
      setTimeout(() => {
        if (child.exitCode === null) child.kill("SIGKILL");
      }, 500).unref();
    }
    this.failAll(new ForgeError("MCP_ERROR", `MCP server "${this.config.name}" was closed.`));
  }
}
