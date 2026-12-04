/**
 * The API contract between the ForgeAgent server core and its clients
 * (SolidJS web UI, CLI). This file is deliberately SELF-CONTAINED: it
 * declares the plain-data shapes that cross the HTTP/SSE boundary and
 * imports nothing, so clients can typecheck against it without pulling
 * Bun/Node types or core internals into their program. The shapes mirror
 * the core types (agent events/results, git status, audit events,
 * sessions); `src/service/service.ts` assigns core results to these
 * types under the server tsconfig, so drift is a compile error there,
 * not a silent runtime mismatch.
 *
 * Every RPC resolves with an IpcResult envelope — errors are typed
 * `{ code, message }` values, never thrown across the wire. Server-push
 * channels (agent events, agent completion, approval/question requests,
 * notifications) ride the SSE stream.
 */

export type IpcResult<T> =
  { ok: true; data: T } | { ok: false; error: { code: string; message: string } };

/** Channel names — the single source of truth for main/preload/renderer. */
export const IPC = {
  workspacePick: "workspace:pick",
  workspaceOpen: "workspace:open",
  workspaceOpenPath: "workspace:openPath",
  workspaceRecents: "workspace:recents",
  workspaceInfo: "workspace:info",
  filesList: "files:list",
  filesRead: "files:read",
  gitStatus: "git:status",
  gitDiff: "git:diff",
  agentRun: "agent:run",
  agentCancel: "agent:cancel",
  approvalRespond: "approval:respond",
  providerTest: "provider:test",
  providerListModels: "provider:listModels",
  providerScanProfile: "provider:scanProfile",
  providerListPresets: "provider:listPresets",
  providerSetProfileApiKey: "provider:setProfileApiKey",
  skillsList: "skills:list",
  appInfo: "app:info",
  settingsGet: "settings:get",
  settingsSet: "settings:set",
  providerSetSessionApiKey: "provider:setSessionApiKey",
  sessionsList: "sessions:list",
  sessionsGet: "sessions:get",
  sessionsResume: "sessions:resume",
  agentSetMode: "agent:setMode",
  historyClear: "history:clear",
  auditList: "audit:list",
  checkpointCreate: "checkpoint:create",
  filesListAll: "files:listAll",
  agentCompact: "agent:compact",
  questionRespond: "question:respond",
  commandsList: "commands:list",
  mcpStatus: "mcp:status",
  mcpRestart: "mcp:restart",
  sessionsNew: "sessions:new",
  checkpointUndoState: "checkpoint:undoState",
  checkpointUndo: "checkpoint:undo",
  workspaceWorktree: "workspace:worktree",
  workspaceOpenInVsCode: "workspace:openInVsCode",
  sessionsExport: "sessions:export",
  exportSave: "export:save",
  agentStatus: "agent:status",
  sessionsEvents: "sessions:events",
  sessionsMessages: "sessions:messages",
  sessionsStatus: "sessions:status",
  // Server-push channels (main → renderer).
  agentEvent: "agent:event",
  agentDone: "agent:done",
  approvalRequest: "approval:request",
  questionRequest: "question:request",
  approvalResolved: "approval:resolved",
  questionResolved: "question:resolved",
} as const;

export interface WorkspaceInfo {
  root: string;
  /** Last path segment of the root, for display. */
  name: string;
  /** The live desktop session for this workspace (v1.6, session tabs). */
  sessionId?: string;
  /** AGENTS.md instruction files loaded for this workspace (v1.3). */
  instructions?: InstructionFileInfo[];
  instructionsTruncated?: boolean;
}

/** One loaded AGENTS.md instruction file (v1.3). */
export interface InstructionFileInfo {
  path: string;
  name: string;
  source: "global" | "parent" | "workspace" | "fallback";
  chars: number;
}

/** A recently opened workspace, persisted across launches (Home screen). */
export interface RecentWorkspace {
  root: string;
  name: string;
  /** ISO timestamp of the most recent successful open. */
  lastOpenedAt: string;
}

/** One model a provider scan reported, with the user's on/off choice. */
export interface ProfileModel {
  id: string;
  enabled: boolean;
}

