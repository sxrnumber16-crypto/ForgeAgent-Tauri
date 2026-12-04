import { ForgeError, toForgeError } from "../shared/errors.js";

/**
 * Provider retry policy (learned from OpenCode's model-retry design,
 * re-implemented in our style and deliberately more conservative: an
 * interactive desktop run must not stall for minutes the way a
 * background daemon may).
 *
 * What retries: rate limits (429), provider-internal / overload
 * statuses (408, 425, 5xx incl. 529), and transport failures where the
 * request never got an answer (PROVIDER_UNREACHABLE — DNS, refused,
 * reset, or our own request timeout). What never retries: client
 * errors (400/401/403/404…), malformed responses, and user
 * cancellation — retrying those cannot help and can double-bill.
 *
 * Delays are exponential with jitter (base → cap), honouring the
 * provider's Retry-After when present, bounded by maxRetryAfterMs.
 */

export interface ProviderRetryPolicy {
  /** Retries AFTER the first attempt (total attempts = 1 + maxRetries). */
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  /** Cap applied to a provider-supplied Retry-After. */
  maxRetryAfterMs: number;
  /** Injectable for tests. */
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Injectable for tests; defaults to Math.random. */
  random?: () => number;
}

export const DEFAULT_PROVIDER_RETRY: ProviderRetryPolicy = {
  maxRetries: 4,
  baseDelayMs: 1_000,
  maxDelayMs: 8_000,
  maxRetryAfterMs: 30_000,
};

const RETRYABLE_STATUSES = new Set([408, 425, 429, 500, 502, 503, 504, 529]);

export function isRetryableProviderError(err: ForgeError): boolean {
  if (err.code === "ABORTED") return false;
  if (err.code === "PROVIDER_UNREACHABLE") return true;
  if (err.code === "PROVIDER_ERROR" && err.status !== undefined) {
    return RETRYABLE_STATUSES.has(err.status);
  }
  return false;
}

/** Delay before retry number `attempt` (1-based), honouring Retry-After. */
export function retryDelayMs(
  attempt: number,
  err: ForgeError,
  policy: ProviderRetryPolicy,
): number {
  const backoff = Math.min(policy.baseDelayMs * 2 ** (attempt - 1), policy.maxDelayMs);
  const jittered = Math.round(backoff * (0.5 + (policy.random ?? Math.random)() * 0.5));
  if (err.retryAfterMs !== undefined) {
    return Math.max(jittered, Math.min(err.retryAfterMs, policy.maxRetryAfterMs));
  }
  return jittered;
}

/**
 * Abort-aware sleep, shared with the agent loop's mid-stream step
 * recovery (agent.ts) so a user Stop during a recovery backoff cancels
 * the run immediately instead of sleeping through it.
 */
export function sleepForRetry(ms: number, signal?: AbortSignal): Promise<void> {
  return defaultSleep(ms, signal);
}

function defaultSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new ForgeError("ABORTED", "Provider request was cancelled."));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new ForgeError("ABORTED", "Provider request was cancelled."));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs `fn`, retrying retryable ForgeErrors per the policy. `canRetry`
 * lets a caller veto a retry based on side effects already produced
 * (streaming passes "no text delta emitted yet"): a vetoed failure is
 * rethrown immediately, exactly as if it were non-retryable.
 */
export async function withProviderRetry<T>(
  fn: () => Promise<T>,
  opts: {
    signal?: AbortSignal;
    policy?: Partial<ProviderRetryPolicy>;
    canRetry?: () => boolean;
  } = {},
): Promise<T> {
  const policy: ProviderRetryPolicy = { ...DEFAULT_PROVIDER_RETRY, ...opts.policy };
  const sleep = policy.sleep ?? defaultSleep;
  let retries = 0;
  for (;;) {
    try {
      return await fn();
    } catch (err) {
      const fe = toForgeError(err);
      if (
        retries >= policy.maxRetries ||
        !isRetryableProviderError(fe) ||
        (opts.canRetry && !opts.canRetry())
      ) {
        throw fe;
      }
      retries++;
      await sleep(retryDelayMs(retries, fe, policy), opts.signal);
    }
  }
}

/** Parses a Retry-After header (delta-seconds or HTTP date) to ms. */
export function parseRetryAfterMs(header: string | null, now = Date.now()): number | undefined {
  if (!header) return undefined;
  const seconds = Number(header.trim());
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000);
  const when = Date.parse(header);
  if (!Number.isNaN(when)) return Math.max(0, when - now);
  return undefined;
}
