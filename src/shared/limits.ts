/**
 * Hard bounds applied everywhere (PRD §12: bounded file sizes, context sizes,
 * command output, and agent iterations). Nothing in ForgeAgent reads, returns,
 * or stores unbounded data.
 */
export const LIMITS = {
  /** Max bytes returned by read_file (files larger than this are truncated). */
  maxReadBytes: 256 * 1024,
  /** Max bytes of a single file that search_files will scan. */
  maxSearchFileBytes: 512 * 1024,
  /** Max matches returned by one search. */
  maxSearchResults: 100,
  /** Max characters of a single search match line. */
  maxSearchLineChars: 200,
  /** Max entries returned by one list_files call. */
  maxListEntries: 5000,
  /** Max characters of a unified diff returned by propose/show_diff. */
  maxDiffChars: 20_000,
  /** Max bytes of git output returned by the git tools. */
  maxGitOutputBytes: 64 * 1024,
  /** Max characters of new content accepted by propose_file_edit. */
  maxEditContentChars: 512 * 1024,
  /** Timeout for git subprocesses. */
  gitTimeoutMs: 10_000,
  /** Default timeout for one run_command execution. */
  commandTimeoutMs: 120_000,
  /** Max bytes captured from each of a command's stdout and stderr. */
  maxCommandOutputBytes: 64 * 1024,
  /** Max consecutive failed check runs before the repair loop stops. */
  maxRepairAttempts: 3,
  /** Max files included in one create_checkpoint snapshot. */
  maxCheckpointFiles: 2_000,
  /** Max total bytes copied by a backup (non-git) checkpoint. */
  maxCheckpointBytes: 64 * 1024 * 1024,
  /** Timeout for one provider HTTP request. */
  providerTimeoutMs: 60_000,
  /** Default cap on agent loop iterations. */
  maxAgentIterations: 12,
  /** Max characters stored in one audit event's detail JSON. */
  maxAuditDetailChars: 2_000,
  /** Max characters of a skill body returned by one load_skill call. */
  maxSkillBodyChars: 24 * 1024,
  /** Total character budget for loaded AGENTS.md instruction files (v1.3). */
  instructionsBudgetChars: 32 * 1024,
  /** Default provider-profile context window in tokens (v1.3). */
  defaultContextWindow: 32768,
  /** Max items in one update_plan call (v1.3). */
  maxPlanItems: 50,
  /** Max bytes of one attached/@mentioned file inlined into a run (v1.3). */
  maxAttachmentBytes: 256 * 1024,
  /** Max characters of one attached image's data URL (v1.3, ~8 MB binary). */
  maxImageDataUrlChars: 11 * 1024 * 1024,
  /** Max bytes web_fetch will read from a response body (v1.4). */
  maxWebFetchBytes: 512 * 1024,
  /** Timeout for one web_fetch / web_search request (v1.4). */
  webTimeoutMs: 15_000,
  /** Max results returned by one web_search call (v1.4). */
  maxWebSearchResults: 8,
  /** Max MCP servers the user can configure (v1.5). */
  maxMcpServers: 20,
  /** Timeout for one MCP request (initialize / list / call) (v1.5). */
  mcpTimeoutMs: 30_000,
  /** Iteration cap for a subagent (task tool) child run (v1.5). */
  maxSubagentIterations: 8,
  /** Max characters of one slash-command template body (v1.5). */
  maxSlashCommandChars: 16_384,
  /** Max per-turn auto-checkpoints kept per workspace (v1.6); oldest pruned. */
  maxAutoCheckpointsPerWorkspace: 20,
  /** Max messages persisted per session for resume (v1.4). */
  maxStoredSessionMessages: 500,
  /** Max characters of one persisted session message (v1.4). */
  maxStoredMessageChars: 32_000,
} as const;

export function truncateText(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  return { text: text.slice(0, maxChars) + "\n…[truncated]", truncated: true };
}