/**
 * A saved provider profile (Providers settings page). Since v1.2 a
 * profile carries the models its endpoint reported at scan time (no
 * hand-typed model name): `models` is that scanned list with per-model
 * enable flags, and `scannedAt` is when the scan ran (null when the
 * scan has never succeeded — e.g. the server was down when the profile
 * was added, or the profile predates v1.2 and was migrated from the
 * old single-model shape).
 *
 * The profile's API key is NOT a field here (v1.7): keys live in a
 * separate settings entry in the local database, keyed by profile id,
 * and never cross the IPC boundary. What crosses is `hasApiKey` — a
 * view-only annotation the core computes for the settings view; it is
 * stripped again when profiles are saved back.
 */
export interface ProviderProfile {
  id: string;
  name: string;
  baseUrl: string;
  models: ProfileModel[];
  scannedAt: string | null;
  /** Context window in tokens for the context meter + compaction (v1.3). Default 32768 when absent. */
  contextWindow?: number;
  /** Catalog preset this profile was created from (v1.7), when any. */
  presetId?: string;
  /** View-only: the core has an API key saved for this profile (v1.7).
   * Never persisted inside the profiles list and never the key itself. */
  hasApiKey?: boolean;
}

/**
 * One built-in provider preset (v1.7): name + OpenAI-compatible base
 * URL baked in, so adding the provider takes only an API key. Mirrors
 * `ProviderPreset` in src/providers/catalog.ts — the catalog is the
 * source of truth and reaches the renderer over provider:listPresets.
 */
export interface IpcProviderPreset {
  id: string;
  name: string;
  baseUrl: string;
  requiresKey: boolean;
  note?: string;
}

/** Default context window (tokens) when a profile does not set one (v1.3). */
export const DEFAULT_CONTEXT_WINDOW = 32768;

/** Result of scanning one endpoint for its models (provider:scanProfile). */
export interface ScanProfileData {
  models: string[];
  baseUrl: string;
  isLocal: boolean;
}

/** Hard cap on models kept per provider profile. Sized for the
 * largest real catalogs (OpenRouter lists several hundred models);
 * a scan returns every model the endpoint reports up to this cap. */
export const MAX_PROFILE_MODELS = 1000;

/**
 * Merges a fresh scan into a profile's stored model list (Rescan):
 * ids that persist keep their enabled flag, new ids default to
 * enabled, vanished ids are dropped, duplicates collapse, and the
 * result is capped at MAX_PROFILE_MODELS. Pure and shared so the
 * renderer and the tests exercise exactly the same rule.
 */
export function mergeScannedModels(existing: ProfileModel[], scannedIds: string[]): ProfileModel[] {
  const prev = new Map(existing.map((m) => [m.id, m.enabled]));
  const seen = new Set<string>();
  const out: ProfileModel[] = [];
  for (const id of scannedIds) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, enabled: prev.get(id) ?? true });
    if (out.length >= MAX_PROFILE_MODELS) break;
  }
  return out;
}

/** Reasoning-effort setting: "auto" sends no effort field at all. */
export type EffortSetting = "auto" | "low" | "medium" | "high";

/**
 * One user-configured MCP server (v1.5), as persisted in the settings
 * store under "mcp.servers". For stdio, `command` + `args` + `env`
 * describe the child process; for streamable HTTP, `url` is the
 * endpoint. Env values are the user's own local configuration — they
 * are shown on the MCP settings page (their own machine) but are never
 * written to the audit trail or logs by the core.
 */
export interface IpcMcpServer {
  name: string;
  transport: "stdio" | "http";
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  url?: string;
  /** Trusted servers' tool calls are auto-approved (mcp category). */
  trusted: boolean;
}

/** Live status of one MCP server (v1.5): lifecycle state + its tools. */
export interface IpcMcpServerStatus {
  name: string;
  state: "stopped" | "starting" | "ready" | "failed";
  trusted: boolean;
  transport: "stdio" | "http";
  tools: Array<{ name: string; description: string }>;
  error?: string;
}

/** One slash command for the composer popup + Commands page (v1.5). */
export interface IpcSlashCommand {
  name: string;
  description: string;
  /** "builtin" = an app action; otherwise the defining file's scope. */
  source: "builtin" | "workspace" | "global";
  /** For custom commands: the prompt template body (for expansion). */
  body?: string;
  /** For built-ins: the composer action to run instead of sending. */
  action?: "compact" | "checkpoint" | "plan" | "build";
}

