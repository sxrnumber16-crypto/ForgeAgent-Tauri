import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { parseRetryAfterMs, withProviderRetry, type ProviderRetryPolicy } from "./retry.js";
import {
  isLocalBaseUrl,
  type CompletionRequest,
  type CompletionResponse,
  type ConnectionReport,
  type ModelProvider,
  type ToolCallRequest,
} from "./types.js";

export interface OpenAICompatibleOptions {
  baseUrl: string;
  model: string;
  apiKey?: string;
  timeoutMs?: number;
  /** Injectable for tests; defaults to the global fetch. */
  fetchFn?: typeof fetch;
  /** Retry policy overrides (transient-failure backoff); see retry.ts. */
  retryPolicy?: Partial<ProviderRetryPolicy>;
}

interface ChatCompletionBody {
  usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
  choices?: Array<{
    finish_reason?: string;
    message?: {
      content?: string | null;
      tool_calls?: Array<{
        id?: string;
        function?: { name?: string; arguments?: string };
      }>;
    };
  }>;
}

/**
 * Adapter for any OpenAI-compatible HTTP endpoint (LM Studio, Ollama's
 * /v1 route, or a remote API the user explicitly configured). It talks only
 * to the configured baseUrl — there is no fallback endpoint anywhere.
 */
export class OpenAICompatibleProvider implements ModelProvider {
  readonly id = "openai-compatible";
  readonly isLocal: boolean;
  private readonly baseUrl: string;
  private readonly model: string;
  private readonly apiKey?: string;
  private readonly timeoutMs: number;
  private readonly fetchFn: typeof fetch;
  private readonly retryPolicy?: Partial<ProviderRetryPolicy>;

  constructor(opts: OpenAICompatibleOptions) {
    // Only http(s) endpoints are ever contacted (Milestone 5 adversarial
    // finding: file://, ftp:// etc. were previously accepted and failed
    // later with a misleading "unreachable" error). Reject anything else
    // up front with a typed error. The message names the scheme only —
    // a base URL can embed credentials in userinfo, so it is never echoed.
    let parsed: URL;
    try {
      parsed = new URL(opts.baseUrl);
    } catch {
      throw new ForgeError("INVALID_INPUT", "Provider base URL is not a valid URL.");
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      throw new ForgeError(
        "INVALID_INPUT",
        `Provider base URL must use http:// or https:// (got ${parsed.protocol}//). Local model servers (LM Studio, Ollama) and remote APIs are all http(s).`,
      );
    }
    this.baseUrl = opts.baseUrl.replace(/\/+$/, "");
    this.model = opts.model;
    if (opts.apiKey) this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs ?? LIMITS.providerTimeoutMs;
    this.fetchFn = opts.fetchFn ?? fetch;
    if (opts.retryPolicy) this.retryPolicy = opts.retryPolicy;
    this.isLocal = isLocalBaseUrl(this.baseUrl);
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = { "content-type": "application/json" };
    if (this.apiKey) h["authorization"] = `Bearer ${this.apiKey}`;
    return h;
  }

  /** Removes the configured API key from any text that might be shown or logged. */
  private redact(text: string): string {
    if (this.apiKey && text.includes(this.apiKey)) {
      return text.split(this.apiKey).join("[redacted]");
    }
    return text;
  }

