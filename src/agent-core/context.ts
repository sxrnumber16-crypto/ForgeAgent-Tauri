import { ForgeError } from "../shared/errors.js";
import type { ChatMessage, ModelProvider } from "../providers/types.js";

/**
 * Context accounting + compaction (v1.3). Token counts are ESTIMATES
 * (chars/4 over message content) unless the provider reported real
 * usage for the last completion — callers prefer the real number when
 * they have one (see Agent). Nothing here pretends to be exact.
 */

export interface ContextInfo {
  estimatedTokens: number;
  contextWindow: number;
  /** 0–100, one decimal. */
  percent: number;
  /** True when this run/session start compacted older turns. */
  compacted: boolean;
  /** True when compaction was attempted but the summarization failed. */
  compactionFailed: boolean;
  /** Provider-reported total tokens for the last completion, when known. */
  providerTokens?: number;
}

export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 4);
}

export function estimateMessagesTokens(messages: ChatMessage[]): number {
  let chars = 0;
  for (const m of messages) {
    chars += m.content.length;
    // Image parts are not in `content`; charge a flat estimate per image.
    if (m.images) chars += m.images.length * 4000;
  }
  return Math.ceil(chars / 4);
}

export function contextPercent(tokens: number, window: number): number {
  if (window <= 0) return 0;
  return Math.round((tokens / window) * 1000) / 10;
}

/** Auto-compaction threshold: 85% of the profile's context window. */
export const COMPACTION_THRESHOLD = 0.85;
/** Trailing messages kept verbatim by compaction. */
export const COMPACTION_KEEP_MESSAGES = 6;

export function shouldCompact(messages: ChatMessage[], contextWindow: number): boolean {
  if (contextWindow <= 0) return false;
  // Need a system message + something older than the kept tail to fold.
  if (messages.length <= COMPACTION_KEEP_MESSAGES + 1) return false;
  return estimateMessagesTokens(messages) > contextWindow * COMPACTION_THRESHOLD;
}

export interface CompactionResult {
  messages: ChatMessage[];
  summary: string;
}

/**
 * Heuristic: does this provider error say the context was too long?
 * Providers phrase it differently ("context_length_exceeded", "input
 * is too long", "maximum context length", "prompt is too long"…), so
 * the agent loop matches the message — and only ever reacts by
 * compacting and retrying ONCE, so a misfire costs one summary call.
 */
export function isContextOverflowError(err: { message: string }): boolean {
  return /context[_\s-]?(length|window|limit)|too many tokens|maximum context|prompt is too long|input is too long/i.test(
    err.message,
  );
}

/**
 * Summarizes the older messages with the active model into ONE summary
 * message. Result shape: [system, summary(user-role note), ...last 6
 * messages verbatim]. Throws (ForgeError) when the provider call fails
 * or returns no text — callers decide whether to proceed uncompacted.
 */
export async function compactMessages(
  provider: ModelProvider,
  messages: ChatMessage[],
  signal?: AbortSignal,
): Promise<CompactionResult> {
  const system = messages.filter((m) => m.role === "system");
  const rest = messages.filter((m) => m.role !== "system");
  if (rest.length <= COMPACTION_KEEP_MESSAGES) {
    throw new ForgeError(
      "INVALID_INPUT",
      `Nothing to compact: only ${rest.length} non-system message(s); the last ${COMPACTION_KEEP_MESSAGES} are always kept verbatim.`,
    );
  }
  const older = rest.slice(0, rest.length - COMPACTION_KEEP_MESSAGES);
  const kept = rest.slice(rest.length - COMPACTION_KEEP_MESSAGES);
  // Pair safety: the kept tail must not begin with an orphan tool
  // message — its assistant tool-call message would be summarised
  // away, and several providers reject a tool message with no
  // preceding call. Move the split back until the tail starts with a
  // non-tool message (those messages join the summarised set).
  while (kept.length > 1 && kept[0]?.role === "tool") {
    older.push(kept.shift() as ChatMessage);
  }
  const transcript = older
    .map((m) => `${m.role}${m.name ? ` (${m.name})` : ""}: ${m.content}`)
    .join("\n")
    .slice(0, 120_000);
  const response = await provider.complete(
    {
      messages: [
        {
          role: "system",
          content:
            "You compress conversation history for a coding agent. Summarize the transcript faithfully: goals, decisions, files changed, commands run and their outcomes, and anything still pending. Be concise but lose no fact the agent will need.",
        },
        { role: "user", content: `Summarize this conversation history:\n\n${transcript}` },
      ],
    },
    signal,
  );
  const summary = (response.text ?? "").trim();
  if (!summary) {
    throw new ForgeError("PROVIDER_ERROR", "The summarization call returned no text.");
  }
  return {
    summary,
    messages: [
      ...system,
      {
        role: "user",
        content: `[ForgeAgent context compaction] Earlier conversation was summarized to save context:\n\n${summary}`,
      },
      ...kept,
    ],
  };
}
