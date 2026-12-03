/**
 * MCP (Model Context Protocol) client types (v1.5). A server config is
 * what the user enters in Settings → MCP and what is persisted in the
 * settings store: for stdio, a command + args + env; for streamable
 * HTTP, a URL. Env values live ONLY in this config (the user's own
 * local settings database) — they are never written to the audit trail
 * or logs (see SECURITY.md).
 */
export interface McpServerConfig {
  /** Display + namespacing name: tools become mcp__<name>__<tool>. */
  name: string;
  transport: "stdio" | "http";
  /** stdio: executable to spawn (no shell). */
  command?: string;
  /** stdio: argument array for the command. */
  args?: string[];
  /** Environment variables for the server process (stdio) — never logged. */
  env?: Record<string, string>;
  /** http: the streamable-HTTP endpoint URL. */
  url?: string;
  /** Trusted servers' tool calls are auto-approved (approval policy). */
  trusted: boolean;
}

/** Server names become part of tool names, so they stay identifier-safe. */
export const MCP_SERVER_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}$/;

export interface McpToolInfo {
  name: string;
  description: string;
  /** The server's JSON Schema for the tool's arguments. */
  inputSchema: Record<string, unknown>;
}

export type McpServerState = "stopped" | "starting" | "ready" | "failed";

export interface McpServerStatus {
  name: string;
  state: McpServerState;
  trusted: boolean;
  transport: "stdio" | "http";
  /** Tools the server reported at connect time (empty unless ready). */
  tools: McpToolInfo[];
  /** Typed failure message when state is "failed" (never contains env values). */
  error?: string;
}

/** The namespaced tool name exposed to the model for one MCP tool. */
export function mcpToolName(server: string, tool: string): string {
  return `mcp__${server}__${tool}`;
}

/** Splits a namespaced name back into server + tool; null when malformed. */
export function parseMcpToolName(name: string): { server: string; tool: string } | null {
  if (!name.startsWith("mcp__")) return null;
  const rest = name.slice("mcp__".length);
  const sep = rest.indexOf("__");
  if (sep <= 0 || sep === rest.length - 2) return null;
  return { server: rest.slice(0, sep), tool: rest.slice(sep + 2) };
}
