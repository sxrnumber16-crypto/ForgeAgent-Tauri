import { ForgeError } from "../shared/errors.js";
import type {
  CompletionRequest,
  CompletionResponse,
  ConnectionReport,
  ModelProvider,
  ToolCallRequest,
} from "./types.js";

function mockUsage(req: CompletionRequest): number {
  const chars = req.messages.reduce((n, m) => n + m.content.length, 0);
  return Math.ceil(chars / 4);
}

export type MockStep =
  | { type: "text"; text: string }
  | { type: "tool_calls"; calls: Array<{ name: string; arguments: unknown }> }
  | { type: "error"; message: string };

/**
 * Scripted provider used ONLY by tests and the CLI's explicitly-labelled
 * `--mock` path. It is never presented as a real model: its connection
 * report and id say "mock" in plain language.
 */
export class MockProvider implements ModelProvider {
  readonly id = "mock";
  readonly isLocal = true;
  readonly requests: CompletionRequest[] = [];
  private steps: MockStep[];

  constructor(steps: MockStep[]) {
    this.steps = [...steps];
  }

  async testConnection(): Promise<ConnectionReport> {
    return {
      ok: true,
      providerId: this.id,
      isLocal: true,
      baseUrl: "mock://local",
      model: "mock-model",
      models: ["mock-model"],
      toolCalling: "supported",
      warnings: ["This is the scripted MOCK provider, not a real model."],
      latencyMs: 0,
    };
  }

  async complete(req: CompletionRequest): Promise<CompletionResponse> {
    this.requests.push(req);
    const step = this.steps.shift();
    if (!step) {
      return { text: "Mock provider: no more scripted steps.", toolCalls: [] };
    }
    if (step.type === "error") {
      throw new ForgeError("PROVIDER_ERROR", step.message);
    }
    if (step.type === "text") {
      return { text: step.text, toolCalls: [], usage: { totalTokens: mockUsage(req) } };
    }
    const toolCalls: ToolCallRequest[] = step.calls.map((c, i) => ({
      id: `mock_call_${i}`,
      name: c.name,
      arguments: c.arguments,
    }));
    return { text: null, toolCalls, usage: { totalTokens: mockUsage(req) } };
  }

  /** Streaming variant: replays the scripted step, emitting any text in
   * word-sized deltas first (mirrors how a real SSE adapter behaves). */
  async completeStreaming(
    req: CompletionRequest,
    _signal: AbortSignal | undefined,
    onTextDelta: (delta: string) => void,
  ): Promise<CompletionResponse> {
    const res = await this.complete(req);
    if (res.text) {
      const parts = res.text.match(/\S+\s*/g) ?? [res.text];
      for (const p of parts) onTextDelta(p);
    }
    return res;
  }
}