/** The built-in slash commands the composer offers (v1.5). */
export const BUILT_IN_SLASH_COMMANDS: IpcSlashCommand[] = [
  {
    name: "compact",
    description: "Compact the session context now",
    source: "builtin",
    action: "compact",
  },
  {
    name: "checkpoint",
    description: "Create a checkpoint of the workspace",
    source: "builtin",
    action: "checkpoint",
  },
  {
    name: "plan",
    description: "Switch the composer to Plan mode",
    source: "builtin",
    action: "plan",
  },
  {
    name: "build",
    description: "Switch the composer to Build mode",
    source: "builtin",
    action: "build",
  },
];

/** One bundled skill as the Skills settings page shows it. */
export interface IpcSkillInfo {
  name: string;
  description: string;
  enabled: boolean;
  /** Full skill body (frontmatter removed) for the expandable preview. */
  body: string;
}

/** Static app facts for the General settings page. */
export interface AppInfo {
  version: string;
  /** Path of the SQLite database holding sessions/audit/settings. */
  dbPath: string;
  platform: string;
  /** Directory the bundled skills are loaded from (v1.2). */
  skillsDir?: string;
}

/** The model ids the active endpoint reports (Models settings page). */
export interface ModelListData {
  models: string[];
  baseUrl: string;
  isLocal: boolean;
}

export interface IpcDirEntry {
  name: string;
  path: string;
  type: "file" | "dir";
  size?: number;
}

export interface FileListData {
  path: string;
  entries: IpcDirEntry[];
}

