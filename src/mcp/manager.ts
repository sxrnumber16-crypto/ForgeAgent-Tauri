import { ForgeError, toForgeError } from "../shared/errors.js";
import type { ToolDefinition } from "../providers/types.js";
import { McpClient } from "./client.js";
import { mcpToolName, type McpServerConfig, type McpServerStatus } from "./types.js";

interface ServerEntry {
  config: McpServerConfig;
  client: McpClient | null;
  state: "stopped" | "starting" | "ready" | "failed";
  error?: string;
  starting: Promise<void> | null;
}

/**
 * Owns the configured MCP servers for one host context (desktop core or
 * CLI invocation). Servers start LAZILY: nothing spawns until the first
 * agent run asks for the tool definitions (or a call arrives). A server
 * that fails to start, or crashes mid-run, is marked failed with the
 * typed error and stays failed until restart() (Settings → MCP) or a
 * config change. closeAll() runs on app exit and workspace close, so
 * server processes never outlive the app.
 */
export class McpManager {
  private servers = new Map<string, ServerEntry>();

  /** Replaces the configured set; changed/removed servers are closed. */
  setServers(configs: McpServerConfig[]): void {
    const next = new Map<string, ServerEntry>();
    for (const config of configs) {
      const prev = this.servers.get(config.name);
      if (prev && JSON.stringify(prev.config) === JSON.stringify(config)) {
        next.set(config.name, prev);
      } else {
        if (prev?.client) void prev.client.close();
        next.set(config.name, { config, client: null, state: "stopped", starting: null });
      }
    }
    for (const [name, entry] of this.servers) {
      if (!next.has(name) && entry.client) void entry.client.close();
    }
    this.servers = next;
  }

  configs(): McpServerConfig[] {
    return [...this.servers.values()].map((e) => e.config);
  }

  configFor(name: string): McpServerConfig | undefined {
    return this.servers.get(name)?.config;
  }

  status(): McpServerStatus[] {
    return [...this.servers.values()].map((e) => ({
      name: e.config.name,
      state: e.state,
      trusted: e.config.trusted,
      transport: e.config.transport,
      tools: e.client?.tools ?? [],
      ...(e.error ? { error: e.error } : {}),
    }));
  }

  /** Starts a server if needed; resolves when ready, rejects typed when failed. */
  async ensureStarted(name: string): Promise<McpClient> {
    const entry = this.servers.get(name);
    if (!entry) {
      throw new ForgeError("MCP_ERROR", `No MCP server named "${name}" is configured.`);
    }
    if (entry.state === "ready" && entry.client) return entry.client;
    if (entry.state === "failed") {
      throw new ForgeError(
        "MCP_ERROR",
        `MCP server "${name}" is in a failed state: ${entry.error ?? "unknown error"} Restart it from Settings → MCP.`,
      );
    }
    if (!entry.starting) {
      entry.state = "starting";
      const client = new McpClient(entry.config);
      entry.client = client;
      entry.starting = client
        .connect()
        .then(() => {
          entry.state = "ready";
          delete entry.error;
        })
        .catch((err: unknown) => {
          const fe = toForgeError(err);
          entry.state = "failed";
          entry.error = fe.message;
          void client.close();
          throw fe;
        })
        .finally(() => {
          entry.starting = null;
        });
    }
    await entry.starting;
    if (!entry.client || entry.state !== "ready") {
      throw new ForgeError("MCP_ERROR", `MCP server "${name}" did not become ready.`);
    }
    return entry.client;
  }

  /**
   * Tool definitions for the agent loop, namespaced mcp__<server>__<tool>.
   * Starting every configured server is attempted; a server that fails
   * is marked failed and contributes no tools — the run continues with
   * the rest (the failure is visible in Settings → MCP, not silent).
   */
  async toolDefinitions(): Promise<ToolDefinition[]> {
    const defs: ToolDefinition[] = [];
    for (const entry of this.servers.values()) {
      try {
        const client = await this.ensureStarted(entry.config.name);
        for (const tool of client.tools) {
          defs.push({
            name: mcpToolName(entry.config.name, tool.name),
            description:
              `[MCP server "${entry.config.name}"] ${tool.description || tool.name}`.slice(0, 1000),
            parameters: tool.inputSchema,
          });
        }
      } catch {
        // Marked failed on the entry; see status().
      }
    }
    return defs;
  }

  async callTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<{ text: string; isError: boolean }> {
    const client = await this.ensureStarted(server);
    try {
      return await client.callTool(tool, args);
    } catch (err) {
      // A failed call may mean the transport died: reflect that in status.
      const entry = this.servers.get(server);
      if (entry && entry.state === "ready") {
        entry.state = "failed";
        entry.error = toForgeError(err).message;
      }
      throw err;
    }
  }

  /** Closes and re-starts one server (Settings → MCP Restart action). */
  async restart(name: string): Promise<McpServerStatus> {
    const entry = this.servers.get(name);
    if (!entry) {
      throw new ForgeError("MCP_ERROR", `No MCP server named "${name}" is configured.`);
    }
    if (entry.client) await entry.client.close();
    entry.client = null;
    entry.state = "stopped";
    delete entry.error;
    entry.starting = null;
    try {
      await this.ensureStarted(name);
    } catch {
      // Status now carries the failure; restarting is a status query too.
    }
    const s = this.status().find((x) => x.name === name);
    if (!s) throw new ForgeError("MCP_ERROR", `No MCP server named "${name}" is configured.`);
    return s;
  }

  /** Kills every server process/session. Called on app exit + workspace close. */
  async closeAll(): Promise<void> {
    const closings: Array<Promise<void>> = [];
    for (const entry of this.servers.values()) {
      if (entry.client) closings.push(entry.client.close());
      entry.client = null;
      entry.state = "stopped";
      entry.starting = null;
    }
    await Promise.allSettled(closings);
  }
}
