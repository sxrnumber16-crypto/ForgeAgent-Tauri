import { describe, expect, test } from "bun:test";
import { ForgeError } from "../src/shared/errors.js";
import { OpenAICompatibleProvider } from "../src/providers/openai-compatible.js";
import {
  isRetryableProviderError,
  parseRetryAfterMs,
  retryDelayMs,
  withProviderRetry,
  DEFAULT_PROVIDER_RETRY,
} from "../src/providers/retry.js";

const noSleep = { sleep: async () => {} };
const fastPolicy = { baseDelayMs: 1, maxDelayMs: 2, maxRetries: 4, ...noSleep };

describe("provider retry classification", () => {
  test("retryable: 429, 5xx, unreachable; not: 4xx, aborted, statusless", () => {
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "x", { status: 429 }))).toBe(
      true,
    );
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "x", { status: 503 }))).toBe(
      true,
    );
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "x", { status: 529 }))).toBe(
      true,
    );
    expect(isRetryableProviderError(new ForgeError("PROVIDER_UNREACHABLE", "x"))).toBe(true);
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "x", { status: 401 }))).toBe(
      false,
    );
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "x", { status: 400 }))).toBe(
      false,
    );
    expect(isRetryableProviderError(new ForgeError("PROVIDER_ERROR", "malformed"))).toBe(false);
    expect(isRetryableProviderError(new ForgeError("ABORTED", "x"))).toBe(false);
  });

  test("delays grow exponentially, are capped, and honour Retry-After within its cap", () => {
    const policy = { ...DEFAULT_PROVIDER_RETRY, random: () => 1 }; // jitter factor 1.0
    const plain = new ForgeError("PROVIDER_UNREACHABLE", "x");
    expect(retryDelayMs(1, plain, policy)).toBe(1000);
    expect(retryDelayMs(2, plain, policy)).toBe(2000);
    expect(retryDelayMs(3, plain, policy)).toBe(4000);
    expect(retryDelayMs(4, plain, policy)).toBe(8000);
    expect(retryDelayMs(5, plain, policy)).toBe(8000);
    const ra = new ForgeError("PROVIDER_ERROR", "x", { status: 429, retryAfterMs: 5000 });
    expect(retryDelayMs(1, ra, policy)).toBe(5000);
    const raHuge = new ForgeError("PROVIDER_ERROR", "x", { status: 429, retryAfterMs: 999_000 });
    expect(retryDelayMs(1, raHuge, policy)).toBe(policy.maxRetryAfterMs);
  });

  test("parseRetryAfterMs handles seconds, dates, and garbage", () => {
    expect(parseRetryAfterMs("2")).toBe(2000);
    expect(parseRetryAfterMs(null)).toBeUndefined();
    expect(parseRetryAfterMs("nonsense")).toBeUndefined();
    const future = new Date(Date.now() + 3000).toUTCString();
    const parsed = parseRetryAfterMs(future);
    expect(parsed).toBeGreaterThan(0);
    expect(parsed).toBeLessThanOrEqual(3000);
  });
});

describe("withProviderRetry", () => {
  test("succeeds after transient failures and stops at maxRetries", async () => {
    let calls = 0;
    const flaky = async () => {
      calls++;
      if (calls < 3) throw new ForgeError("PROVIDER_ERROR", "busy", { status: 503 });
      return "ok";
    };
    await expect(withProviderRetry(flaky, { policy: fastPolicy })).resolves.toBe("ok");
    expect(calls).toBe(3);

    calls = 0;
    const always = async () => {
      calls++;
      throw new ForgeError("PROVIDER_ERROR", "busy", { status: 503 });
    };
    await expect(withProviderRetry(always, { policy: fastPolicy })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(calls).toBe(1 + fastPolicy.maxRetries);
  });

  test("non-retryable errors and canRetry vetoes throw immediately", async () => {
    let calls = 0;
    const bad = async () => {
      calls++;
      throw new ForgeError("PROVIDER_ERROR", "unauthorized", { status: 401 });
    };
    await expect(withProviderRetry(bad, { policy: fastPolicy })).rejects.toMatchObject({
      code: "PROVIDER_ERROR",
    });
    expect(calls).toBe(1);

    calls = 0;
    const flaky = async () => {
      calls++;
      throw new ForgeError("PROVIDER_UNREACHABLE", "down");
    };
    await expect(
      withProviderRetry(flaky, { policy: fastPolicy, canRetry: () => false }),
    ).rejects.toMatchObject({ code: "PROVIDER_UNREACHABLE" });
    expect(calls).toBe(1);
  });
});

describe("OpenAICompatibleProvider retry integration", () => {
  const okBody = () =>
    Response.json({
      choices: [{ finish_reason: "stop", message: { content: "done" } }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
    });

  test("complete() retries a 429 and then succeeds", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return calls === 1 ? new Response("slow down", { status: 429 }) : okBody();
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:9/v1",
      model: "m",
      fetchFn,
      retryPolicy: fastPolicy,
    });
    const res = await provider.complete({ messages: [{ role: "user", content: "x" }] });
    expect(res.text).toBe("done");
    expect(calls).toBe(2);
  });

  test("complete() does not retry a 401", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response("no", { status: 401 });
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:9/v1",
      model: "m",
      fetchFn,
      retryPolicy: fastPolicy,
    });
    await expect(
      provider.complete({ messages: [{ role: "user", content: "x" }] }),
    ).rejects.toMatchObject({ code: "PROVIDER_ERROR", status: 401 });
    expect(calls).toBe(1);
  });

  test("completeStreaming() retries a 503 before any delta, then streams", async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      if (calls === 1) return new Response("busy", { status: 503 });
      return new Response('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n', {
        headers: { "content-type": "text/event-stream" },
      });
    }) as unknown as typeof fetch;
    const provider = new OpenAICompatibleProvider({
      baseUrl: "http://127.0.0.1:9/v1",
      model: "m",
      fetchFn,
      retryPolicy: fastPolicy,
    });
    const deltas: string[] = [];
    const res = await provider.completeStreaming!(
      { messages: [{ role: "user", content: "x" }] },
      undefined,
      (d) => deltas.push(d),
    );
    expect(res.text).toBe("hi");
    expect(deltas).toEqual(["hi"]);
    expect(calls).toBe(2);
  });
});