  async testConnection(): Promise<ConnectionReport> {
    const started = Date.now();
    const warnings: string[] = [
      "Tool-calling support cannot be verified from the models endpoint; it is reported as unknown, not guessed.",
    ];
    if (!this.isLocal) {
      warnings.push(
        "This endpoint is REMOTE. Workspace content read by tools will be sent to it. It is used only because it was explicitly configured.",
      );
    }
    if (!this.model) {
      warnings.push("No model id configured (FORGEAGENT_MODEL is empty).");
    }
    try {
      const res = await this.fetchFn(`${this.baseUrl}/models`, {
        method: "GET",
        headers: this.headers(),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const latencyMs = Date.now() - started;
      if (!res.ok) {
        return {
          ok: false,
          providerId: this.id,
          isLocal: this.isLocal,
          baseUrl: this.baseUrl,
          model: this.model,
          toolCalling: "unknown",
          warnings,
          error: `Endpoint answered HTTP ${res.status}.`,
          latencyMs,
        };
      }
      const body = (await res.json()) as { data?: Array<{ id?: string }> };
      const models = (body.data ?? []).map((m) => m.id).filter((x): x is string => !!x);
      return {
        ok: true,
        providerId: this.id,
        isLocal: this.isLocal,
        baseUrl: this.baseUrl,
        model: this.model,
        models,
        toolCalling: "unknown",
        warnings,
        latencyMs,
      };
    } catch (err) {
      return {
        ok: false,
        providerId: this.id,
        isLocal: this.isLocal,
        baseUrl: this.baseUrl,
        model: this.model,
        toolCalling: "unknown",
        warnings,
        error: this.redact(
          `Could not reach the endpoint: ${err instanceof Error ? err.message : String(err)}`,
        ),
        latencyMs: Date.now() - started,
      };
    }
  }

  private buildPayload(req: CompletionRequest, stream: boolean): Record<string, unknown> {
    const payload: Record<string, unknown> = {
      model: this.model,
      messages: req.messages.map((m) => ({
        role: m.role,
        // Image attachments (v1.3) go as OpenAI-style content parts.
        // A model that cannot accept images rejects the request; that
        // provider error surfaces to the user — images are never
        // silently dropped here.
        content:
          m.images && m.images.length > 0
            ? [
                { type: "text", text: m.content },
                ...m.images.map((url) => ({ type: "image_url", image_url: { url } })),
              ]
            : m.content,
        ...(m.toolCallId ? { tool_call_id: m.toolCallId } : {}),
        ...(m.name ? { name: m.name } : {}),
      })),
    };
    if (req.tools && req.tools.length > 0) {
      payload["tools"] = req.tools.map((t) => ({
        type: "function",
        function: { name: t.name, description: t.description, parameters: t.parameters },
      }));
    }
    // Reasoning effort (v1.2): sent only when the user picked a level
    // other than Auto. Servers/models that do not support it ignore the
    // unknown field; nothing here retries or adapts when they reject it.
    if (req.effort) {
      payload["reasoning_effort"] = req.effort;
    }
    if (stream) {
      payload["stream"] = true;
      // Ask for a final usage chunk so the context meter keeps working
      // with streaming; servers that ignore stream_options simply omit it.
      payload["stream_options"] = { include_usage: true };
    }
    return payload;
  }

  /**
   * One single chat-completions attempt: resolves with the OK response,
   * throws a ForgeError otherwise. HTTP failures carry their status and
   * any Retry-After so the retry layer (retry.ts) can classify them;
   * the API key is redacted from every message. Retrying lives in the
   * callers — this helper never loops.
   */
  private async fetchOnce(
    payload: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const timeout = AbortSignal.timeout(this.timeoutMs);
    const combined = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res: Response;
    try {
      res = await this.fetchFn(`${this.baseUrl}/chat/completions`, {
        method: "POST",
        headers: this.headers(),
        body: JSON.stringify(payload),
        signal: combined,
      });
    } catch (err) {
      if (signal?.aborted) throw new ForgeError("ABORTED", "Provider request was cancelled.");
      throw new ForgeError(
        "PROVIDER_UNREACHABLE",
        this.redact(
          `Could not reach the model endpoint at ${this.baseUrl}: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    if (!res.ok) {
      const bodyText = await res.text().catch(() => "");
      const retryAfterMs = parseRetryAfterMs(res.headers.get("retry-after"));
      throw new ForgeError(
        "PROVIDER_ERROR",
        this.redact(`Model endpoint answered HTTP ${res.status}: ${bodyText.slice(0, 500)}`),
        { status: res.status, ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
      );
    }
    return res;
  }

  async complete(req: CompletionRequest, signal?: AbortSignal): Promise<CompletionResponse> {
    if (!this.model) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        "No model id configured. Set FORGEAGENT_MODEL to a model served by the endpoint.",
      );
    }
    const payload = this.buildPayload(req, false);
    const res = await withProviderRetry(() => this.fetchOnce(payload, signal), {
      ...(signal ? { signal } : {}),
      ...(this.retryPolicy ? { policy: this.retryPolicy } : {}),
    });
    let body: ChatCompletionBody;
    try {
      body = (await res.json()) as ChatCompletionBody;
    } catch {
      throw new ForgeError("PROVIDER_ERROR", "Model endpoint returned malformed JSON.");
    }
    const choice = body.choices?.[0];
    if (!choice?.message) {
      throw new ForgeError("PROVIDER_ERROR", "Model endpoint returned no message choice.");
    }
    const toolCalls: ToolCallRequest[] = (choice.message.tool_calls ?? []).map((tc, i) => {
      const rawArgs = tc.function?.arguments ?? "";
      let args: unknown = rawArgs;
      try {
        args = JSON.parse(rawArgs);
      } catch {
        // Keep the raw string: the agent loop validates tool arguments and
        // reports the malformed call instead of executing anything.
      }
      return { id: tc.id ?? `call_${i}`, name: tc.function?.name ?? "", arguments: args };
    });
    return {
      text: choice.message.content ?? null,
      toolCalls,
      ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}),
      ...(body.usage
        ? {
            usage: {
              ...(typeof body.usage.prompt_tokens === "number"
                ? { promptTokens: body.usage.prompt_tokens }
                : {}),
              ...(typeof body.usage.completion_tokens === "number"
                ? { completionTokens: body.usage.completion_tokens }
                : {}),
              ...(typeof body.usage.total_tokens === "number"
                ? { totalTokens: body.usage.total_tokens }
                : {}),
            },
          }
        : {}),
    };
  }

  /**
   * Streaming completion (Tauri rebuild): POSTs with `stream: true` and
   * parses the SSE chunk stream, forwarding text deltas as they arrive
   * and assembling tool calls from their indexed fragments. The resolved
   * value has exactly the same shape as `complete()`. An endpoint that
   * answers with a plain (non-SSE) JSON body is handled by parsing that
   * body whole — several local servers ignore `stream` on some routes.
   */
  async completeStreaming(
    req: CompletionRequest,
    signal: AbortSignal | undefined,
    onTextDelta: (delta: string) => void,
  ): Promise<CompletionResponse> {
    if (!this.model) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        "No model id configured. Set FORGEAGENT_MODEL to a model served by the endpoint.",
      );
    }
    const payload = this.buildPayload(req, true);
    // Retry safety: once a text delta has been handed to the caller the
    // attempt must never restart (the user would see the text twice),
    // so retries are vetoed from that point on. Failures before the
    // first delta — connect errors, retryable statuses, a stream that
    // dies before producing anything — retry per the policy.
    let emitted = false;
    return withProviderRetry(
      () =>
        this.streamAttempt(payload, signal, (delta) => {
          emitted = true;
          onTextDelta(delta);
        }),
      {
        ...(signal ? { signal } : {}),
        ...(this.retryPolicy ? { policy: this.retryPolicy } : {}),
        canRetry: () => !emitted,
      },
    );
  }

  /** One streaming attempt; retrying is completeStreaming's job. */
  private async streamAttempt(
    payload: Record<string, unknown>,
    signal: AbortSignal | undefined,
    onTextDelta: (delta: string) => void,
  ): Promise<CompletionResponse> {
    const res = await this.fetchOnce(payload, signal);
    const contentType = res.headers.get("content-type") ?? "";
    if (!res.body || !contentType.includes("text/event-stream")) {
      // Non-streaming answer: parse it exactly like complete() would.
      const body = (await res.json().catch(() => null)) as ChatCompletionBody | null;
      const choice = body?.choices?.[0];
      if (!choice?.message) {
        throw new ForgeError("PROVIDER_ERROR", "Model endpoint returned no message choice.");
      }
      const text = choice.message.content ?? null;
      if (text) onTextDelta(text);
      const toolCalls: ToolCallRequest[] = (choice.message.tool_calls ?? []).map((tc, i) => {
        const rawArgs = tc.function?.arguments ?? "";
        let args: unknown = rawArgs;
        try {
          args = JSON.parse(rawArgs);
        } catch {
          // Raw string kept; the agent loop reports malformed calls.
        }
        return { id: tc.id ?? `call_${i}`, name: tc.function?.name ?? "", arguments: args };
      });
      return {
        text,
        toolCalls,
        ...(choice.finish_reason ? { finishReason: choice.finish_reason } : {}),
        ...(body?.usage
          ? {
              usage: {
                ...(typeof body.usage.prompt_tokens === "number"
                  ? { promptTokens: body.usage.prompt_tokens }
                  : {}),
                ...(typeof body.usage.completion_tokens === "number"
                  ? { completionTokens: body.usage.completion_tokens }
                  : {}),
                ...(typeof body.usage.total_tokens === "number"
                  ? { totalTokens: body.usage.total_tokens }
                  : {}),
              },
            }
          : {}),
      };
    }

    interface PartialCall {
      id?: string;
      name: string;
      args: string;
    }
    const partials = new Map<number, PartialCall>();
    let text = "";
    let finishReason: string | undefined;
    let usage: CompletionResponse["usage"];
    const decoder = new TextDecoder();
    let buffer = "";
    const handleData = (data: string): void => {
      if (data === "[DONE]") return;
      let chunk: {
        choices?: Array<{
          finish_reason?: string;
          delta?: {
            content?: string | null;
            tool_calls?: Array<{
              index?: number;
              id?: string;
              function?: { name?: string; arguments?: string };
            }>;
          };
        }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      try {
        chunk = JSON.parse(data) as typeof chunk;
      } catch {
        return; // Keep-alive comments / partial lines are not fatal.
      }
      if (chunk.usage) {
        usage = {
          ...(typeof chunk.usage.prompt_tokens === "number"
            ? { promptTokens: chunk.usage.prompt_tokens }
            : {}),
          ...(typeof chunk.usage.completion_tokens === "number"
            ? { completionTokens: chunk.usage.completion_tokens }
            : {}),
          ...(typeof chunk.usage.total_tokens === "number"
            ? { totalTokens: chunk.usage.total_tokens }
            : {}),
        };
      }
      const choice = chunk.choices?.[0];
      if (!choice) return;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta;
      if (!delta) return;
      if (typeof delta.content === "string" && delta.content.length > 0) {
        text += delta.content;
        onTextDelta(delta.content);
      }
      for (const tc of delta.tool_calls ?? []) {
        const idx = tc.index ?? 0;
        const cur = partials.get(idx) ?? { name: "", args: "" };
        if (tc.id) cur.id = tc.id;
        if (tc.function?.name) cur.name = tc.function.name;
        if (tc.function?.arguments) cur.args += tc.function.arguments;
        partials.set(idx, cur);
      }
    };
    try {
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (line.startsWith("data:")) handleData(line.slice(5).trim());
          nl = buffer.indexOf("\n");
        }
      }
      const tail = buffer.trim();
      if (tail.startsWith("data:")) handleData(tail.slice(5).trim());
    } catch (err) {
      if (signal?.aborted) throw new ForgeError("ABORTED", "Provider request was cancelled.");
      // A dropped stream is a transport failure: retryable while no
      // delta was emitted (completeStreaming's canRetry enforces that).
      throw new ForgeError(
        "PROVIDER_UNREACHABLE",
        this.redact(
          `Streaming response failed: ${err instanceof Error ? err.message : String(err)}`,
        ),
      );
    }
    const toolCalls: ToolCallRequest[] = [...partials.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, p], i) => {
        let args: unknown = p.args;
        try {
          args = JSON.parse(p.args);
        } catch {
          // Raw string kept; the agent loop reports malformed calls.
        }
        return { id: p.id ?? `call_${i}`, name: p.name, arguments: args };
      });
    return {
      text: text.length > 0 ? text : null,
      toolCalls,
      ...(finishReason ? { finishReason } : {}),
      ...(usage ? { usage } : {}),
    };
  }
}
