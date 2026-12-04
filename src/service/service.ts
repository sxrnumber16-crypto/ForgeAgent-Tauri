import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { basename } from "node:path";
import { Agent, type AgentEvent, type AgentResult } from "../agent-core/agent.js";
import {
  createAutoCheckpoint,
  deleteCheckpointSnapshot,
  latestAutoCheckpoint,
  restoreCheckpoint,
} from "../agent-core/checkpoints.js";
import { buildSessionExport } from "../agent-core/export.js";
import { createWorktreeCopy } from "../git/worktree.js";
import type { NotificationRequest } from "./notifications.js";
import {
  compactMessages,
  contextPercent,
  estimateMessagesTokens,
  type ContextInfo,
} from "../agent-core/context.js";
import { discoverCommands } from "../agent-core/commands.js";
import { McpManager } from "../mcp/manager.js";
import { MCP_SERVER_NAME, type McpServerConfig } from "../mcp/types.js";
import type { RunAttachment } from "../agent-core/attachments.js";
import type { ChatMessage, ModelProvider, ReasoningEffort } from "../providers/types.js";
import { PROVIDER_PRESETS } from "../providers/catalog.js";
import { loadInstructions, type LoadedInstructions } from "../workspace/instructions.js";
import { PlanStore } from "../tools/plan.js";
import { QuestionBroker } from "./question-broker.js";
import { isLocalBaseUrl } from "../providers/types.js";
import { OpenAICompatibleProvider } from "../providers/openai-compatible.js";
import { loadConfig, type ForgeConfig } from "../shared/config.js";
import { ForgeError, toForgeError, type ErrorCode } from "../shared/errors.js";
import { scanSkills } from "../skills/skills.js";
import type { ForgeStore, StoredMessage } from "../storage/db.js";
import { ProposalStore } from "../tools/proposals.js";
import { resolveSpawnTarget } from "../tools/run-command.js";
import { getTool } from "../tools/registry.js";
import {
  runTool,
  type AgentMode,
  type DiagnosticsState,
  type ToolContext,
  type ToolResult,
} from "../tools/types.js";
import { Workspace } from "../workspace/workspace.js";
import { ApprovalBroker } from "./approval-broker.js";
import {
  BUILT_IN_SLASH_COMMANDS,
  IPC,
  MAX_PROFILE_MODELS,
  type AgentDonePush,
  type AgentEventPush,
  type AgentMode as IpcAgentMode,
  type AgentStatusData,
  type AppInfo,
  type CheckpointData,
  type CompactData,
  type DeleteSessionData,
  DEFAULT_CONTEXT_WINDOW,
  type EffortSetting,
  type ExportData,
  type UndoData,
  type UndoState,
  type WorktreeData,
  type FileListData,
  type FileReadData,
  type IpcAuditEvent,
  type IpcConnectionReport,
  type IpcGitDiff,
  type IpcGitStatus,
  type IpcMcpServer,
  type IpcMcpServerStatus,
  type IpcProviderPreset,
  type IpcSessionInfo,
  type IpcSkillInfo,
  type IpcSlashCommand,
  type ModelListData,
  type ProfileModel,
  type ProviderProfile,
  type RecentWorkspace,
  type ResumeData,
  type ScanProfileData,
  type RunAttachmentInput,
  type SessionDetail,
  type SessionEventsData,
  type SessionMessagesData,
  type SessionsStatusData,
  type SettingsView,
  type ThemeName,
  type WorkspaceInfo,
} from "./api-types.js";

export type PushEmit = (channel: string, payload: unknown) => void;

export interface ForgeServiceDeps {
  store: ForgeStore;
  /** Base configuration (defaults to loadConfig() from the environment). */
  baseConfig?: ForgeConfig;
  /** Push channel to the renderer; may be attached later via setEmitter. */
  emit?: PushEmit;
  /** Static app facts injected by the main process (app.getVersion()). */
  appInfo?: { version: string; platform: string };
  /**
   * Directory holding the bundled skills (<name>/SKILL.md folders),
   * injected by the main process — process.resourcesPath/skills when
   * packaged, the repo's skills/ folder in dev (v1.2). Absent means
   * skills are unavailable in this context.
   */
  skillsDir?: string;
  /**
   * Notification sink (v1.6): the main process injects a function that
   * shows a system notification (gated on window focus there); the
   * core calls it when a run completes or an approval/question is
   * requested. Absent (tests, headless) means no notifications.
   */
  notify?: (req: NotificationRequest) => void;
}

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new ForgeError("INVALID_INPUT", `${what} must be an object.`);
  }
  return value as Record<string, unknown>;
}

function assertString(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || value.length === 0 || value.length > max) {
    throw new ForgeError(
      "INVALID_INPUT",
      `${name} must be a non-empty string of at most ${max} characters.`,
    );
  }
  return value;
}

const SETTING_KEYS = new Set([
  "provider.baseUrl",
  "provider.model",
  "ui.theme",
  "provider.profiles",
  "provider.activeProfileId",
  "ui.effort",
  "safety.strictApprovals",
  "skills.disabled",
  "provider.contextWindow",
  "mcp.servers",
  "formatters.auto",
  "ui.notifications",
]);

/**
 * Validates a decoded mcp.servers value (v1.5) and normalises it to
 * {name, transport, command?, args?, env?, url?, trusted}. Unknown
 * fields are refused — a server config is not a side channel for
 * arbitrary persisted data. Env values are part of the config by
 * design (the server process needs them); they live only in the
 * user's own settings database and are never audited or logged.
 */
function validateMcpServers(value: unknown): IpcMcpServer[] {
  if (!Array.isArray(value)) {
    throw new ForgeError("INVALID_INPUT", "mcp.servers must be a JSON array of servers.");
  }
  if (value.length > 20) {
    throw new ForgeError("INVALID_INPUT", "At most 20 MCP servers can be configured.");
  }
  const seen = new Set<string>();
  return value.map((entry, i) => {
    const rec = asRecord(entry, `mcp.servers[${i}]`);
    const allowed = new Set(["name", "transport", "command", "args", "env", "url", "trusted"]);
    for (const key of Object.keys(rec)) {
      if (!allowed.has(key)) {
        throw new ForgeError(
          "INVALID_INPUT",
          `mcp.servers[${i}] has an unsupported field "${key}".`,
        );
      }
    }
    const name = assertString(rec["name"], `mcp.servers[${i}].name`, 61);
    if (!MCP_SERVER_NAME.test(name) || name.includes("__")) {
      throw new ForgeError(
        "INVALID_INPUT",
        `mcp.servers[${i}].name must be letters/digits/dashes/underscores (no "__") — it becomes part of tool names like mcp__<name>__<tool>.`,
      );
    }
    if (seen.has(name)) {
      throw new ForgeError("INVALID_INPUT", `Duplicate MCP server name: ${name}`);
    }
    seen.add(name);
    const transport = rec["transport"] === undefined ? "stdio" : rec["transport"];
    if (transport !== "stdio" && transport !== "http") {
      throw new ForgeError(
        "INVALID_INPUT",
        `mcp.servers[${i}].transport must be "stdio" or "http".`,
      );
    }
    if (typeof rec["trusted"] !== "boolean") {
      throw new ForgeError("INVALID_INPUT", `mcp.servers[${i}].trusted must be a boolean.`);
    }
    const out: IpcMcpServer = { name, transport, trusted: rec["trusted"] };
    if (transport === "stdio") {
      out.command = assertString(rec["command"], `mcp.servers[${i}].command`, 500);
      if (rec["args"] !== undefined) {
        if (
          !Array.isArray(rec["args"]) ||
          rec["args"].length > 32 ||
          !rec["args"].every((a) => typeof a === "string" && a.length <= 2000)
        ) {
          throw new ForgeError(
            "INVALID_INPUT",
            `mcp.servers[${i}].args must be an array of at most 32 strings.`,
          );
        }
        out.args = rec["args"] as string[];
      }
      if (rec["env"] !== undefined) {
        const envRec = asRecord(rec["env"], `mcp.servers[${i}].env`);
        const entries = Object.entries(envRec);
        if (
          entries.length > 32 ||
          !entries.every(([k, v]) => k.length <= 100 && typeof v === "string" && v.length <= 2000)
        ) {
          throw new ForgeError(
            "INVALID_INPUT",
            `mcp.servers[${i}].env must be an object of at most 32 string values.`,
          );
        }
        out.env = envRec as Record<string, string>;
      }
    } else {
      const url = assertString(rec["url"], `mcp.servers[${i}].url`, 2000);
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        throw new ForgeError("INVALID_INPUT", `mcp.servers[${i}].url must be a valid URL.`);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        throw new ForgeError("INVALID_INPUT", `mcp.servers[${i}].url must be http(s).`);
      }
      out.url = url;
    }
    return out;
  });
}