export interface FileReadData {
  path: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

export interface IpcGitStatusEntry {
  status: string;
  path: string;
}

export interface IpcGitStatus {
  isRepo: boolean;
  branch?: string;
  clean: boolean;
  entries: IpcGitStatusEntry[];
}

export interface IpcGitDiff {
  isRepo: boolean;
  diff: string;
  truncated: boolean;
}

export interface IpcChecksSummary {
  status: "passed" | "failed" | "not_run";
  attempts: number;
  lastCommand?: string;
  lastExitCode?: number | null;
}

export interface IpcAgentEvent {
  type:
    | "tool_call"
    | "tool_result"
    | "final"
    | "provider_error"
    | "text_delta"
    | "steering"
    | "step_retry";
  name?: string;
  ok?: boolean;
  /** Text payload: the delta chunk (text_delta), the full reply (final),
   * the injected text (steering), the error text (provider_error), or
   * the recovery notice (step_retry: a mid-stream failure is being
   * retried; the partial text before it was never persisted and the
   * in-progress bubble it belonged to should be discarded). */
  message?: string;
  detail?: string;
}

/** Composer mode (v1.4): "plan" is read-only, "build" is full access. */
export type AgentMode = "plan" | "build";

/** Latest project_diagnostics outcome for the session (v1.4). */
export interface IpcDiagnosticsState {
  detected: boolean;
  label?: string;
  status: "clean" | "errors" | "no_check" | "failed";
  errorCount: number;
  exitCode?: number | null;
  checkedAt: string;
}

export interface IpcAgentResult {
  finalText: string;
  iterations: number;
  stopReason: "final" | "max_iterations" | "aborted" | "provider_error" | "repair_limit";
  toolCalls: Array<{ name: string; ok: boolean }>;
  checks: IpcChecksSummary;
  /** Context meter state after the run (v1.3). */
  context?: IpcContextInfo;
  /** The mode the run executed in (v1.4). */
  mode?: AgentMode;
  /** Latest diagnostics outcome, when any diagnostics ran (v1.4). */
  diagnostics?: IpcDiagnosticsState | null;
}

/** Context usage for the composer meter (v1.3). */
export interface IpcContextInfo {
  estimatedTokens: number;
  contextWindow: number;
  percent: number;
  compacted: boolean;
  compactionFailed: boolean;
  providerTokens?: number;
}

/** Result of a manual "Compact now" (v1.3). */
export interface CompactData {
  compacted: boolean;
  compactionFailed: boolean;
  message: string;
  context: IpcContextInfo;
}

/** A pending ask_user question the user must answer in the renderer (v1.3). */
export interface QuestionRequestPush {
  questionId: string;
  question: string;
  options?: string[];
  allowFreeText: boolean;
  /** Event-log sequence number (v1.1/Tauri). */
  seq?: number;
}

/** One plan checklist item, as the plan card renders it (v1.3). */
export interface IpcPlanItem {
  text: string;
  status: "pending" | "in_progress" | "done";
}

/**
 * Run-state snapshot (v1.1/Tauri, agent:status): everything a client
 * needs to re-attach to the live session after navigation, a webview
 * reload, or an SSE reconnect — WITHOUT the run noticing. The run
 * lives on the server; this is how a fresh view proves it.
 */
export interface AgentStatusData {
  /** The server's current live session, or null when none is open. */
  sessionId: string | null;
  activeRun: { runId: string; sessionId: string; startedAt: string } | null;
  /** The approval a run is currently parked on, if any. Queryable
   * pending state — never only a one-shot broadcast. */
  pendingApproval: ApprovalRequestPush | null;
  pendingQuestion: QuestionRequestPush | null;
  plan: IpcPlanItem[];
  mode: AgentMode;
  context: IpcContextInfo | null;
  /** Follow-up tasks queued behind the active run. */
  queuedCount: number;
  /** Newest event-log sequence for the live session (0 when none). */
  eventSeq: number;
}

/** One replayed event-log row (v1.1/Tauri, sessions:events). */
export interface IpcSessionEvent {
  seq: number;
  runId: string | null;
  /** The push channel the event was emitted on. */
  channel: string;
  payload: unknown;
  ts: string;
}

/** Result of sessions:events: the logged events after `sinceSeq`. */
export interface SessionEventsData {
  sessionId: string;
  events: IpcSessionEvent[];
  /** The session's newest sequence (the replay high-water mark). */
  latestSeq: number;
}

/** Result of sessions:messages: the stored transcript for re-attach. */
export interface SessionMessagesData {
  sessionId: string;
  hasMessages: boolean;
  messages: IpcStoredMessage[];
  /** The event seq the stored transcript is current through: replay
   * events after this point to catch up to live. */
  lastEventSeq: number;
}

/** Live supervision status of one session (v1.1/Tauri). */
export interface SessionLiveStatus {
  sessionId: string;
  status: "running" | "needs_input" | "idle";
  runId?: string;
}

/** Result of sessions:status — the inbox-style status surface. Only
 * the server's live session can be non-idle in this build; every other
 * stored session is idle by definition. */
export interface SessionsStatusData {
  sessions: SessionLiveStatus[];
}

/** One attachment sent with a run (v1.3). */
export type RunAttachmentInput =
  | { kind: "file"; path: string }
  | { kind: "text"; name: string; content: string }
  | { kind: "image"; name: string; dataUrl: string };

export interface AgentEventPush {
  runId: string;
  event: IpcAgentEvent;
  /** Event-log sequence number (v1.1/Tauri): every session push is
   * persisted with a monotonic seq, so clients dedupe live pushes
   * against replayed ones and resume exactly where they left off. */
  seq?: number;
}

export interface AgentDonePush {
  runId: string;
  result: IpcAgentResult;
  /** Event-log sequence number (v1.1/Tauri). */
  seq?: number;
}

/** A pending approval the user must decide in the renderer. */
export interface ApprovalRequestPush {
  approvalId: string;
  tool: string;
  summary: string;
  detail?: string;
  /** "outside_access" when the request is a file tool asking to touch a
   * path outside the open workspace (v1.2); absent for ordinary tool
   * approvals. */
  kind?: string;
  /** Event-log sequence number (v1.1/Tauri). */
  seq?: number;
}

/** Push announcing an approval was answered (v1.1/Tauri): other
 * attached clients clear their card; the answer is in the event log. */
export interface ApprovalResolvedPush {
  approvalId: string;
  approved: boolean;
  seq?: number;
}

/** Push announcing a question was answered/cancelled (v1.1/Tauri). */
export interface QuestionResolvedPush {
  questionId: string;
  /** False when the question was cancelled rather than answered. */
  answered: boolean;
  seq?: number;
}

export interface IpcConnectionReport {
  ok: boolean;
  providerId: string;
  isLocal: boolean;
  baseUrl: string;
  model: string;
  models?: string[];
  toolCalling: "supported" | "unsupported" | "unknown";
  warnings: string[];
  error?: string;
  latencyMs: number;
}

export type ThemeName = "dark" | "light" | "system";

/**
 * What the renderer may see of the settings. The API key itself is NEVER
 * part of this shape — only whether one is currently set.
 */
export interface SettingsView {
  baseUrl: string;
  model: string;
  theme: ThemeName;
  /** True when an API key is in effect (session key or environment). */
  apiKeySet: boolean;
  /** True when the key in effect came from the settings UI this session. */
  sessionApiKeySet: boolean;
  /** Local vs remote classification of the current endpoint. */
  isLocal: boolean;
  /** Saved provider profiles (Providers page). */
  profiles: ProviderProfile[];
  /** The profile whose endpoint/model the live config currently mirrors,
   * or null when the live config was set directly (no profile active). */
  activeProfileId: string | null;
  /** Reasoning effort for runs: "auto" sends no effort field (v1.2). */
  effort: EffortSetting;
  /** Strict approval mode: every edit and command asks (v1.2). */
  strictApprovals: boolean;
  /** Effective context window (tokens) for the active profile/config (v1.3). */
  contextWindow?: number;
  /** User-configured MCP servers (v1.5, MCP settings page). */
  mcpServers: IpcMcpServer[];
  /** Run Prettier on each edited file after an edit applies (v1.5). */
  formattersAuto: boolean;
  /** System notifications for finished runs / pending approvals (v1.6). */
  notificationsEnabled?: boolean;
}

/** The only keys settings:set will ever persist. Anything else is refused.
 * "provider.profiles" carries a JSON array of ProviderProfile;
 * "provider.activeProfileId" carries a profile id ("" clears it);
 * "ui.effort" carries an EffortSetting; "safety.strictApprovals"
 * carries "true"/"false"; "skills.disabled" carries a JSON array of
 * disabled skill names. */
export type SettingsKey =
  | "provider.baseUrl"
  | "provider.model"
  | "ui.theme"
  | "provider.profiles"
  | "provider.activeProfileId"
  | "ui.effort"
  | "safety.strictApprovals"
  | "skills.disabled"
  | "provider.contextWindow"
  | "mcp.servers"
  | "formatters.auto"
  | "ui.notifications";
export type SettingsPatch = Partial<Record<SettingsKey, string>>;

export interface IpcAuditEvent {
  id: number;
  sessionId: string;
  ts: string;
  kind: "tool_call" | "approval" | "session";
  tool: string;
  summary: string;
  ok: boolean;
  detail: string | null;
}

export interface IpcSessionInfo {
  id: string;
  createdAt: string;
  workspaceRoot: string | null;
  title: string | null;
  /** True when a stored conversation exists and Resume restores it (v1.4). */
  hasMessages?: boolean;
  /** Parent session id for subagent child sessions (v1.5). */
  parentSessionId?: string | null;
}

export interface SessionDetail {
  session: IpcSessionInfo;
  events: IpcAuditEvent[];
  /** True when the session has stored messages and can be resumed (v1.4). */
  hasMessages?: boolean;
}

/** One stored conversation message, as the renderer displays it (v1.4). */
export interface IpcStoredMessage {
  role: "user" | "assistant" | "tool";
  content: string;
  name?: string;
}

/**
 * Result of resuming a stored session (v1.4): the workspace is open, the
 * stored conversation (when one exists) is loaded as the live session
 * history, and runs continue in the SAME session. `hasMessages` false
 * means the session predates v1.4 message storage — only its audit
 * trail exists, and the UI says so honestly.
 */
export interface ResumeData {
  session: IpcSessionInfo;
  workspace: WorkspaceInfo;
  hasMessages: boolean;
  messages: IpcStoredMessage[];
  mode: AgentMode;
}

/** Result of permanently deleting a session (sessions:delete). When
 * the deleted session was the live one, its run was stopped first
 * (stoppedRun) and a fresh empty session replaced it (sessionId). */
export interface DeleteSessionData {
  deleted: boolean;
  wasLive: boolean;
  stoppedRun: boolean;
  sessionId: string | null;
}

export interface CheckpointData {
  id: string;
  kind: "git" | "backup";
  ref?: string;
  commit?: string;
  location?: string;
  fileCount: number;
}

/** Undo availability for the current session (v1.6). */
export interface UndoState {
  available: boolean;
  checkpointId?: string;
  /** The auto-checkpoint label: auto/<sessionId>/<turn>. */
  label?: string;
  createdAt?: string;
}

/** Result of an Undo: the conversation note the UI appends (v1.6). */
export interface UndoData {
  checkpointId: string;
  filesRestored: number;
  note: string;
}

/** A created worktree copy (v1.6). */
export interface WorktreeData {
  root: string;
  name: string;
  /** The new branch the worktree is on (forge/<slug>). */
  branch: string;
  sourceRoot: string;
}

/** A rendered session export, ready for the save dialog (v1.6). */
export interface ExportData {
  filename: string;
  content: string;
  format: "markdown" | "json";
}

/** Outcome of the export save-file dialog (v1.6). */
export interface SaveFileData {
  saved: boolean;
  path?: string;
}

