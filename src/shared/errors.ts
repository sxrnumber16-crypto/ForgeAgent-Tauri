/**
 * Typed errors for ForgeAgent. Every failure that can reach a user, a tool
 * result, or the model is a ForgeError with a stable machine-readable code.
 */
export type ErrorCode =
  | "PATH_ESCAPE"
  | "SYMLINK_ESCAPE"
  | "SECRET_FILE"
  | "EXCLUDED_PATH"
  | "NOT_FOUND"
  | "NOT_A_FILE"
  | "BINARY_FILE"
  | "FILE_TOO_LARGE"
  | "INVALID_INPUT"
  | "UNKNOWN_TOOL"
  | "APPROVAL_DENIED"
  | "STALE_PROPOSAL"
  | "PROPOSAL_NOT_FOUND"
  | "PROVIDER_ERROR"
  | "PROVIDER_UNREACHABLE"
  | "NOT_IMPLEMENTED"
  | "COMMAND_ERROR"
  | "LIMIT_EXCEEDED"
  | "GIT_ERROR"
  | "WORKSPACE_ERROR"
  | "ABORTED"
  | "ASK_CANCELLED"
  | "PLAN_MODE"
  | "NETWORK_ERROR"
  | "MCP_ERROR"
  | "INTERNAL";

export class ForgeError extends Error {
  readonly code: ErrorCode;
  /** HTTP status when the error came from a provider HTTP response. */
  readonly status?: number;
  /** Provider-requested retry delay (Retry-After), when one was sent. */
  readonly retryAfterMs?: number;

  constructor(
    code: ErrorCode,
    message: string,
    extra?: { status?: number; retryAfterMs?: number },
  ) {
    super(message);
    this.name = "ForgeError";
    this.code = code;
    if (extra?.status !== undefined) this.status = extra.status;
    if (extra?.retryAfterMs !== undefined) this.retryAfterMs = extra.retryAfterMs;
  }
}

export function toForgeError(err: unknown): ForgeError {
  if (err instanceof ForgeError) return err;
  if (err instanceof Error) return new ForgeError("INTERNAL", err.message);
  return new ForgeError("INTERNAL", String(err));
}