/** Stored MCP servers, tolerant of a corrupt value (treated as none). */
function readMcpServers(store: ForgeStore): IpcMcpServer[] {
  const raw = store.getSetting("mcp.servers");
  if (!raw) return [];
  try {
    return validateMcpServers(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** Validates a context-window value (tokens) from profiles/settings (v1.3). */
function assertContextWindow(value: unknown, what: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1024 || value > 10_000_000) {
    throw new ForgeError(
      "INVALID_INPUT",
      `${what} must be an integer between 1024 and 10000000 tokens.`,
    );
  }
  return value;
}

const RECENTS_KEY = "recentWorkspaces";
const MAX_RECENTS = 12;
const MAX_PROFILES = 25;

/**
 * Validates a decoded provider-profiles value and normalises it to the
 * v1.2 shape {id, name, baseUrl, models: [{id, enabled}], scannedAt}.
 *
 * Migration: v1.1 profiles were {id, name, baseUrl, model} — a single
 * hand-typed model. On read they become a one-item scanned list (that
 * model, enabled) with scannedAt: null, so nothing the user saved is
 * lost and the Providers page offers a Rescan to replace the guess
 * with the endpoint's real list.
 *
 * Any field outside the known set (above all an apiKey) is refused, so
 * a profile can never become a side channel for smuggling a secret
 * through the settings round-trip. Since v1.7 a profile's API key is
 * persisted — but in its OWN settings entry ("provider.profileKeys",
 * keyed by profile id, written only by provider:setProfileApiKey), so
 * the profiles list itself still never contains one. Two v1.7 fields
 * are accepted here: `presetId` (catalog metadata, persisted) and
 * `hasApiKey` (a view-only annotation the core computes for the
 * renderer — accepted so the settings view round-trips, then stripped:
 * the stored value is always recomputed from the key store).
 */
function validateProfiles(value: unknown): ProviderProfile[] {
  if (!Array.isArray(value)) {
    throw new ForgeError("INVALID_INPUT", "provider.profiles must be a JSON array of profiles.");
  }
  if (value.length > MAX_PROFILES) {
    throw new ForgeError("INVALID_INPUT", `At most ${MAX_PROFILES} provider profiles are kept.`);
  }
  const seen = new Set<string>();
  return value.map((entry, i) => {
    const rec = asRecord(entry, `provider.profiles[${i}]`);
    const allowed = new Set([
      "id",
      "name",
      "baseUrl",
      "model",
      "models",
      "scannedAt",
      "contextWindow",
      "presetId",
      "hasApiKey",
    ]);
    for (const key of Object.keys(rec)) {
      if (!allowed.has(key)) {
        throw new ForgeError(
          "INVALID_INPUT",
          `provider.profiles[${i}] has an unsupported field "${key}". Profiles never carry API keys — a profile's key is stored separately (provider:setProfileApiKey) and never travels with the profile.`,
        );
      }
    }
    const id = assertString(rec["id"], `provider.profiles[${i}].id`, 100);
    const name = assertString(rec["name"], `provider.profiles[${i}].name`, 80);
    const baseUrl = assertString(rec["baseUrl"], `provider.profiles[${i}].baseUrl`, 2000);
    let models: ProfileModel[];
    let scannedAt: string | null;
    if (rec["models"] !== undefined) {
      if (!Array.isArray(rec["models"])) {
        throw new ForgeError("INVALID_INPUT", `provider.profiles[${i}].models must be an array.`);
      }
      if (rec["models"].length > MAX_PROFILE_MODELS) {
        throw new ForgeError(
          "INVALID_INPUT",
          `provider.profiles[${i}] holds more than ${MAX_PROFILE_MODELS} models.`,
        );
      }
      const modelIds = new Set<string>();
      models = rec["models"].map((m, j) => {
        const mrec = asRecord(m, `provider.profiles[${i}].models[${j}]`);
        for (const key of Object.keys(mrec)) {
          if (key !== "id" && key !== "enabled") {
            throw new ForgeError(
              "INVALID_INPUT",
              `provider.profiles[${i}].models[${j}] has an unsupported field "${key}".`,
            );
          }
        }
        const modelId = assertString(mrec["id"], `provider.profiles[${i}].models[${j}].id`, 500);
        if (typeof mrec["enabled"] !== "boolean") {
          throw new ForgeError(
            "INVALID_INPUT",
            `provider.profiles[${i}].models[${j}].enabled must be a boolean.`,
          );
        }
        if (modelIds.has(modelId)) {
          throw new ForgeError(
            "INVALID_INPUT",
            `Duplicate model id "${modelId}" in provider.profiles[${i}].`,
          );
        }
        modelIds.add(modelId);
        return { id: modelId, enabled: mrec["enabled"] };
      });
      if (rec["scannedAt"] !== null && rec["scannedAt"] !== undefined) {
        scannedAt = assertString(rec["scannedAt"], `provider.profiles[${i}].scannedAt`, 100);
      } else {
        scannedAt = null;
      }
    } else {
      // v1.1 legacy shape: migrate the single typed model.
      const legacyModel = rec["model"];
      models =
        typeof legacyModel === "string" && legacyModel.length > 0
          ? [{ id: legacyModel, enabled: true }]
          : [];
      scannedAt = null;
    }
    if (seen.has(id)) {
      throw new ForgeError("INVALID_INPUT", `Duplicate provider profile id: ${id}`);
    }
    seen.add(id);
    const contextWindow =
      rec["contextWindow"] !== undefined
        ? assertContextWindow(rec["contextWindow"], `provider.profiles[${i}].contextWindow`)
        : undefined;
    const presetId =
      rec["presetId"] !== undefined
        ? assertString(rec["presetId"], `provider.profiles[${i}].presetId`, 100)
        : undefined;
    // `hasApiKey` is deliberately NOT carried over: it is recomputed
    // from the key store every time the settings view is built.
    return {
      id,
      name,
      baseUrl,
      models,
      scannedAt,
      ...(contextWindow !== undefined ? { contextWindow } : {}),
      ...(presetId !== undefined ? { presetId } : {}),
    };
  });
}

/** The profile's enabled model ids, in scanned order. */
function enabledModelIds(profile: ProviderProfile): string[] {
  return profile.models.filter((m) => m.enabled).map((m) => m.id);
}

/** Parses the persisted disabled-skills JSON; corrupt values mean none. */
function readDisabledSkills(store: ForgeStore): string[] {
  const raw = store.getSetting("skills.disabled");
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((x): x is string => typeof x === "string").slice(0, 100);
  } catch {
    return [];
  }
}

/** Stored profiles, tolerant of a corrupt value (treated as none). */
function readProfiles(store: ForgeStore): ProviderProfile[] {
  const raw = store.getSetting("provider.profiles");
  if (!raw) return [];
  try {
    return validateProfiles(JSON.parse(raw) as unknown);
  } catch {
    return [];
  }
}

/** Settings key holding the per-profile API keys (v1.7): a JSON object
 * mapping profile id → key. Written ONLY by setProfileApiKey and the
 * prune-on-profile-save path — never through settings:set, whose patch
 * keys refuse anything key-like. The values are the user's own local
 * configuration (like MCP server env values): they live in the user's
 * SQLite settings database and are never logged, audited, exported, or
 * sent to the renderer. */
const PROFILE_KEYS_SETTING = "provider.profileKeys";

/** Stored per-profile API keys, tolerant of a corrupt value (none). */
function readProfileKeys(store: ForgeStore): Map<string, string> {
  const raw = store.getSetting(PROFILE_KEYS_SETTING);
  const out = new Map<string, string>();
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return out;
    for (const [id, key] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof key === "string" && key.length > 0 && key.length <= 500) out.set(id, key);
    }
  } catch {
    return new Map();
  }
  return out;
}

/** The Plan→Build handover question and its two answers. Only the
 * exact approve option flips the mode — a typed answer, the decline
 * option, Skip, and cancellation all leave the session in Plan mode. */
const HANDOVER_QUESTION = "The plan is ready. Switch to Build mode and execute it?";
const HANDOVER_APPROVE = "Switch to Build & execute plan";
const HANDOVER_DECLINE = "Stay in Plan mode";

/**
 * All desktop IPC handler logic, with Electron kept out: the main process
 * (main.ts) only owns the window, the folder dialog, and envelope
 * wrapping, and delegates everything here. That makes this class unit
 * testable in plain vitest.
 *
 * Wiring mirrors the CLI exactly (config → store → workspace → agent):
 * one ForgeStore, one current Workspace, one provider instance rebuilt
 * when provider settings change, one ProposalStore per workspace, and
 * approvals routed through the ApprovalBroker.
 */
export class ForgeService {
  readonly broker = new ApprovalBroker();
  /** ask_user questions (v1.3) — same broker pattern as approvals. */
  readonly questionBroker = new QuestionBroker();

  private readonly store: ForgeStore;
  private readonly baseConfig: ForgeConfig;
  private readonly appInfoDeps: { version: string; platform: string } | undefined;
  private emitFn: PushEmit | null = null;

  private workspace: Workspace | null = null;
  private sessionId: string | null = null;
  private proposals = new ProposalStore();
  /** v1.3 session state: plan checklist, AGENTS.md instructions, history. */
  private plan = new PlanStore();
  private instructions: LoadedInstructions | null = null;
  private history: ChatMessage[] = [];
  private contextWindowSetting: number | null = null;
  /** v1.4 session state: composer Plan/Build mode + latest diagnostics. */
  private mode: AgentMode = "build";
  private diagnosticsState: DiagnosticsState | null = null;

  private baseUrl: string;
  private model: string;
  private theme: ThemeName;
  private profiles: ProviderProfile[];
  private activeProfileId: string | null;
  private effort: EffortSetting;
  private strictApprovals: boolean;
  private skillsDisabled: string[];
  /** v1.5 state: configured MCP servers + their process manager, formatters.auto. */
  private mcpServers: IpcMcpServer[];
  readonly mcpManager = new McpManager();
  private formattersAuto: boolean;
  /** v1.6 state: system notifications toggle (Settings → General). */
  private notificationsEnabled: boolean;
  private readonly notifyFn: ((req: NotificationRequest) => void) | undefined;
  private readonly skillsDir: string | undefined;
  /** Session-only API key. Memory only — never persisted anywhere. */
  private sessionApiKey: string | null = null;
  /** Per-profile API keys (v1.7), persisted in the settings DB under
   * "provider.profileKeys". Entered once per profile and reused for
   * its scans and runs until replaced or removed. Never logged,
   * audited, exported, or sent to the renderer. */
  private profileKeys: Map<string, string>;
  private provider: ModelProvider;

  private activeRun: {
    runId: string;
    controller: AbortController;
    /** ISO start time, surfaced by agent:status (v1.1). */
    startedAt: string;
    effort?: ReasoningEffort;
    attachments?: RunAttachment[];
    mode?: AgentMode;
    /** Steering texts sent while this run is in flight (Tauri rebuild):
     * drained by the agent loop at step boundaries. */
    steerInbox: string[];
  } | null = null;

  /** Context accounting of the most recent finished run (v1.1): the
   * status snapshot reports it while the next run has not produced
   * fresher numbers yet. */
  private lastContext: ContextInfo | null = null;

  /**
   * Outgoing text-delta coalescing (v1.1): provider chunks are merged
   * for up to ~100 ms (or 4000 chars) before they are logged + pushed,
   * so the persisted event log holds readable chunks instead of one
   * row per token, live clients still stream smoothly, and every
   * emitted push carries exactly one event-log sequence number.
   */
  private deltaBuffer: {
    runId: string;
    text: string;
    timer: ReturnType<typeof setTimeout> | null;
  } | null = null;

  /** Follow-up tasks queued while a run is active (Tauri rebuild): each
   * starts automatically, in order, when the current run finishes. */
  private followUpQueue: Array<{
    task: string;
    effort?: EffortSetting;
    attachments?: RunAttachment[];
    mode?: AgentMode;
  }> = [];

  /**
   * Plan→Build handover (the OpenCode mode contract): when a Plan-mode
   * run finishes with a plan, the service asks — through the question
   * broker, so the question is persisted and survives view switches —
   * whether to switch to Build and execute it. This holds the pending
   * question's id + session so a stale question (mode switched by
   * hand, session changed) can be recognised and cancelled instead of
   * firing spuriously.
   */
  private planHandover: { questionId: string; sessionId: string } | null = null;

  constructor(deps: ForgeServiceDeps) {
    this.store = deps.store;
    this.baseConfig = deps.baseConfig ?? loadConfig();
    this.appInfoDeps = deps.appInfo;
    this.skillsDir = deps.skillsDir;
    // Persisted settings override the environment-derived base config.
    this.baseUrl = this.store.getSetting("provider.baseUrl") ?? this.baseConfig.provider.baseUrl;
    this.model = this.store.getSetting("provider.model") ?? this.baseConfig.provider.model;
    const theme = this.store.getSetting("ui.theme");
    this.theme = theme === "light" || theme === "system" ? theme : "dark";
    this.profiles = readProfiles(this.store);
    this.profileKeys = readProfileKeys(this.store);
    const active = this.store.getSetting("provider.activeProfileId");
    this.activeProfileId = active && this.profiles.some((p) => p.id === active) ? active : null;
    const effort = this.store.getSetting("ui.effort");
    this.effort = effort === "low" || effort === "medium" || effort === "high" ? effort : "auto";
    this.strictApprovals = this.store.getSetting("safety.strictApprovals") === "true";
    this.skillsDisabled = readDisabledSkills(this.store);
    this.mcpServers = readMcpServers(this.store);
    this.mcpManager.setServers(this.mcpServers as McpServerConfig[]);
    this.formattersAuto = this.store.getSetting("formatters.auto") !== "false";
    this.notificationsEnabled = this.store.getSetting("ui.notifications") !== "false";
    this.notifyFn = deps.notify;
    const cw = this.store.getSetting("provider.contextWindow");
    const cwNum = cw ? Number(cw) : NaN;
    this.contextWindowSetting =
      Number.isInteger(cwNum) && cwNum >= 1024 && cwNum <= 10_000_000 ? cwNum : null;
    this.provider = this.buildProvider();
    if (deps.emit) this.setEmitter(deps.emit);
  }

  /** Attach/detach the renderer push channel (window created/destroyed). */
  setEmitter(emit: PushEmit | null): void {
    this.emitFn = emit;
    this.broker.setEmitter(
      emit
        ? (req) => {
            // v1.1: routed through the session push path, so the
            // request is PERSISTED to the event log as it is asked —
            // a client that was not listening still finds it.
            this.emitSessionPush(IPC.approvalRequest, req);
            // v1.6: an approval the user cannot see (unfocused window)
            // also raises a system notification via the injected sink.
            this.fireNotify("approval_requested", "ForgeAgent needs your approval", req.summary);
          }
        : null,
    );
    this.questionBroker.setEmitter(
      emit
        ? (req) => {
            this.emitSessionPush(IPC.questionRequest, req);
            this.fireNotify("question_requested", "ForgeAgent has a question", req.question);
          }
        : null,
    );
  }

