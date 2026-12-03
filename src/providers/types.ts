/**
 * Provider abstraction (PRD §6, FR-02). The agent core depends only on this
 * interface — never on a concrete vendor. Local endpoints are the default;
 * nothing in this layer can silently switch providers or endpoints.
 */
export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  /**
   * Image attachments (data URLs) carried with this message (v1.3).
   * Adapters send them as image parts; a provider/model that cannot
   * accept images rejects the request and that error surfaces as-is.
   */
  images?: string[];
  /** For role="tool": the id of the tool call this message answers. */
  toolCallId?: string;
  /** For role="tool": the tool name. */
  name?: string;
}

export interface ToolCallRequest {
  id: string;
  name: string;
  /** Parsed JSON arguments, or the raw string if the model emitted invalid JSON. */
  arguments: unknown;
}

export interface ToolDefinition {
  name: string;
  description: string;
  /** JSON Schema for the tool's arguments. */
  parameters: Record<string, unknown>;
}

/** Reasoning effort requested for a completion (v1.2). Maps to the
 * OpenAI-compatible `reasoning_effort` request field. Optional end to
 * end: when unset, the field is omitted from the request entirely —
 * many local servers and models ignore it even when sent. */
export type ReasoningEffort = "low" | "medium" | "high";

export interface CompletionRequest {
  messages: ChatMessage[];
  tools?: ToolDefinition[];
  effort?: ReasoningEffort;
}

export interface CompletionResponse {
  text: string | null;
  toolCalls: ToolCallRequest[];
  finishReason?: string;
  /** Provider-reported token usage, when the endpoint returned it (v1.3). */
  usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
}

export interface ConnectionReport {
  ok: boolean;
  providerId: string;
  /** True when the endpoint host is loopback or a private LAN address. */
  isLocal: boolean;
  baseUrl: string;
  model: string;
  /** Model ids reported by the endpoint, when it answered. */
  models?: string[];
  /**
   * Tool-calling support cannot be probed reliably from a models endpoint,
   * so adapters report "unknown" with a warning instead of guessing.
   */
  toolCalling: "supported" | "unsupported" | "unknown";
  warnings: string[];
  error?: string;
  latencyMs: number;
}

export interface ModelProvider {
  readonly id: string;
  readonly isLocal: boolean;
  testConnection(): Promise<ConnectionReport>;
  complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResponse>;
  /**
   * Optional streaming completion (v1.0 of the Tauri rebuild): text
   * deltas are delivered to `onTextDelta` as they arrive; the resolved
   * response is the fully assembled equivalent of `complete()` (text,
   * tool calls, usage). Adapters without streaming simply omit this —
   * the agent loop falls back to `complete()`.
   */
  completeStreaming?(
    req: CompletionRequest,
    signal: AbortSignal | undefined,
    onTextDelta: (delta: string) => void,
  ): Promise<CompletionResponse>;
}

/** Classifies an endpoint URL as local (loopback / private LAN) or remote. */
export function isLocalBaseUrl(baseUrl: string): boolean {
  let host: string;
  try {
    host = new URL(baseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  if (host === "localhost" || host === "::1" || host === "[::1]") return true;
  if (host === "127.0.0.1" || host.startsWith("127.")) return true;
  if (host.startsWith("10.")) return true;
  if (host.startsWith("192.168.")) return true;
  const m = /^172\.(\d{1,3})\./.exec(host);
  if (m) {
    const second = Number(m[1]);
    if (second >= 16 && second <= 31) return true;
  }
  return false;
}