  /** Fires the injected notification sink when the toggle is on (v1.6). */
  private fireNotify(kind: NotificationRequest["kind"], title: string, body: string): void {
    if (!this.notificationsEnabled || !this.notifyFn) return;
    try {
      this.notifyFn({ kind, title, body: body.slice(0, 300) });
    } catch {
      // A broken notification sink must never break a run.
    }
  }

  /** Window closed: pending approvals deny; pushes go nowhere. */
  onWindowClosed(): void {
    this.broker.denyAll();
    this.questionBroker.cancelAll();
    this.setEmitter(null);
  }

  /** App shutdown: stop any run, deny anything pending, kill MCP servers. */
  shutdown(): void {
    this.flushDeltas();
    if (this.activeRun) this.activeRun.controller.abort();
    this.broker.denyAll();
    this.questionBroker.cancelAll();
    this.setEmitter(null);
    // MCP server processes are children of the app — never outlive it.
    void this.mcpManager.closeAll();
  }

  private emitPush(channel: string, payload: unknown): void {
    try {
      this.emitFn?.(channel, payload);
    } catch {
      // Renderer went away mid-push; the run itself stays consistent.
    }
  }

  /**
   * The session push path (v1.1): every push that belongs to the live
   * session is FIRST appended to the persisted event log (which stamps
   * it with a monotonic sequence number), then broadcast with that seq
   * attached. A client that missed the broadcast — it was showing
   * Settings, its webview reloaded, its SSE stream dropped — replays
   * the log via sessions:events and loses nothing. Logging failures
   * never break a run: the broadcast still goes out.
   */
  private emitSessionPush(channel: string, payload: object): void {
    let out: unknown = payload;
    if (this.sessionId) {
      try {
        const seq = this.store.appendSessionEvent(
          this.sessionId,
          this.activeRun?.runId ?? null,
          channel,
          payload,
        );
        out = { ...payload, seq };
      } catch {
        // The log is a durability layer, not a gate on the run.
      }
    }
    this.emitPush(channel, out);
  }

  /** Flushes the coalesced text-delta buffer as one logged push. */
  private flushDeltas(): void {
    const buf = this.deltaBuffer;
    if (!buf) return;
    this.deltaBuffer = null;
    if (buf.timer) clearTimeout(buf.timer);
    if (buf.text.length === 0) return;
    const push: AgentEventPush = {
      runId: buf.runId,
      event: { type: "text_delta", message: buf.text },
    };
    this.emitSessionPush(IPC.agentEvent, push);
  }

  /**
   * Emits one agent event for a run (v1.1): text deltas are coalesced
   * (see deltaBuffer); every other event flushes pending deltas first
   * so the logged order is the true order.
   */
  private pushAgentEvent(runId: string, event: AgentEvent): void {
    if (event.type === "text_delta") {
      const text = event.message ?? "";
      if (text.length === 0) return;
      if (!this.deltaBuffer || this.deltaBuffer.runId !== runId) {
        this.flushDeltas();
        this.deltaBuffer = { runId, text: "", timer: null };
      }
      this.deltaBuffer.text += text;
      if (this.deltaBuffer.text.length >= 4000) {
        this.flushDeltas();
        return;
      }
      if (!this.deltaBuffer.timer) {
        const timer = setTimeout(() => this.flushDeltas(), 100);
        (timer as { unref?: () => void }).unref?.();
        this.deltaBuffer.timer = timer;
      }
      return;
    }
    this.flushDeltas();
    const push: AgentEventPush = { runId, event };
    this.emitSessionPush(IPC.agentEvent, push);
  }

  /**
   * Pushes a newly connected client needs immediately (v1.1): the
   * pending approval/question a run is parked on. The server calls
   * this for each fresh SSE subscription, so a remounted UI is shown
   * the pending card even before it asks agent:status.
   */
  pendingPushes(): Array<{ channel: string; payload: unknown }> {
    const out: Array<{ channel: string; payload: unknown }> = [];
    for (const req of this.broker.pendingList()) {
      out.push({ channel: IPC.approvalRequest, payload: req });
    }
    for (const req of this.questionBroker.pendingList()) {
      out.push({ channel: IPC.questionRequest, payload: req });
    }
    return out;
  }

  /**
   * The key a run/scan against the LIVE endpoint uses. Precedence
   * (v1.7): the ACTIVE profile's saved key (it belongs to that
   * endpoint), then the session key, then the environment key. A
   * profile without a saved key falls through to the session/env key,
   * exactly as before profiles had keys.
   */
  private effectiveApiKey(): string | undefined {
    if (this.activeProfileId) {
      const key = this.profileKeys.get(this.activeProfileId);
      if (key) return key;
    }
    return this.sessionApiKey ?? this.baseConfig.provider.apiKey;
  }

  /** Persists the per-profile key map (v1.7). */
  private saveProfileKeys(): void {
    this.store.setSetting(
      PROFILE_KEYS_SETTING,
      JSON.stringify(Object.fromEntries(this.profileKeys)),
    );
  }

  /** Drops saved keys whose profile no longer exists (v1.7). */
  private pruneProfileKeys(): void {
    let changed = false;
    for (const id of [...this.profileKeys.keys()]) {
      if (!this.profiles.some((p) => p.id === id)) {
        this.profileKeys.delete(id);
        changed = true;
      }
    }
    if (changed) this.saveProfileKeys();
  }

  private buildProvider(): ModelProvider {
    const apiKey = this.effectiveApiKey();
    return new OpenAICompatibleProvider({
      baseUrl: this.baseUrl,
      model: this.model,
      ...(apiKey ? { apiKey } : {}),
      timeoutMs: this.baseConfig.provider.timeoutMs,
    });
  }

  private requireWorkspace(): Workspace {
    if (!this.workspace) {
      throw new ForgeError("WORKSPACE_ERROR", "No workspace is open. Open a folder first.");
    }
    return this.workspace;
  }

  private toolContext(): ToolContext {
    const workspace = this.requireWorkspace();
    if (!this.sessionId) {
      throw new ForgeError("WORKSPACE_ERROR", "No desktop session is open for this workspace.");
    }
    return {
      workspace,
      store: this.store,
      sessionId: this.sessionId,
      approvals: this.broker.handler,
      proposals: this.proposals,
      plan: this.plan,
      askUser: this.questionBroker.handler,
      mode: this.mode,
      provider: this.provider,
      mcp: this.mcpManager,
      formatter: { auto: this.formattersAuto },
      ...(this.diagnosticsState ? { diagnostics: this.diagnosticsState } : {}),
      ...(this.instructions ? { instructions: this.instructions } : {}),
      policy: { strictApprovals: this.strictApprovals },
      ...(this.skillsDir
        ? { skills: { dir: this.skillsDir, disabled: new Set(this.skillsDisabled) } }
        : {}),
    };
  }

  private unwrap<T>(result: ToolResult): T {
    if (!result.ok) {
      throw new ForgeError(result.error.code as ErrorCode, result.error.message);
    }
    return result.data as T;
  }

  private async runNamedTool<T>(name: string, input: unknown): Promise<T> {
    const tool = getTool(name);
    if (!tool) throw new ForgeError("INTERNAL", `Tool not registered: ${name}`);
    const result = await runTool(tool, this.toolContext(), input);
    return this.unwrap<T>(result);
  }

  // ---- workspace ------------------------------------------------------

  async openWorkspace(raw: unknown): Promise<WorkspaceInfo> {
    return this.openFromPayload(raw);
  }

  /**
   * Opens an existing folder by path with no dialog involved (the Home
   * screen's project rows). Workspace.open validates that the path exists
   * and is a directory and refuses with a typed WORKSPACE_ERROR otherwise.
   */
  async openWorkspacePath(raw: unknown): Promise<WorkspaceInfo> {
    return this.openFromPayload(raw);
  }

  private async openFromPayload(raw: unknown): Promise<WorkspaceInfo> {
    const rec = asRecord(raw, "workspace:open payload");
    const path = assertString(rec["path"], "path", 4096);
    if (this.activeRun) {
      this.activeRun.controller.abort();
      this.broker.denyAll();
      this.activeRun = null;
    }
    // Workspace close/open: MCP servers are stopped (they restart
    // lazily on the next run) — server processes never leak across
    // workspaces.
    await this.mcpManager.closeAll();
    const workspace = await Workspace.open(path);
    this.workspace = workspace;
    this.cancelPlanHandover();
    this.proposals = new ProposalStore();
    this.plan = new PlanStore();
    this.history = [];
    this.diagnosticsState = null;
    this.instructions = await loadInstructions(workspace.root);
    this.sessionId = this.store.createSession(workspace.root, "desktop");
    this.mode = this.readMode(this.sessionId);
    this.recordRecent(workspace.root);
    return this.workspaceInfoOrThrow();
  }

  // ---- composer mode (v1.4) --------------------------------------------

  private modeKey(sessionId: string): string {
    return `session.mode.${sessionId}`;
  }

  /** The persisted Plan/Build mode for a session; default "build". */
  private readMode(sessionId: string): AgentMode {
    return this.store.getSetting(this.modeKey(sessionId)) === "plan" ? "plan" : "build";
  }

  private persistMode(): void {
    if (this.sessionId) this.store.setSetting(this.modeKey(this.sessionId), this.mode);
  }

  /** The current session's composer mode. */
  getMode(): { mode: AgentMode } {
    return { mode: this.mode };
  }

  setMode(raw: unknown): { mode: AgentMode } {
    const rec = asRecord(raw, "agent:setMode payload");
    const mode = rec["mode"];
    if (mode !== "plan" && mode !== "build") {
      throw new ForgeError("INVALID_INPUT", 'mode must be "plan" or "build".');
    }
    // A manual switch is the user deciding the mode question
    // themselves: any pending Plan→Build handover offer goes stale.
    this.cancelPlanHandover();
    this.mode = mode;
    this.persistMode();
    return { mode: this.mode };
  }

  private workspaceInfoOrThrow(): WorkspaceInfo {
    const workspace = this.requireWorkspace();
    return {
      root: workspace.root,
      name: basename(workspace.root),
      ...(this.sessionId ? { sessionId: this.sessionId } : {}),
      instructions: (this.instructions?.files ?? []).map((f) => ({
        path: f.path,
        name: f.name,
        source: f.source,
        chars: f.chars,
      })),
      instructionsTruncated: this.instructions?.truncated ?? false,
    };
  }

  workspaceInfo(): WorkspaceInfo | null {
    if (!this.workspace) return null;
    return this.workspaceInfoOrThrow();
  }

  /** Flat list of every workspace file (secrets excluded) for @mentions (v1.3). */
  async listAllFiles(): Promise<{ files: string[] }> {
    const workspace = this.requireWorkspace();
    const { entries } = await workspace.listFiles(".");
    return { files: entries.filter((e) => e.type === "file").map((e) => e.path) };
  }

  /** The context window in effect: active profile's, else the stored setting, else the default. */
  effectiveContextWindow(): number {
    const profile = this.activeProfileId
      ? this.profiles.find((p) => p.id === this.activeProfileId)
      : undefined;
    return profile?.contextWindow ?? this.contextWindowSetting ?? DEFAULT_CONTEXT_WINDOW;
  }

  /** Current plan checklist (mirrors the update_plan tool state). */
  getPlan(): PlanStore {
    return this.plan;
  }

  /** Recently opened workspaces, most recent first (Home screen). */
  listRecents(): RecentWorkspace[] {
    return this.readRecents();
  }

  private readRecents(): RecentWorkspace[] {
    const raw = this.store.getSetting(RECENTS_KEY);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!Array.isArray(parsed)) return [];
      const out: RecentWorkspace[] = [];
      for (const entry of parsed) {
        if (typeof entry !== "object" || entry === null) continue;
        const rec = entry as Record<string, unknown>;
        if (
          typeof rec["root"] === "string" &&
          typeof rec["name"] === "string" &&
          typeof rec["lastOpenedAt"] === "string"
        ) {
          out.push({
            root: rec["root"],
            name: rec["name"],
            lastOpenedAt: rec["lastOpenedAt"],
          });
        }
      }
      return out.slice(0, MAX_RECENTS);
    } catch {
      return [];
    }
  }

  private recordRecent(root: string): void {
    const rest = this.readRecents().filter((r) => r.root !== root);
    const recents: RecentWorkspace[] = [
      { root, name: basename(root), lastOpenedAt: new Date().toISOString() },
      ...rest,
    ].slice(0, MAX_RECENTS);
    this.store.setSetting(RECENTS_KEY, JSON.stringify(recents));
  }

  // ---- files & git ----------------------------------------------------

  async listFiles(raw: unknown): Promise<FileListData> {
    const rec = asRecord(raw, "files:list payload");
    const relPath =
      rec["relPath"] === undefined ? "." : assertString(rec["relPath"], "relPath", 500);
    const workspace = this.requireWorkspace();
    const r = await workspace.listDir(relPath);
    const out: FileListData = { path: r.path, entries: r.entries };
    return out;
  }

  async readFile(raw: unknown): Promise<FileReadData> {
    const rec = asRecord(raw, "files:read payload");
    const relPath = assertString(rec["relPath"], "relPath", 500);
    const workspace = this.requireWorkspace();
    const r = await workspace.readFile(relPath);
    const out: FileReadData = {
      path: r.path,
      content: r.content,
      bytes: r.bytes,
      truncated: r.truncated,
    };
    return out;
  }

  async gitStatus(): Promise<IpcGitStatus> {
    const data = await this.runNamedTool<IpcGitStatus>("get_git_status", {});
    return data;
  }

  async gitDiff(raw?: unknown): Promise<IpcGitDiff> {
    let input: { path?: string } = {};
    if (raw !== undefined && raw !== null) {
      const rec = asRecord(raw, "git:diff payload");
      if (rec["path"] !== undefined) {
        input = { path: assertString(rec["path"], "path", 500) };
      }
    }
    const data = await this.runNamedTool<IpcGitDiff>("get_git_diff", input);
    return data;
  }

  async createCheckpoint(): Promise<CheckpointData> {
    const data = await this.runNamedTool<CheckpointData>("create_checkpoint", {});
    return data;
  }

  // ---- v1.6: undo, worktrees, VS Code, export --------------------------

  /** Undo availability for the current session: its newest auto-checkpoint. */
  undoState(): UndoState {
    if (!this.sessionId) return { available: false };
    const record = latestAutoCheckpoint(this.store, this.sessionId);
    if (!record) return { available: false };
    return {
      available: true,
      checkpointId: record.id,
      label: record.label,
      createdAt: record.createdAt,
    };
  }

  /**
   * Undo the last turn: restores the workspace files to the current
   * session's newest auto-checkpoint and consumes it (a second Undo
   * targets the turn before). The CONFIRMATION lives in the UI — the
   * renderer only calls this after the user confirms the destructive
   * restore on the confirmation card. A conversation note is appended
   * to the session history (and persisted) either way the files land.
   */
  async undoLastTurn(): Promise<UndoData> {
    const workspace = this.requireWorkspace();
    if (!this.sessionId) {
      throw new ForgeError("WORKSPACE_ERROR", "No desktop session is open for this workspace.");
    }
    if (this.activeRun) {
      throw new ForgeError(
        "INVALID_INPUT",
        "Cannot undo while a run is in progress. Stop the run or wait for it to finish first.",
      );
    }
    const record = latestAutoCheckpoint(this.store, this.sessionId);
    if (!record) {
      throw new ForgeError(
        "NOT_FOUND",
        "No auto-checkpoint exists for this session yet — Undo becomes available after the first turn.",
      );
    }
    const { filesRestored } = await restoreCheckpoint(workspace, record);
    await deleteCheckpointSnapshot(workspace, record);
    this.store.deleteCheckpointRecord(record.id);
    const note =
      `Undid the last turn: the workspace files were restored to the auto-checkpoint taken ` +
      `before that turn (${record.label}; ${filesRestored} file(s) restored). Changes made ` +
      `during that turn are no longer in the files.`;
    this.history.push({ role: "assistant", content: note });
    this.store.saveSessionMessages(
      this.sessionId,
      this.history,
      this.store.latestSessionEventSeq(this.sessionId),
    );
    this.store.recordAudit({
      sessionId: this.sessionId,
      kind: "session",
      summary: `Undo last turn: restored auto-checkpoint ${record.label} (${filesRestored} files).`,
      ok: true,
      detail: { checkpointId: record.id, label: record.label, filesRestored },
    });
    return { checkpointId: record.id, filesRestored, note };
  }

  /**
   * Creates a worktree copy of a git workspace (the current one, or the
   * path given — Home project rows pass theirs) and records the copy in
   * recents so it opens as its own project. Does not switch workspaces.
   */
  async createWorktree(raw?: unknown): Promise<WorktreeData> {
    let targetRoot = this.workspace?.root;
    if (raw !== undefined && raw !== null) {
      const rec = asRecord(raw, "workspace:worktree payload");
      if (rec["path"] !== undefined) {
        targetRoot = assertString(rec["path"], "path", 4096);
      }
    }
    if (!targetRoot) {
      throw new ForgeError("WORKSPACE_ERROR", "No workspace is open. Open a folder first.");
    }
    const ws =
      this.workspace && this.workspace.root === targetRoot
        ? this.workspace
        : await Workspace.open(targetRoot);
    const result = await createWorktreeCopy(ws.root);
    this.recordRecent(result.root);
    return {
      root: result.root,
      name: basename(result.root),
      branch: result.branch,
      sourceRoot: result.sourceRoot,
    };
  }

  /**
   * Opens the current workspace in VS Code by spawning `code <root>`
   * (argument array, no shell). On Windows `code` is a `.cmd` shim, so
   * the spawn goes through the shared Windows spawn resolution first;
   * if resolution fails the bare spawn still runs and its error path
   * stays honest. When the CLI is not on PATH the error says exactly
   * that — no silent failure, no fake success.
   */
  async openInVsCode(): Promise<{ launched: boolean }> {
    const workspace = this.requireWorkspace();
    let command = "code";
    let args: string[] = [workspace.root];
    try {
      const target = await resolveSpawnTarget("code", args, {
        cwd: workspace.root,
        env: process.env,
      });
      command = target.command;
      args = target.args;
    } catch {
      // Resolution refused (e.g. a batch program with no Node entry):
      // fall through to the bare spawn, whose error stays honest.
    }
    return new Promise((resolvePromise, rejectPromise) => {
      const child = spawn(command, args, { detached: true, stdio: "ignore" });
      child.on("error", (err) => {
        rejectPromise(
          new ForgeError(
            "WORKSPACE_ERROR",
            `Could not open VS Code: the "code" command was not found on PATH (${err.message}). Install VS Code (or add its CLI to PATH) and try again.`,
          ),
        );
      });
      child.on("spawn", () => {
        child.unref();
        resolvePromise({ launched: true });
      });
    });
  }

  /** Renders a stored session as Markdown or JSON for export (v1.6). */
  exportSession(raw: unknown): ExportData {
    const rec = asRecord(raw, "sessions:export payload");
    const format = rec["format"];
    if (format !== "markdown" && format !== "json") {
      throw new ForgeError("INVALID_INPUT", 'format must be "markdown" or "json".');
    }
    const id =
      rec["id"] !== undefined ? assertString(rec["id"], "id", 200) : (this.sessionId ?? "");
    if (!id) {
      throw new ForgeError("WORKSPACE_ERROR", "No session to export.");
    }
    const out = buildSessionExport(this.store, id, format);
    return { filename: out.filename, content: out.content, format: out.format };
  }

  /**
   * Starts a fresh session in the open workspace (v1.6 session tabs):
   * new session id, empty history/plan/proposals — the workspace (and
   * its instructions) stay as they are. Refused while a run is active.
   */
  newSession(): { sessionId: string } {
    const workspace = this.requireWorkspace();
    if (this.activeRun) {
      throw new ForgeError(
        "INVALID_INPUT",
        "A run is in progress. Stop it or wait for it to finish before starting a new session.",
      );
    }
    this.cancelPlanHandover();
    this.proposals = new ProposalStore();
    this.plan = new PlanStore();
    this.history = [];
    this.diagnosticsState = null;
    this.sessionId = this.store.createSession(workspace.root, "desktop");
    this.mode = this.readMode(this.sessionId);
    return { sessionId: this.sessionId };
  }

  /**
   * Permanently deletes a session record (the session "…" menu's
   * Delete action; the renderer confirms first, warning that an
   * active run will be stopped). Deleting a NON-live session touches
   * nothing else. Deleting the LIVE session stops its run first
   * (abort + brokers settled + queued follow-ups dropped + any
   * pending handover offer cancelled), deletes the record, and opens
   * a fresh empty session in its place — the same live-session
   * invariant opening a workspace maintains; the caller navigates
   * (another tab, or Home) as it chooses. The deletion is audited.
   */
  deleteSession(raw: unknown): DeleteSessionData {
    const rec = asRecord(raw, "sessions:delete payload");
    const id = assertString(rec["id"], "id", 200);
    if (!this.store.getSession(id)) {
      throw new ForgeError("NOT_FOUND", `No stored session with id ${id}.`);
    }
    const wasLive = id === this.sessionId;
    let stoppedRun = false;
    if (wasLive) {
      if (this.activeRun) {
        this.activeRun.controller.abort();
        this.broker.denyAll();
        this.questionBroker.cancelAll();
        this.activeRun = null;
        stoppedRun = true;
      }
      this.cancelPlanHandover();
      this.followUpQueue = [];
    }
    this.store.deleteSession(id);
    this.store.recordAudit({
      sessionId: id,
      kind: "session",
      summary: `Session deleted permanently${stoppedRun ? " (its active run was stopped first)" : ""}.`,
      ok: true,
    });
    if (wasLive) {
      this.proposals = new ProposalStore();
      this.plan = new PlanStore();
      this.history = [];
      this.diagnosticsState = null;
      this.sessionId = this.workspace
        ? this.store.createSession(this.workspace.root, "desktop")
        : null;
      if (this.sessionId) this.mode = this.readMode(this.sessionId);
    }
    return { deleted: true, wasLive, stoppedRun, sessionId: this.sessionId };
  }

  // ---- agent runs -----------------------------------------------------

  runAgent(raw: unknown): { runId: string; steered?: boolean; queued?: boolean } {
    const rec = asRecord(raw, "agent:run payload");
    const task = assertString(rec["task"], "task", 20000).trim();
    if (!task) throw new ForgeError("INVALID_INPUT", "The task is empty.");
    // Effort (v1.2): the composer sends its current effort choice with
    // the run; absent means the persisted ui.effort setting. "auto"
    // sends no reasoning_effort field to the provider at all.
    let effort: EffortSetting = this.effort;
    if (rec["effort"] !== undefined) {
      const e = rec["effort"];
      if (e !== "auto" && e !== "low" && e !== "medium" && e !== "high") {
        throw new ForgeError("INVALID_INPUT", 'effort must be "auto", "low", "medium", or "high".');
      }
      effort = e;
    }
    // Attachments (v1.3): validated shapes only; file contents are read
    // (and secret-checked) by the core when the run starts.
    let attachments: RunAttachment[] | undefined;
    if (rec["attachments"] !== undefined) {
      if (!Array.isArray(rec["attachments"]) || rec["attachments"].length > 20) {
        throw new ForgeError("INVALID_INPUT", "attachments must be an array of at most 20 items.");
      }
      attachments = rec["attachments"].map((a, i) => {
        const arec = asRecord(a, `attachments[${i}]`);
        if (arec["kind"] === "file") {
          return { kind: "file", path: assertString(arec["path"], `attachments[${i}].path`, 500) };
        }
        if (arec["kind"] === "text") {
          return {
            kind: "text",
            name: assertString(arec["name"], `attachments[${i}].name`, 200),
            content: assertString(arec["content"], `attachments[${i}].content`, 300_000),
          };
        }
        if (arec["kind"] === "image") {
          return {
            kind: "image",
            name: assertString(arec["name"], `attachments[${i}].name`, 200),
            dataUrl: assertString(arec["dataUrl"], `attachments[${i}].dataUrl`, 12_000_000),
          };
        }
        throw new ForgeError("INVALID_INPUT", `attachments[${i}].kind is not supported.`);
      }) as RunAttachment[];
    }
    // Composer mode (v1.4): the renderer sends its current Plan/Build
    // choice with the run; it becomes the session's persisted mode.
    if (rec["mode"] !== undefined) {
      if (rec["mode"] !== "plan" && rec["mode"] !== "build") {
        throw new ForgeError("INVALID_INPUT", 'mode must be "plan" or "build".');
      }
      // An explicit Build start supersedes a pending handover offer.
      if (rec["mode"] === "build") this.cancelPlanHandover();
      this.mode = rec["mode"];
      this.persistMode();
    }
    this.requireWorkspace();
    if (this.activeRun) {
      // Steer / queue (Tauri rebuild, the Codex semantics): while a run
      // is in flight the composer can inject a correction into the live
      // run ("steer" — appended as a user message at the next step
      // boundary) or line the task up as the next run ("queue"). Without
      // an explicit disposition the old refusal stands.
      const disposition = rec["disposition"];
      if (disposition === "steer") {
        this.activeRun.steerInbox.push(task);
        return { runId: this.activeRun.runId, steered: true };
      }
      if (disposition === "queue") {
        this.followUpQueue.push({
          task,
          ...(effort !== "auto" ? { effort } : {}),
          ...(attachments ? { attachments } : {}),
          mode: this.mode,
        });
        return { runId: this.activeRun.runId, queued: true };
      }
      throw new ForgeError(
        "INVALID_INPUT",
        "A run is already in progress. Stop it, steer it (disposition: \"steer\"), or queue the task (disposition: \"queue\").",
      );
    }
    this.assertRunnableModel();
    const runId = randomUUID();
    const controller = new AbortController();
    this.activeRun = {
      runId,
      controller,
      startedAt: new Date().toISOString(),
      mode: this.mode,
      steerInbox: [],
      ...(effort !== "auto" ? { effort } : {}),
      ...(attachments ? { attachments } : {}),
    };
    void this.executeRun(runId, task, controller.signal);
    return { runId };
  }

  /**
   * The honest no-model gate (v1.2). With an active profile, the model
   * must come from its scanned list: a profile with no scanned models
   * at all (server was down at add time, never rescanned) or with every
   * model disabled cannot run, and the error says exactly what to do —
   * a run must never silently fall back to a hand-typed name that the
   * endpoint may not even serve. When the live model is not among the
   * profile's enabled models, it is corrected to the first enabled one.
   */
  private assertRunnableModel(): void {
    const profile = this.activeProfileId
      ? this.profiles.find((p) => p.id === this.activeProfileId)
      : undefined;
    if (!profile) {
      if (!this.model) {
        throw new ForgeError(
          "PROVIDER_ERROR",
          "No model is configured. Add a provider in Settings → Providers — its models are scanned automatically — or pick a model in Settings → Models.",
        );
      }
      return;
    }
    if (profile.models.length === 0) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        `No models scanned for provider "${profile.name}" — rescan it in Settings → Providers, or check that the server at ${profile.baseUrl} is running.`,
      );
    }
    const enabled = enabledModelIds(profile);
    if (enabled.length === 0) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        `All models of provider "${profile.name}" are disabled — enable at least one in Settings → Models.`,
      );
    }
    if (!enabled.includes(this.model)) {
      this.model = enabled[0] as string;
      this.store.setSetting("provider.model", this.model);
      this.provider = this.buildProvider();
    }
  }

  private async executeRun(runId: string, task: string, signal: AbortSignal): Promise<void> {
    let result: AgentResult;
    /** The mode this run executed in, kept for the end-of-run
     * Plan→Build handover decision (this.mode may move on meanwhile). */
    let completedRunMode: AgentMode | undefined;
    /** The session this run belongs to: if the live session changes
     * mid-run (resume, delete, workspace switch — all of which abort
     * the run first), the finishing run must not write its transcript
     * into the successor session. */
    const runSessionId = this.sessionId;
    try {
      const runState = this.activeRun?.runId === runId ? this.activeRun : undefined;
      // Per-turn auto-checkpoint (v1.6): before a Build-mode user-prompt
      // run starts, snapshot the workspace so the turn can be undone.
      // This is the app's own safety net — it does NOT ask (see
      // checkpoints.ts / SECURITY.md for why that is not a policy
      // bypass). Plan mode is read-only, so no snapshot is taken there.
      // A failed snapshot never blocks the run: it is audited and shown
      // in Activity, and Undo simply stays unavailable for that turn.
      const runMode = runState?.mode ?? this.mode;
      completedRunMode = runMode;
      if (runMode === "build" && this.workspace && this.sessionId) {
        const turnKey = `session.autoTurn.${this.sessionId}`;
        const turn = (Number(this.store.getSetting(turnKey)) || 0) + 1;
        this.store.setSetting(turnKey, String(turn));
        try {
          const record = await createAutoCheckpoint(
            { workspace: this.workspace, store: this.store, sessionId: this.sessionId },
            turn,
          );
          this.pushAgentEvent(runId, {
            type: "tool_result",
            name: "auto_checkpoint",
            ok: true,
            detail: JSON.stringify({
              ok: true,
              data: { id: record.id, label: record.label, kind: record.kind },
            }),
          });
        } catch (err) {
          const fe = toForgeError(err);
          this.store.recordAudit({
            sessionId: this.sessionId,
            kind: "session",
            summary: `Auto-checkpoint failed before turn ${turn} (${fe.code}): ${fe.message} — the run continued without a safety net.`,
            ok: false,
          });
          this.pushAgentEvent(runId, {
            type: "tool_result",
            name: "auto_checkpoint",
            ok: false,
            detail: JSON.stringify({
              ok: false,
              error: { code: fe.code, message: fe.message },
            }),
          });
        }
      }
      const agent = new Agent(this.provider, this.toolContext());
      result = await agent.run(task, {
        maxIterations: this.baseConfig.maxAgentIterations,
        signal,
        ...(runState?.effort ? { effort: runState.effort } : {}),
        ...(runState?.mode ? { mode: runState.mode } : {}),
        history: this.history,
        contextWindow: this.effectiveContextWindow(),
        ...(runState?.attachments ? { attachments: runState.attachments } : {}),
        pollSteering: () => {
          if (this.activeRun?.runId !== runId) return [];
          const drained = this.activeRun.steerInbox;
          this.activeRun.steerInbox = [];
          return drained;
        },
        onEvent: (event) => {
          this.pushAgentEvent(runId, event);
        },
        // Incremental persistence (v1.1): the transcript is written at
        // every step boundary WHILE the run is in flight, stamped with
        // the event seq it is current through — not only at run end.
        onStep: (msgs) => {
          if (this.sessionId !== runSessionId || !runSessionId) return;
          this.history = msgs.filter((m) => m.role !== "system");
          try {
            this.store.saveSessionMessages(
              runSessionId,
              msgs,
              this.store.latestSessionEventSeq(runSessionId),
            );
          } catch {
            // Persistence trouble must never kill a live run; the
            // end-of-run save below is the backstop.
          }
        },
      });
      // Keep the session history (minus the system prompt) for the next
      // run's context + compaction — only when this run's session is
      // still the live one (see runSessionId above).
      if (runSessionId && this.sessionId === runSessionId) {
        this.history = result.messages.filter((m) => m.role !== "system");
        // Persist the conversation (v1.4) so the session can be resumed
        // after an app restart, and keep the latest diagnostics outcome.
        if (result.messages.length > 0) {
          this.store.saveSessionMessages(
            runSessionId,
            result.messages,
            this.store.latestSessionEventSeq(runSessionId),
          );
        }
        if (result.diagnostics) this.diagnosticsState = result.diagnostics;
      }
      this.lastContext = result.context;
    } catch (err) {
      const fe = toForgeError(err);
      const window = this.effectiveContextWindow();
      result = {
        finalText: `Internal error (${fe.code}): ${fe.message}`,
        iterations: 0,
        stopReason: "provider_error",
        toolCalls: [],
        checks: { status: "not_run", attempts: 0 },
        context: {
          estimatedTokens: 0,
          contextWindow: window,
          percent: 0,
          compacted: false,
          compactionFailed: false,
        },
        messages: [],
        mode: this.mode,
        diagnostics: this.diagnosticsState,
      };
    } finally {
      if (this.activeRun?.runId === runId) this.activeRun = null;
    }
    const { messages: _messages, ...ipcResult } = result;
    const done: AgentDonePush = { runId, result: ipcResult };
    // Any still-buffered streaming text precedes the completion in the
    // log, then the completion itself is logged + broadcast (v1.1).
    this.flushDeltas();
    this.emitSessionPush(IPC.agentDone, done);
    // v1.6: notify when a run completes (the sink gates on focus).
    this.fireNotify(
      "run_complete",
      result.stopReason === "final" ? "ForgeAgent run finished" : "ForgeAgent run stopped",
      result.finalText.slice(0, 200) || `Run ended (${result.stopReason}).`,
    );
    // Queued follow-ups (Tauri rebuild): start the next one, in order.
    // A follow-up that can no longer start (workspace closed, model
    // removed) is dropped with an audit note, never silently kept.
    if (!this.activeRun && this.followUpQueue.length > 0) {
      const next = this.followUpQueue.shift() as (typeof this.followUpQueue)[number];
      try {
        this.runAgent({
          task: next.task,
          ...(next.effort ? { effort: next.effort } : {}),
          ...(next.attachments ? { attachments: next.attachments } : {}),
          ...(next.mode ? { mode: next.mode } : {}),
        });
      } catch (err) {
        const fe = toForgeError(err);
        this.store.recordAudit({
          sessionId: this.sessionId ?? undefined,
          kind: "session",
          summary: `Queued follow-up dropped (${fe.code}): ${fe.message}`,
          ok: false,
        });
      }
    }
    // Plan→Build handover: a Plan-mode run that finished with a plan
    // offers the switch (through the question broker — see below).
    if (completedRunMode) this.maybeOfferPlanHandover(result, completedRunMode, runSessionId);
  }

  /**
   * Offers the Plan→Build switch after a Plan-mode run (the OpenCode
   * mode contract). Fires ONLY when every condition holds: the run
   * executed in Plan mode and finished normally, a plan actually
   * exists, the session is still in Plan mode (the user has not
   * switched by hand since), and no handover question is already
   * pending. The question goes through the question broker, so it is
   * persisted in the event log, re-delivered on re-attach, and listed
   * by agent:status — exactly like an ask_user question.
   */
  private maybeOfferPlanHandover(
    result: AgentResult,
    runMode: AgentMode,
    runSessionId: string | null,
  ): void {
    if (runMode !== "plan") return;
    if (result.stopReason !== "final") return;
    if (!this.sessionId || this.sessionId !== runSessionId || this.mode !== "plan") return;
    if (this.planHandover) return;
    const items = this.plan.list();
    if (items.length === 0) return;
    const { questionId, answer } = this.questionBroker.ask({
      question: HANDOVER_QUESTION,
      options: [HANDOVER_APPROVE, HANDOVER_DECLINE],
      allowFreeText: false,
    });
    this.planHandover = { questionId, sessionId: this.sessionId };
    this.store.recordAudit({
      sessionId: this.sessionId,
      kind: "session",
      summary: `Plan-mode run finished with a ${items.length}-item plan; asked whether to switch to Build mode and execute it.`,
      ok: true,
    });
    void answer.then((a) => this.resolvePlanHandover(questionId, a));
  }

  /**
   * Settles a handover question. Only the exact approve option acts:
   * the session flips to Build (persisted; the composer follows via
   * agent:status and the build run's done push) and a new run starts
   * automatically, seeded with the approved plan — the plan items stay
   * in the session's plan store, so the panel keeps showing the same
   * checklist and the build run ticks it off. Any other answer (the
   * decline option, Skip/cancel, free text) leaves everything in Plan
   * mode and executes nothing.
   */
  private resolvePlanHandover(questionId: string, answer: string | null): void {
    const pending = this.planHandover;
    if (!pending || pending.questionId !== questionId) return; // stale / already settled
    this.planHandover = null;
    if (pending.sessionId !== this.sessionId) return;
    if (answer !== HANDOVER_APPROVE) {
      this.store.recordAudit({
        sessionId: pending.sessionId,
        kind: "session",
        summary: "Plan handover declined; staying in Plan mode. Nothing was executed.",
        ok: true,
      });
      return;
    }
    const items = this.plan.list();
    if (items.length === 0) return;
    this.mode = "build";
    this.persistMode();
    this.store.recordAudit({
      sessionId: pending.sessionId,
      kind: "session",
      summary: "Plan approved: switched to Build mode and started executing the plan.",
      ok: true,
    });
    const task =
      `Execute the plan we just made in Plan mode — it was approved. Work through its ` +
      `items in order: the plan panel already shows them, so keep exactly one item ` +
      `in_progress and mark each item done with update_plan as you finish it. Do not ` +
      `re-plan from scratch; adjust the plan only if reality forces it, and say so. ` +
      `If a step turns out to be impossible, do NOT mark it done — report it honestly ` +
      `in your final summary.\n\nThe plan:\n` +
      items.map((it, i) => `${i + 1}. ${it.text}`).join("\n");
    try {
      if (this.activeRun) {
        // A run started while the question was up: line the execution
        // up behind it instead of refusing.
        this.followUpQueue.push({ task, mode: "build" });
      } else {
        this.runAgent({ task, mode: "build" });
      }
    } catch (err) {
      const fe = toForgeError(err);
      this.store.recordAudit({
        sessionId: pending.sessionId,
        kind: "session",
        summary: `Plan handover could not start the Build run (${fe.code}): ${fe.message}`,
        ok: false,
      });
    }
  }

  /**
   * Drops a pending handover question without acting on it: the user
   * took the mode decision into their own hands (manual switch) or
   * the session it belonged to went away. The broker question is
   * cancelled and a resolved push is logged, so any attached client
   * clears the card — the flow never fires spuriously afterwards.
   */
  private cancelPlanHandover(): void {
    const pending = this.planHandover;
    if (!pending) return;
    this.planHandover = null;
    if (this.questionBroker.respond(pending.questionId, null)) {
      this.emitSessionPush(IPC.questionResolved, {
        questionId: pending.questionId,
        answered: false,
      });
    }
  }

  /** Manual "Compact now" (v1.3): summarizes the stored session history. */
  async compactNow(): Promise<CompactData> {
    const window = this.effectiveContextWindow();
    const current = (): CompactData["context"] => {
      const tokens = estimateMessagesTokens(this.history);
      return {
        estimatedTokens: tokens,
        contextWindow: window,
        percent: contextPercent(tokens, window),
        compacted: false,
        compactionFailed: false,
      };
    };
    if (this.history.length <= 6) {
      return {
        compacted: false,
        compactionFailed: false,
        message: "Nothing to compact yet — the session history is still short.",
        context: current(),
      };
    }
    try {
      const system = { role: "system" as const, content: "(session system prompt)" };
      const compacted = await compactMessages(this.provider, [system, ...this.history]);
      this.history = compacted.messages.filter((m) => m.role !== "system");
      if (this.sessionId) {
        // The compacted history replaces the stored transcript too (v1.4).
        this.store.saveSessionMessages(
          this.sessionId,
          this.history,
          this.store.latestSessionEventSeq(this.sessionId),
        );
        this.store.recordAudit({
          sessionId: this.sessionId,
          kind: "session",
          summary: "Session context compacted manually by the user.",
          ok: true,
        });
      }
      const tokens = estimateMessagesTokens(this.history);
      return {
        compacted: true,
        compactionFailed: false,
        message: "Session compacted: older turns were replaced by a summary.",
        context: {
          estimatedTokens: tokens,
          contextWindow: window,
          percent: contextPercent(tokens, window),
          compacted: true,
          compactionFailed: false,
        },
      };
    } catch (err) {
      const fe = toForgeError(err);
      return {
        compacted: false,
        compactionFailed: true,
        message: `Compaction failed (${fe.code}): ${fe.message} The session was left uncompacted.`,
        context: { ...current(), compactionFailed: true },
      };
    }
  }

  // ---- questions (ask_user, v1.3) --------------------------------------

  respondQuestion(raw: unknown): { accepted: boolean } {
    const rec = asRecord(raw, "question:respond payload");
    const questionId = assertString(rec["questionId"], "questionId", 200);
    const answer = rec["answer"];
    if (answer !== null && typeof answer !== "string") {
      throw new ForgeError("INVALID_INPUT", "answer must be a string or null (cancel).");
    }
    if (typeof answer === "string" && answer.length > 4000) {
      throw new ForgeError("INVALID_INPUT", "answer is too long (max 4000 characters).");
    }
    const accepted = this.questionBroker.respond(questionId, answer);
    if (accepted) {
      // The answer joins the event log (v1.1): a replaying client sees
      // the question asked AND answered, in order. The answer text
      // itself is the user's own input to their own session store.
      this.emitSessionPush(IPC.questionResolved, { questionId, answered: answer !== null });
    }
    return { accepted };
  }

  cancelAgent(raw: unknown): { cancelled: boolean } {
    const rec = asRecord(raw, "agent:cancel payload");
    const runId = assertString(rec["runId"], "runId", 200);
    if (this.activeRun && this.activeRun.runId === runId) {
      this.activeRun.controller.abort();
      this.broker.denyAll();
      this.questionBroker.cancelAll();
      // Cancelling a run also drops its queued follow-ups: the user
      // pressed Stop, so nothing they lined up behind it should start.
      this.followUpQueue = [];
      return { cancelled: true };
    }
    return { cancelled: false };
  }

  get hasActiveRun(): boolean {
    return this.activeRun !== null;
  }

  // ---- approvals ------------------------------------------------------

  respondApproval(raw: unknown): { accepted: boolean } {
    const rec = asRecord(raw, "approval:respond payload");
    const approvalId = assertString(rec["approvalId"], "approvalId", 200);
    if (typeof rec["approved"] !== "boolean") {
      throw new ForgeError("INVALID_INPUT", "approved must be a boolean.");
    }
    const accepted = this.broker.respond(approvalId, rec["approved"]);
    if (accepted) {
      // The decision joins the event log (v1.1), so replay shows the
      // approval asked AND answered — and other attached clients clear
      // their card from the resolved push.
      this.emitSessionPush(IPC.approvalResolved, { approvalId, approved: rec["approved"] });
    }
    return { accepted };
  }

  // ---- provider & settings ---------------------------------------------

  async testProvider(): Promise<IpcConnectionReport> {
    const report = await this.provider.testConnection();
    const out: IpcConnectionReport = report;
    return out;
  }

  /**
   * The model ids the ACTIVE endpoint reports. This is the same
   * GET /models call the connection test makes; when the endpoint does
   * not answer, the failure surfaces as a typed error — never as an
   * empty list pretending the endpoint has no models.
   */
  async listModels(): Promise<ModelListData> {
    const report = await this.provider.testConnection();
    if (!report.ok) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        report.error ?? "The provider endpoint did not answer.",
      );
    }
    return { models: report.models ?? [], baseUrl: report.baseUrl, isLocal: report.isLocal };
  }

  /** The built-in provider catalog (v1.7) for the Add-provider picker. */
  listPresets(): IpcProviderPreset[] {
    return PROVIDER_PRESETS.map((p) => ({ ...p }));
  }

  /**
   * Scans ONE endpoint for its models (v1.2): the same GET /models the
   * connection test makes, against an arbitrary baseUrl, so adding or
   * rescanning a provider profile never requires typing a model name.
   * Key resolution (v1.7): a key typed into the add form (payload
   * `apiKey`) wins, then the saved key of the profile being rescanned
   * (payload `profileId`), then the key in effect for the live
   * endpoint. A failed scan is a typed PROVIDER_ERROR — never an empty
   * list pretending success. Payload keys are used for this request
   * only; persisting one is setProfileApiKey's job.
   */
  async scanProfile(raw: unknown): Promise<ScanProfileData> {
    const rec = asRecord(raw, "provider:scanProfile payload");
    const baseUrl = assertString(rec["baseUrl"], "baseUrl", 2000);
    let apiKey: string | undefined;
    const rawKey = rec["apiKey"];
    if (rawKey !== undefined && rawKey !== null) {
      if (typeof rawKey !== "string") {
        throw new ForgeError("INVALID_INPUT", "apiKey must be a string.");
      }
      const trimmed = rawKey.trim();
      if (trimmed.length > 500) {
        throw new ForgeError("INVALID_INPUT", "apiKey is too long (max 500 characters).");
      }
      if (trimmed) apiKey = trimmed;
    }
    if (!apiKey && rec["profileId"] !== undefined) {
      const profileId = assertString(rec["profileId"], "profileId", 200);
      if (!this.profiles.some((p) => p.id === profileId)) {
        throw new ForgeError("INVALID_INPUT", `Unknown provider profile id: ${profileId}`);
      }
      apiKey = this.profileKeys.get(profileId);
    }
    apiKey ??= this.effectiveApiKey();
    const provider = new OpenAICompatibleProvider({
      baseUrl,
      model: "",
      ...(apiKey ? { apiKey } : {}),
      timeoutMs: this.baseConfig.provider.timeoutMs,
    });
    const report = await provider.testConnection();
    if (!report.ok) {
      throw new ForgeError(
        "PROVIDER_ERROR",
        report.error ?? `The endpoint at ${baseUrl} did not answer.`,
      );
    }
    return {
      models: (report.models ?? []).slice(0, MAX_PROFILE_MODELS),
      baseUrl: report.baseUrl,
      isLocal: report.isLocal,
    };
  }

  /**
   * The bundled skills for the Skills settings page: name, description,
   * the user's enabled flag, and the full body for the preview. Skills
   * are scanned from the injected directory on every call, so toggling
   * and rescanning need no restart. No directory injected → empty list.
   */
  async listSkills(): Promise<IpcSkillInfo[]> {
    if (!this.skillsDir) return [];
    const disabled = new Set(this.skillsDisabled);
    const scanned = await scanSkills(this.skillsDir);
    return scanned.map((s) => ({
      name: s.name,
      description: s.description,
      enabled: !disabled.has(s.name),
      body: s.body,
    }));
  }

  /**
   * Slash commands for the composer popup + Commands settings page
   * (v1.5): the built-ins first, then the custom commands discovered
   * in the open workspace and ~/.forgeagent/commands (workspace wins
   * name clashes — including against a built-in name).
   */
  async listCommands(): Promise<IpcSlashCommand[]> {
    const out: IpcSlashCommand[] = [...BUILT_IN_SLASH_COMMANDS];
    if (this.workspace) {
      const custom = await discoverCommands(this.workspace.root);
      for (const c of custom) {
        const existing = out.findIndex((x) => x.name === c.name);
        const entry: IpcSlashCommand = {
          name: c.name,
          description: c.description,
          source: c.source,
          body: c.body,
        };
        if (existing >= 0) out[existing] = entry;
        else out.push(entry);
      }
    }
    return out;
  }

  /** Live MCP server statuses for Settings → MCP (v1.5). */
  mcpStatus(): IpcMcpServerStatus[] {
    return this.mcpManager.status().map((s) => ({
      name: s.name,
      state: s.state,
      trusted: s.trusted,
      transport: s.transport,
      tools: s.tools.map((t) => ({ name: t.name, description: t.description })),
      ...(s.error ? { error: s.error } : {}),
    }));
  }

  /** Restart one MCP server (Settings → MCP Restart action, v1.5). */
  async restartMcpServer(raw: unknown): Promise<IpcMcpServerStatus> {
    const rec = asRecord(raw, "mcp:restart payload");
    const name = assertString(rec["name"], "name", 100);
    const s = await this.mcpManager.restart(name);
    return {
      name: s.name,
      state: s.state,
      trusted: s.trusted,
      transport: s.transport,
      tools: s.tools.map((t) => ({ name: t.name, description: t.description })),
      ...(s.error ? { error: s.error } : {}),
    };
  }

  /** Static app facts for the General settings page. */
  appInfo(): AppInfo {
    return {
      version: this.appInfoDeps?.version ?? "unknown",
      dbPath: this.store.path,
      platform: this.appInfoDeps?.platform ?? process.platform,
      ...(this.skillsDir ? { skillsDir: this.skillsDir } : {}),
    };
  }

  getSettings(): SettingsView {
    return {
      baseUrl: this.baseUrl,
      model: this.model,
      theme: this.theme,
      apiKeySet: this.effectiveApiKey() !== undefined,
      sessionApiKeySet: this.sessionApiKey !== null,
      isLocal: isLocalBaseUrl(this.baseUrl),
      profiles: this.profiles.map((p) => ({
        ...p,
        models: p.models.map((m) => ({ ...m })),
        // v1.7: whether a key is saved for this profile — never the key.
        hasApiKey: this.profileKeys.has(p.id),
      })),
      activeProfileId: this.activeProfileId,
      effort: this.effort,
      strictApprovals: this.strictApprovals,
      contextWindow: this.effectiveContextWindow(),
      mcpServers: this.mcpServers.map((s) => ({
        ...s,
        ...(s.args ? { args: [...s.args] } : {}),
        ...(s.env ? { env: { ...s.env } } : {}),
      })),
      formattersAuto: this.formattersAuto,
      notificationsEnabled: this.notificationsEnabled,
    };
  }

  /**
   * The model a profile contributes when it becomes active: the live
   * model when it is one of the profile's enabled models (switching
   * away and back keeps your pick), else the first enabled model, else
   * "" (no enabled models — runs will refuse with the honest error).
   */
  private profileModel(profile: ProviderProfile): string {
    const enabled = enabledModelIds(profile);
    if (enabled.includes(this.model)) return this.model;
    return enabled[0] ?? "";
  }

  /** Points the live config at the active profile, if one is set.
   * Returns true when the live endpoint/model actually changed. */
  private applyActiveProfile(): boolean {
    if (!this.activeProfileId) return false;
    const profile = this.profiles.find((p) => p.id === this.activeProfileId);
    if (!profile) return false;
    const model = this.profileModel(profile);
    if (profile.baseUrl === this.baseUrl && model === this.model) return false;
    this.baseUrl = profile.baseUrl;
    this.model = model;
    this.store.setSetting("provider.baseUrl", this.baseUrl);
    this.store.setSetting("provider.model", this.model);
    return true;
  }

  /**
   * After a direct endpoint/model edit, the "active profile" link is
   * only kept while the live config still belongs to that profile: the
   * baseUrl must match and the live model must be one of the profile's
   * scanned models. The settings view never claims a profile is active
   * when it is not what the agent would actually call.
   */
  private syncActiveProfileLink(): void {
    if (!this.activeProfileId) return;
    const profile = this.profiles.find((p) => p.id === this.activeProfileId);
    if (!profile || profile.baseUrl !== this.baseUrl) {
      this.activeProfileId = null;
      this.store.setSetting("provider.activeProfileId", "");
      return;
    }
    if (
      this.model !== "" &&
      profile.models.length > 0 &&
      !profile.models.some((m) => m.id === this.model)
    ) {
      this.activeProfileId = null;
      this.store.setSetting("provider.activeProfileId", "");
    }
  }

  setSettings(raw: unknown): SettingsView {
    const patch = asRecord(raw, "settings:set payload");
    for (const key of Object.keys(patch)) {
      if (/api[-_]?key/i.test(key)) {
        throw new ForgeError(
          "INVALID_INPUT",
          `Refusing to store "${key}" as a setting: API keys travel only through the dedicated key channels (session key, or a profile's saved key via provider:setProfileApiKey).`,
        );
      }
      if (!SETTING_KEYS.has(key)) {
        throw new ForgeError("INVALID_INPUT", `Unknown settings key: ${key}`);
      }
    }
    let providerChanged = false;
    const baseUrl = patch["provider.baseUrl"];
    if (baseUrl !== undefined) {
      this.baseUrl = assertString(baseUrl, "provider.baseUrl", 2000);
      this.store.setSetting("provider.baseUrl", this.baseUrl);
      providerChanged = true;
    }
    const model = patch["provider.model"];
    if (model !== undefined) {
      this.model = assertString(model, "provider.model", 500);
      this.store.setSetting("provider.model", this.model);
      providerChanged = true;
    }
    let profilesTouched = false;
    const profilesRaw = patch["provider.profiles"];
    if (profilesRaw !== undefined) {
      const json = assertString(profilesRaw, "provider.profiles", 1_000_000);
      let parsed: unknown;
      try {
        parsed = JSON.parse(json) as unknown;
      } catch {
        throw new ForgeError("INVALID_INPUT", "provider.profiles must be a JSON array.");
      }
      this.profiles = validateProfiles(parsed);
      this.store.setSetting("provider.profiles", JSON.stringify(this.profiles));
      // v1.7: a deleted profile takes its saved key with it.
      this.pruneProfileKeys();
      profilesTouched = true;
    }
    const activeRaw = patch["provider.activeProfileId"];
    if (activeRaw !== undefined) {
      if (typeof activeRaw !== "string" || activeRaw.length > 200) {
        throw new ForgeError("INVALID_INPUT", "provider.activeProfileId must be a profile id.");
      }
      if (activeRaw !== "" && !this.profiles.some((p) => p.id === activeRaw)) {
        throw new ForgeError("INVALID_INPUT", `Unknown provider profile id: ${activeRaw}`);
      }
      this.activeProfileId = activeRaw === "" ? null : activeRaw;
      this.store.setSetting("provider.activeProfileId", activeRaw);
      profilesTouched = true;
    }
    if (profilesTouched) {
      // A deleted active profile clears the link; a set/edited active
      // profile re-points the live config at it.
      if (this.activeProfileId && !this.profiles.some((p) => p.id === this.activeProfileId)) {
        this.activeProfileId = null;
        this.store.setSetting("provider.activeProfileId", "");
      }
      if (this.applyActiveProfile()) providerChanged = true;
    } else if (providerChanged) {
      this.syncActiveProfileLink();
    }
    const theme = patch["ui.theme"];
    if (theme !== undefined) {
      if (theme !== "dark" && theme !== "light" && theme !== "system") {
        throw new ForgeError("INVALID_INPUT", 'ui.theme must be "dark", "light", or "system".');
      }
      this.theme = theme;
      this.store.setSetting("ui.theme", theme);
    }
    const effortRaw = patch["ui.effort"];
    if (effortRaw !== undefined) {
      if (
        effortRaw !== "auto" &&
        effortRaw !== "low" &&
        effortRaw !== "medium" &&
        effortRaw !== "high"
      ) {
        throw new ForgeError(
          "INVALID_INPUT",
          'ui.effort must be "auto", "low", "medium", or "high".',
        );
      }
      this.effort = effortRaw;
      this.store.setSetting("ui.effort", effortRaw);
    }
    const strictRaw = patch["safety.strictApprovals"];
    if (strictRaw !== undefined) {
      if (strictRaw !== "true" && strictRaw !== "false") {
        throw new ForgeError("INVALID_INPUT", 'safety.strictApprovals must be "true" or "false".');
      }
      this.strictApprovals = strictRaw === "true";
      this.store.setSetting("safety.strictApprovals", strictRaw);
    }
    const cwRaw = patch["provider.contextWindow"];
    if (cwRaw !== undefined) {
      const n = Number(assertString(cwRaw, "provider.contextWindow", 20));
      this.contextWindowSetting = assertContextWindow(n, "provider.contextWindow");
      this.store.setSetting("provider.contextWindow", String(this.contextWindowSetting));
    }
    const mcpRaw = patch["mcp.servers"];
    if (mcpRaw !== undefined) {
      const json = assertString(mcpRaw, "mcp.servers", 100_000);
      let parsed: unknown;
      try {
        parsed = JSON.parse(json) as unknown;
      } catch {
        throw new ForgeError("INVALID_INPUT", "mcp.servers must be a JSON array.");
      }
      this.mcpServers = validateMcpServers(parsed);
      this.store.setSetting("mcp.servers", JSON.stringify(this.mcpServers));
      // Changed/removed servers are closed by the manager; new ones
      // start lazily on first use.
      this.mcpManager.setServers(this.mcpServers as McpServerConfig[]);
    }
    const notifRaw = patch["ui.notifications"];
    if (notifRaw !== undefined) {
      if (notifRaw !== "true" && notifRaw !== "false") {
        throw new ForgeError("INVALID_INPUT", 'ui.notifications must be "true" or "false".');
      }
      this.notificationsEnabled = notifRaw === "true";
      this.store.setSetting("ui.notifications", notifRaw);
    }
    const fmtRaw = patch["formatters.auto"];
    if (fmtRaw !== undefined) {
      if (fmtRaw !== "true" && fmtRaw !== "false") {
        throw new ForgeError("INVALID_INPUT", 'formatters.auto must be "true" or "false".');
      }
      this.formattersAuto = fmtRaw === "true";
      this.store.setSetting("formatters.auto", fmtRaw);
    }
    const skillsRaw = patch["skills.disabled"];
    if (skillsRaw !== undefined) {
      const json = assertString(skillsRaw, "skills.disabled", 20_000);
      let parsed: unknown;
      try {
        parsed = JSON.parse(json) as unknown;
      } catch {
        throw new ForgeError("INVALID_INPUT", "skills.disabled must be a JSON array of names.");
      }
      if (
        !Array.isArray(parsed) ||
        parsed.length > 100 ||
        !parsed.every((x) => typeof x === "string" && x.length <= 100)
      ) {
        throw new ForgeError(
          "INVALID_INPUT",
          "skills.disabled must be a JSON array of at most 100 skill names.",
        );
      }
      this.skillsDisabled = parsed as string[];
      this.store.setSetting("skills.disabled", JSON.stringify(this.skillsDisabled));
    }
    if (providerChanged) this.provider = this.buildProvider();
    return this.getSettings();
  }

  /**
   * Accepts the API key from the settings UI. The key lives ONLY in this
   * process's memory and in the provider instance built from it — it is
   * never written to SQLite, logs, audit rows, or renderer state.
   */
  setSessionApiKey(raw: unknown): { apiKeySet: boolean } {
    const rec = asRecord(raw, "provider:setSessionApiKey payload");
    const value = rec["apiKey"];
    if (value !== null && typeof value !== "string") {
      throw new ForgeError("INVALID_INPUT", "apiKey must be a string or null.");
    }
    const trimmed = typeof value === "string" ? value.trim() : null;
    if (trimmed && trimmed.length > 500) {
      throw new ForgeError("INVALID_INPUT", "apiKey is too long (max 500 characters).");
    }
    this.sessionApiKey = trimmed ? trimmed : null;
    this.provider = this.buildProvider();
    return { apiKeySet: this.effectiveApiKey() !== undefined };
  }

  /**
   * Saves (or, with null/empty, removes) ONE profile's API key (v1.7).
   * The key is persisted in the local settings database under
   * "provider.profileKeys" — the user's own machine, like MCP server
   * env values — and reused for that profile's scans and runs until
   * replaced or removed (or the provider expires it). It is never
   * written to logs or audit rows, never included in session exports,
   * and never sent back to the renderer: the answer is only whether a
   * key is now set for the profile.
   */
  setProfileApiKey(raw: unknown): { profileId: string; apiKeySet: boolean } {
    const rec = asRecord(raw, "provider:setProfileApiKey payload");
    const profileId = assertString(rec["profileId"], "profileId", 200);
    if (!this.profiles.some((p) => p.id === profileId)) {
      throw new ForgeError("INVALID_INPUT", `Unknown provider profile id: ${profileId}`);
    }
    const value = rec["apiKey"];
    if (value !== null && value !== undefined && typeof value !== "string") {
      throw new ForgeError("INVALID_INPUT", "apiKey must be a string or null.");
    }
    const trimmed = typeof value === "string" ? value.trim() : null;
    if (trimmed && trimmed.length > 500) {
      throw new ForgeError("INVALID_INPUT", "apiKey is too long (max 500 characters).");
    }
    if (trimmed) this.profileKeys.set(profileId, trimmed);
    else this.profileKeys.delete(profileId);
    this.saveProfileKeys();
    // The live provider is rebuilt so a replaced/removed key on the
    // ACTIVE profile takes effect on the very next run.
    if (this.activeProfileId === profileId) this.provider = this.buildProvider();
    return { profileId, apiKeySet: this.profileKeys.has(profileId) };
  }

  // ---- sessions, history, audit ----------------------------------------

  listSessions(): IpcSessionInfo[] {
    return this.store
      .listSessions()
      .map((s) => ({ ...s, hasMessages: this.store.hasSessionMessages(s.id) }));
  }

  getSession(raw: unknown): SessionDetail {
    const rec = asRecord(raw, "sessions:get payload");
    const id = assertString(rec["id"], "id", 200);
    const session = this.store.getSession(id);
    if (!session) {
      throw new ForgeError("NOT_FOUND", `No stored session with id ${id}.`);
    }
    const events: IpcAuditEvent[] = this.store.listAudit(id);
    const out: SessionDetail = {
      session: { ...session, hasMessages: this.store.hasSessionMessages(id) },
      events,
      hasMessages: this.store.hasSessionMessages(id),
    };
    return out;
  }

  // ---- v1.1: run-state snapshot, event replay, re-attach ----------------

  /**
   * Maps stored messages to the renderer's display shape. Since v1.1
   * tool rows are INCLUDED (name + result JSON): a restored transcript
   * shows the tool activity the run actually produced, not just the
   * user/assistant text around it.
   */
  private displayMessages(stored: StoredMessage[]): ResumeData["messages"] {
    return stored
      .filter((m) => m.role !== "system")
      .map((m) =>
        m.role === "tool"
          ? {
              role: "tool" as const,
              content: m.content,
              ...(m.name ? { name: m.name } : {}),
            }
          : { role: m.role as "user" | "assistant", content: m.content },
      );
  }

  /**
   * The run-state snapshot (v1.1): everything a client needs to
   * re-attach to the live session — the active run (if any), the
   * approval/question a run is parked on (queryable pending state, not
   * a one-shot broadcast), the plan, the mode, the context meter, and
   * the event-log high-water mark. Navigation costs nothing because
   * none of this ever lived in the view.
   */
  agentStatus(): AgentStatusData {
    const pendingApproval = this.broker.pendingList()[0] ?? null;
    const pendingQuestion = this.questionBroker.pendingList()[0] ?? null;
    let context: AgentStatusData["context"] = null;
    if (this.sessionId) {
      if (this.activeRun && this.lastContext) {
        context = { ...this.lastContext };
      } else {
        const window = this.effectiveContextWindow();
        const tokens = estimateMessagesTokens(this.history);
        context = {
          estimatedTokens: tokens,
          contextWindow: window,
          percent: contextPercent(tokens, window),
          compacted: false,
          compactionFailed: false,
        };
      }
    }
    return {
      sessionId: this.sessionId,
      activeRun:
        this.activeRun && this.sessionId
          ? {
              runId: this.activeRun.runId,
              sessionId: this.sessionId,
              startedAt: this.activeRun.startedAt,
            }
          : null,
      pendingApproval,
      pendingQuestion,
      plan: this.plan.list(),
      mode: this.mode,
      context,
      queuedCount: this.followUpQueue.length,
      eventSeq: this.sessionId ? this.store.latestSessionEventSeq(this.sessionId) : 0,
    };
  }

  /**
   * Event replay (v1.1): the persisted events for a session after
   * `sinceSeq`. This is the second half of the re-attach protocol —
   * load the stored transcript (current through its lastEventSeq),
   * then replay from there to live.
   */
  sessionEvents(raw: unknown): SessionEventsData {
    const rec = asRecord(raw, "sessions:events payload");
    const sessionId =
      rec["sessionId"] !== undefined
        ? assertString(rec["sessionId"], "sessionId", 200)
        : (this.sessionId ?? "");
    if (!sessionId) {
      throw new ForgeError("WORKSPACE_ERROR", "No session is open and no sessionId was given.");
    }
    if (!this.store.getSession(sessionId)) {
      throw new ForgeError("NOT_FOUND", `No stored session with id ${sessionId}.`);
    }
    const sinceRaw = rec["sinceSeq"];
    const sinceSeq =
      typeof sinceRaw === "number" && Number.isFinite(sinceRaw) && sinceRaw > 0
        ? Math.floor(sinceRaw)
        : 0;
    const limitRaw = rec["limit"];
    const limit =
      typeof limitRaw === "number" && Number.isFinite(limitRaw)
        ? Math.max(1, Math.min(Math.floor(limitRaw), 5000))
        : 1000;
    const events = this.store.listSessionEvents(sessionId, sinceSeq, limit);
    return {
      sessionId,
      events: events.map((e) => ({
        seq: e.seq,
        runId: e.runId,
        channel: e.channel,
        payload: e.payload,
        ts: e.ts,
      })),
      latestSeq: this.store.latestSessionEventSeq(sessionId),
    };
  }

  /**
   * The stored transcript for re-attach (v1.1): display messages
   * (tool rows included) plus the event seq they are current through.
   * Defaults to the live session; an explicit id reads any session.
   */
  sessionMessages(raw: unknown): SessionMessagesData {
    const rec = asRecord(raw, "sessions:messages payload");
    const sessionId =
      rec["sessionId"] !== undefined
        ? assertString(rec["sessionId"], "sessionId", 200)
        : (this.sessionId ?? "");
    if (!sessionId) {
      throw new ForgeError("WORKSPACE_ERROR", "No session is open and no sessionId was given.");
    }
    if (!this.store.getSession(sessionId)) {
      throw new ForgeError("NOT_FOUND", `No stored session with id ${sessionId}.`);
    }
    const stored = this.store.loadSessionMessages(sessionId);
    return {
      sessionId,
      hasMessages: stored !== null,
      messages: stored ? this.displayMessages(stored) : [],
      lastEventSeq: this.store.sessionMessagesSeq(sessionId),
    };
  }

  /**
   * The supervision surface (v1.1): live status per session for tabs
   * and the Home list. Only the server's live session can be running
   * or waiting on input in this build; all other stored sessions are
   * idle, and only the live one is reported.
   */
  sessionsStatus(): SessionsStatusData {
    if (!this.sessionId) return { sessions: [] };
    const needsInput = this.broker.pendingCount > 0 || this.questionBroker.pendingCount > 0;
    return {
      sessions: [
        {
          sessionId: this.sessionId,
          status: this.activeRun ? (needsInput ? "needs_input" : "running") : "idle",
          ...(this.activeRun ? { runId: this.activeRun.runId } : {}),
        },
      ],
    };
  }

  /**
   * Resumes a stored session (v1.4): reopens its workspace, loads the
   * stored conversation as the live history, restores the session's
   * persisted Plan/Build mode, and continues in the SAME session id —
   * new runs append to the same transcript and audit trail. Sessions
   * created before v1.4 have no stored messages: resume still reopens
   * the workspace and session, with `hasMessages: false` so the UI can
   * show the audit-only notice honestly instead of faking a transcript.
   */
  async resumeSession(raw: unknown): Promise<ResumeData> {
    const rec = asRecord(raw, "sessions:resume payload");
    const id = assertString(rec["id"], "id", 200);
    const session = this.store.getSession(id);
    if (!session) {
      throw new ForgeError("NOT_FOUND", `No stored session with id ${id}.`);
    }
    if (!session.workspaceRoot) {
      throw new ForgeError(
        "WORKSPACE_ERROR",
        "This session has no recorded workspace and cannot be resumed.",
      );
    }
    if (this.activeRun) {
      this.activeRun.controller.abort();
      this.broker.denyAll();
      this.activeRun = null;
    }
    this.cancelPlanHandover();
    this.questionBroker.cancelAll();
    await this.mcpManager.closeAll();
    const workspace = await Workspace.open(session.workspaceRoot);
    this.workspace = workspace;
    this.proposals = new ProposalStore();
    this.plan = new PlanStore();
    this.diagnosticsState = null;
    this.instructions = await loadInstructions(workspace.root);
    this.sessionId = id;
    const stored = this.store.loadSessionMessages(id);
    this.history = stored ? stored.filter((m) => m.role !== "system") : [];
    this.mode = this.readMode(id);
    this.recordRecent(workspace.root);
    this.store.recordAudit({
      sessionId: id,
      kind: "session",
      summary:
        stored !== null
          ? `Session resumed with ${this.history.length} stored message(s).`
          : "Session resumed without stored messages (audit-only history).",
      ok: true,
    });
    // v1.1: the restored transcript includes tool rows — resuming
    // shows the whole conversation, not only its text turns.
    const display = this.displayMessages(this.history);
    const out: ResumeData = {
      session: { ...session, hasMessages: stored !== null },
      workspace: this.workspaceInfoOrThrow(),
      hasMessages: stored !== null,
      messages: display,
      mode: this.mode as IpcAgentMode,
    };
    return out;
  }

  clearHistory(): { sessions: number; auditEvents: number } {
    return this.store.clearHistory();
  }

  listAudit(raw: unknown): IpcAuditEvent[] {
    const rec = asRecord(raw, "audit:list payload");
    const rawLimit = rec["limit"];
    const limit =
      typeof rawLimit === "number" && Number.isFinite(rawLimit)
        ? Math.max(1, Math.min(Math.floor(rawLimit), 500))
        : 100;
    const events: IpcAuditEvent[] = this.store.listAuditRecent(limit);
    return events;
  }
}
