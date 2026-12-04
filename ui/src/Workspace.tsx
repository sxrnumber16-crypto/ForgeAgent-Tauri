import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from "solid-js";
import { onPush, onReconnect, rpc } from "./api";
import { Markdown } from "./Markdown";
import { Avatar, followUpDefault, Icon, MenuButton } from "./ui";
import { WindowControls } from "./WindowControls";
import type {
  AgentMode,
  AgentStatusData,
  ApprovalRequestPush,
  ApprovalResolvedPush,
  EffortSetting,
  ExportData,
  FileReadData,
  IpcAgentEvent,
  IpcAuditEvent,
  IpcGitDiff,
  IpcGitStatus,
  IpcSessionInfo,
  IpcSlashCommand,
  IpcStoredMessage,
  AgentDonePush,
  QuestionRequestPush,
  QuestionResolvedPush,
  DeleteSessionData,
  ResumeData,
  RunAttachmentInput,
  SessionLiveStatus,
  SessionEventsData,
  SessionMessagesData,
  SessionsStatusData,
  SettingsView,
  UndoState,
  WorkspaceInfo,
  WorktreeData,
} from "../../src/service/api-types";


interface PlanItem {
  text: string;
  status: "pending" | "in_progress" | "done";
}

type Item =
  | { id: number; kind: "user"; text: string }
  | { id: number; kind: "assistant"; text: string; streaming: boolean }
  | {
      id: number;
      kind: "tool";
      name: string;
      detail?: string;
      resultOk?: boolean;
      result?: string;
      startedAt?: number;
      durationMs?: number;
    }
  | { id: number; kind: "steering"; text: string }
  | { id: number; kind: "note"; text: string; tone: "info" | "error" };

type ToolItem = Extract<Item, { kind: "tool" }>;

let nextId = 1;
const nid = () => nextId++;

function parseJson(s: string | undefined): Record<string, unknown> | undefined {
  if (!s) return undefined;
  try {
    const v = JSON.parse(s) as unknown;
    return typeof v === "object" && v !== null ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function prettyDetail(detail: string | undefined): string {
  if (!detail) return "";
  try {
    return JSON.stringify(JSON.parse(detail), null, 1);
  } catch {
    return detail;
  }
}

function fmtDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

/** The one-line summary every tool row shows (v1.1). */
function toolSummary(item: ToolItem): string {
  const args = parseJson(item.detail);
  const data = parseJson(item.result)?.["data"] as Record<string, unknown> | undefined;
  const str = (v: unknown) => (typeof v === "string" ? v : undefined);
  switch (item.name) {
    case "run_command": {
      const cmd = str(args?.["command"]) ?? "";
      const rest = Array.isArray(args?.["args"]) ? (args["args"] as unknown[]).join(" ") : "";
      return `$ ${cmd} ${rest}`.trim();
    }
    case "propose_file_edit":
      return `Propose edit · ${str(args?.["path"]) ?? str(data?.["path"]) ?? ""}`;
    case "apply_file_edit":
      return `Apply edit · ${str(data?.["path"]) ?? ""}`;
    case "read_file":
    case "list_files":
      return str(args?.["path"]) ?? str(args?.["relPath"]) ?? "";
    case "search_files":
      return `Search · ${str(args?.["pattern"]) ?? ""}`;
    case "update_plan": {
      const items = (args?.["items"] as unknown[] | undefined) ?? [];
      return `Plan · ${items.length} item${items.length === 1 ? "" : "s"}`;
    }
    case "project_diagnostics":
      return "Project diagnostics";
    case "web_fetch":
      return str(args?.["url"]) ?? "";
    case "web_search":
      return `Search web · ${str(args?.["query"]) ?? ""}`;
    default: {
      if (!args) return "";
      for (const v of Object.values(args)) {
        if (typeof v === "string" && v.length > 0) return v;
      }
      return "";
    }
  }
}

/**
 * One tool row (v1.1): a one-line summary with status + duration,
 * expanding in place. File edits lead with their inline diff and
 * commands with a terminal-style block — the two surfaces a user
 * actually verifies — everything else expands to a readable detail,
 * with the raw JSON kept as the deepest level.
 */
function ToolRow(props: { item: ToolItem }) {
  const item = props.item;
  const resultObj = parseJson(item.result);
  const data = resultObj?.["data"] as Record<string, unknown> | undefined;
  const errorObj = resultObj?.["error"] as Record<string, unknown> | undefined;

  const diffText = (): string | null => {
    if (item.name !== "propose_file_edit") return null;
    const d = data?.["diff"];
    return typeof d === "string" && d.length > 0 ? d : null;
  };
  const commandData = (): {
    exitCode: number | null;
    stdout: string;
    stderr: string;
    timedOut: boolean;
    durationMs?: number;
  } | null => {
    if (item.name !== "run_command" || !data) return null;
    return {
      exitCode: typeof data["exitCode"] === "number" ? (data["exitCode"] as number) : null,
      stdout: typeof data["stdout"] === "string" ? (data["stdout"] as string) : "",
      stderr: typeof data["stderr"] === "string" ? (data["stderr"] as string) : "",
      timedOut: data["timedOut"] === true,
      ...(typeof data["durationMs"] === "number"
        ? { durationMs: data["durationMs"] as number }
        : {}),
    };
  };
  const richKind = (): "diff" | "command" | "generic" =>
    diffText() ? "diff" : commandData() ? "command" : "generic";
  const [open, setOpen] = createSignal(richKind() !== "generic" && item.result !== undefined);
  createEffect(() => {
    // Rich rows open themselves once their payload lands.
    if (item.result !== undefined && richKind() !== "generic") setOpen(true);
  });
  const duration = (): string | null => {
    if (typeof item.durationMs === "number") return fmtDuration(item.durationMs);
    const cd = commandData();
    if (cd?.durationMs !== undefined) return fmtDuration(cd.durationMs);
    return null;
  };
  const diffCounts = (): { add: number; del: number } | null => {
    const d = diffText();
    if (!d) return null;
    let add = 0;
    let del = 0;
    for (const line of d.split("\n")) {
      if (line.startsWith("+") && !line.startsWith("+++")) add++;
      else if (line.startsWith("-") && !line.startsWith("---")) del++;
    }
    return { add, del };
  };

  return (
    <div class="text-[13px]">
      <button
        class="w-full flex items-center gap-2 min-h-6 text-left"
        onClick={() => setOpen(!open())}
      >
        <Show
          when={item.resultOk !== undefined}
          fallback={<span class="w-2 h-2 ml-0.5 rounded-full bg-ember-400 pulse-dot shrink-0" />}
        >
          <span class={`shrink-0 flex ${item.resultOk ? "text-mint-400" : "text-rose-400"}`}>
            <Icon name={item.resultOk ? "check" : "x"} size={13} />
          </span>
        </Show>
        <span class="font-medium text-ink-200 shrink-0">{item.name}</span>
        <span class="text-ink-400 truncate flex-1">{toolSummary(item)}</span>
        <Show when={diffCounts()}>
          {(c) => (
            <span class="shrink-0 font-mono text-xs">
              <span class="text-mint-400">+{c().add}</span>{" "}
              <span class="text-rose-400">−{c().del}</span>
            </span>
          )}
        </Show>
        <Show when={duration()}>
          <span class="text-ink-600 shrink-0 text-xs">{duration()}</span>
        </Show>
        <span
          class="text-ink-600 shrink-0 flex transition-transform"
          style={{ transform: open() ? "rotate(90deg)" : undefined }}
        >
          <Icon name="chevronRight" size={13} />
        </span>
      </button>
      <Show when={open()}>
        <div class="ml-[7px] mt-1 border-l border-line pl-4 pb-1 text-xs">
        <Show when={diffText()}>
          {(d) => (
            <pre class="mt-2 text-[11px] leading-relaxed overflow-x-auto bg-ink-950/60 rounded p-2 max-h-80 overflow-y-auto">
              <For each={d().split("\n")}>
                {(line) => (
                  <div
                    class={
                      line.startsWith("+") && !line.startsWith("+++")
                        ? "diff-add"
                        : line.startsWith("-") && !line.startsWith("---")
                          ? "diff-del"
                          : line.startsWith("@@")
                            ? "text-sky-400"
                            : "text-ink-300"
                    }
                  >
                    {line || " "}
                  </div>
                )}
              </For>
            </pre>
          )}
        </Show>
        <Show when={commandData()}>
          {(cd) => (
            <div class="mt-2 bg-ink-950/60 rounded p-2 font-mono">
              <div class="text-ink-200 whitespace-pre-wrap break-all">{toolSummary(item)}</div>
              <Show when={cd().stdout || cd().stderr}>
                <pre class="mt-1.5 whitespace-pre-wrap break-all text-ink-300 max-h-64 overflow-y-auto">
                  {cd().stdout}
                  {cd().stderr}
                </pre>
              </Show>
              <div class={`mt-1.5 ${cd().exitCode === 0 && !cd().timedOut ? "text-mint-400" : "text-rose-400"}`}>
                {cd().timedOut ? "timed out" : `exit ${cd().exitCode ?? "killed"}`}
                {cd().durationMs !== undefined ? ` · ${fmtDuration(cd().durationMs!)}` : ""}
              </div>
            </div>
          )}
        </Show>
        <Show when={richKind() === "generic" && (item.detail || item.result !== undefined)}>
          <Show when={errorObj}>
            <div class="mt-2 text-rose-400 whitespace-pre-wrap break-all">
              {String(errorObj?.["message"] ?? "Tool failed.")}
            </div>
          </Show>
          <details class="mt-1.5">
            <summary class="cursor-pointer text-ink-400">raw</summary>
            <Show when={item.detail}>
              <pre class="mt-1 whitespace-pre-wrap break-all text-ink-300 max-h-48 overflow-y-auto">
                {prettyDetail(item.detail)}
              </pre>
            </Show>
            <Show when={item.result !== undefined}>
              <pre
                class={`mt-1 whitespace-pre-wrap break-all max-h-48 overflow-y-auto ${
                  item.resultOk ? "text-ink-400" : "text-rose-400"
                }`}
              >
                {prettyDetail(item.result)}
              </pre>
            </Show>
          </details>
        </Show>
        </div>
      </Show>
    </div>
  );
}

/** The skill name a load_skill call asked for. */
function skillNameOf(item: ToolItem): string {
  const args = parseJson(item.detail);
  const name = args?.["name"];
  return typeof name === "string" && name ? name : "skill";
}

/**
 * Consecutive load_skill calls grouped into one quiet activity row —
 * "Used N Skill" — expanding to a row per skill with its outcome
 * (loaded, still running, or the failure in red). Mirrors the
 * reference app's context-activity grouping (v1.2).
 */
function SkillGroup(props: {
  items: ToolItem[];
  open: boolean;
  onToggle: () => void;
}) {
  const failed = () => props.items.some((i) => i.resultOk === false);
  const running = () => props.items.some((i) => i.resultOk === undefined);
  return (
    <div class="text-[13px]">
      <button
        class="w-full flex items-center gap-2 min-h-6 text-left"
        onClick={props.onToggle}
      >
        <Show
          when={!running()}
          fallback={<span class="w-2 h-2 ml-0.5 rounded-full bg-ember-400 pulse-dot shrink-0" />}
        >
          <span class={`shrink-0 flex ${failed() ? "text-rose-400" : "text-mint-400"}`}>
            <Icon name={failed() ? "x" : "check"} size={13} />
          </span>
        </Show>
        <span class="text-ink-400">
          Used <span class="text-ink-100 font-medium">{props.items.length}</span> Skill
        </span>
        <span
          class="text-ink-600 shrink-0 flex transition-transform"
          style={{ transform: props.open ? "rotate(90deg)" : undefined }}
        >
          <Icon name="chevronRight" size={13} />
        </span>
      </button>
      <Show when={props.open}>
        <div class="ml-[7px] mt-1 border-l border-line pl-4 pb-1 flex flex-col gap-1">
          <For each={props.items}>
            {(item) => {
              const name = skillNameOf(item);
              const errMsg = parseJson(item.result)?.["error"] as
                | Record<string, unknown>
                | undefined;
              return (
                <div class="flex flex-col">
                  <div class="flex items-center gap-2 min-h-6">
                    <Show
                      when={item.resultOk !== undefined}
                      fallback={
                        <span class="w-2 h-2 ml-0.5 rounded-full bg-ember-400 pulse-dot shrink-0" />
                      }
                    >
                      <span
                        class={`shrink-0 flex ${item.resultOk ? "text-mint-400" : "text-rose-400"}`}
                      >
                        <Icon name={item.resultOk ? "check" : "x"} size={13} />
                      </span>
                    </Show>
                    <Show
                      when={item.resultOk === false}
                      fallback={
                        <span class="text-ink-300">
                          Skill {name}
                          <Show when={item.resultOk === true}>
                            <span class="text-ink-600"> · loaded</span>
                          </Show>
                        </span>
                      }
                    >
                      <span class="text-rose-400">Unable to load skill {name}</span>
                    </Show>
                    <Show when={typeof item.durationMs === "number"}>
                      <span class="text-ink-600 text-xs">{fmtDuration(item.durationMs!)}</span>
                    </Show>
                  </div>
                  <Show when={item.resultOk === false && errMsg}>
                    <div class="text-xs text-rose-400/80 whitespace-pre-wrap break-all pl-6 pb-1">
                      {String(errMsg?.["message"] ?? "Skill failed to load.")}
                    </div>
                  </Show>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Subsequence fuzzy score for the command palette; null = no match. */
function fuzzyScore(query: string, text: string): number | null {
  const q = query.toLowerCase();
  const t = text.toLowerCase();
  if (!q) return 0;
  let qi = 0;
  let score = 0;
  let last = -2;
  for (let i = 0; i < t.length && qi < q.length; i++) {
    if (t[i] === q[qi]) {
      score += last === i - 1 ? 2 : 1;
      last = i;
      qi++;
    }
  }
  return qi === q.length ? score : null;
}

interface PaletteEntry {
  id: string;
  title: string;
  hint?: string;
  run: () => void;
}

export default function Workspace(props: {
  workspace: WorkspaceInfo;
  settings: () => SettingsView | null;
  resume: () => ResumeData | null;
  onHome: () => void;
  onSettings: () => void;
  onOpenSettingsPage?: (page: string) => void;
  onWorkspaceChanged: (info: WorkspaceInfo) => void;
  onSettingsChanged: () => void;
}) {
  const [items, setItems] = createSignal<Item[]>([]);
  const [running, setRunning] = createSignal(false);
  const [activeRunId, setActiveRunId] = createSignal<string | null>(null);
  const [plan, setPlan] = createSignal<PlanItem[]>([]);
  // Plan card collapse state (owner request): expanded by default so a
  // running plan is fully visible; the user can fold it to a one-line
  // summary. Lives as long as this session view does.
  const [planCollapsed, setPlanCollapsed] = createSignal(false);
  const [approval, setApproval] = createSignal<ApprovalRequestPush | null>(null);
  const [question, setQuestion] = createSignal<QuestionRequestPush | null>(null);
  const [questionText, setQuestionText] = createSignal("");
  const [draft, setDraft] = createSignal("");
  const [attachments, setAttachments] = createSignal<RunAttachmentInput[]>([]);
  const [mode, setMode] = createSignal<AgentMode>("build");
  const [effort, setEffort] = createSignal<EffortSetting>("auto");
  const [context, setContext] = createSignal<{ percent: number; tokens: number; window: number } | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [stopGuard, setStopGuard] = createSignal(false);
  const [stick, setStick] = createSignal(true);

  const [tabs, setTabs] = createSignal<IpcSessionInfo[]>([]);
  const [sessionId, setSessionId] = createSignal<string | null>(props.workspace.sessionId ?? null);
  const [liveStatus, setLiveStatus] = createSignal<Map<string, SessionLiveStatus>>(new Map());

  // ---- open-tab strip state (v1.3.2) --------------------------------
  // The strip shows the workspace's sessions, but a tab can be CLOSED
  // (× on the tab): closing only hides it here — the session record,
  // its history and any run in it are server-owned and untouched; the
  // session reopens from Home/Recent (or the palette) and un-hides.
  // Closed ids persist per workspace in localStorage (pure-UI state).
  const closedTabsKey = `fa.closedTabs.${props.workspace.root}`;
  const readClosedTabs = (): string[] => {
    try {
      const v = JSON.parse(localStorage.getItem(closedTabsKey) ?? "[]") as unknown;
      return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
    } catch {
      return [];
    }
  };
  const [closedTabs, setClosedTabs] = createSignal<string[]>(readClosedTabs());
  const writeClosedTabs = (ids: string[]) => {
    setClosedTabs(ids);
    try {
      localStorage.setItem(closedTabsKey, JSON.stringify(ids));
    } catch {
      // UI state only; losing it just re-shows closed tabs.
    }
  };
  const hideTab = (id: string) => {
    if (!closedTabs().includes(id)) writeClosedTabs([...closedTabs(), id]);
  };
  const unhideTab = (id: string) => {
    if (closedTabs().includes(id)) writeClosedTabs(closedTabs().filter((x) => x !== id));
  };
  /** Tabs actually shown: every workspace session except closed ones
   * — the ACTIVE session is always shown (it un-hides on switch). */
  const visibleTabs = () =>
    tabs().filter((t) => t.id === sessionId() || !closedTabs().includes(t.id));
  const [deleteArmed, setDeleteArmed] = createSignal(false);

  const [panelOpen, setPanelOpen] = createSignal(true);
  const [panelTab, setPanelTab] = createSignal<"review" | "files" | "activity">("review");
  const [gitStatus, setGitStatus] = createSignal<IpcGitStatus | null>(null);
  const [gitDiff, setGitDiff] = createSignal<IpcGitDiff | null>(null);
  const [undo, setUndo] = createSignal<UndoState | null>(null);
  const [allFiles, setAllFiles] = createSignal<string[]>([]);
  const [fileFilter, setFileFilter] = createSignal("");
  const [filePreview, setFilePreview] = createSignal<FileReadData | null>(null);
  const [audit, setAudit] = createSignal<IpcAuditEvent[]>([]);

  const [commands, setCommands] = createSignal<IpcSlashCommand[]>([]);
  const [menu, setMenu] = createSignal<"slash" | "mention" | null>(null);

  const [paletteOpen, setPaletteOpen] = createSignal(false);
  const [paletteQuery, setPaletteQuery] = createSignal("");
  const [paletteIndex, setPaletteIndex] = createSignal(0);
  const [skillGroupsOpen, setSkillGroupsOpen] = createSignal<Record<number, boolean>>({});
  const [modelQuery, setModelQuery] = createSignal("");

  let transcriptRef: HTMLDivElement | undefined;
  let textareaRef: HTMLTextAreaElement | undefined;
  let imageInputRef: HTMLInputElement | undefined;
  let approveBtnRef: HTMLButtonElement | undefined;
  let questionInputRef: HTMLInputElement | undefined;
  let paletteInputRef: HTMLInputElement | undefined;

  const pushNote = (text: string, tone: "info" | "error" = "info") =>
    setItems((prev) => [...prev, { id: nid(), kind: "note", text, tone }]);

  // ---- scrolling: sticky-bottom that releases on scroll-up (v1.1) ----
  const scrollDown = () => {
    if (!stick()) return;
    requestAnimationFrame(() => {
      if (transcriptRef) transcriptRef.scrollTop = transcriptRef.scrollHeight;
    });
  };
  const onTranscriptScroll = () => {
    const el = transcriptRef;
    if (!el) return;
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
  };
  const jumpToLatest = () => {
    setStick(true);
    if (transcriptRef) transcriptRef.scrollTop = transcriptRef.scrollHeight;
  };

  const refreshTabs = async () => {
    try {
      const all = await rpc<IpcSessionInfo[]>("sessions:list");
      setTabs(all.filter((s) => s.workspaceRoot === props.workspace.root));
    } catch {
      // Tabs are decorative; ignore.
    }
    void refreshSessionStatus();
  };

  const refreshSessionStatus = async () => {
    try {
      const d = await rpc<SessionsStatusData>("sessions:status");
      setLiveStatus(new Map(d.sessions.map((s) => [s.sessionId, s])));
    } catch {
      // Status dots are decorative; the workspace itself is the truth.
    }
  };

  const refreshReview = async () => {
    try {
      setGitStatus(await rpc<IpcGitStatus>("git:status"));
      setGitDiff(await rpc<IpcGitDiff>("git:diff", {}));
    } catch {
      setGitStatus(null);
      setGitDiff(null);
    }
    try {
      setUndo(await rpc<UndoState>("checkpoint:undoState"));
    } catch {
      setUndo(null);
    }
  };

  const refreshFiles = async () => {
    try {
      const data = await rpc<{ files: string[] }>("files:listAll");
      setAllFiles(data.files);
    } catch {
      setAllFiles([]);
    }
  };

  const refreshAudit = async () => {
    try {
      setAudit(await rpc<IpcAuditEvent[]>("audit:list", { limit: 60 }));
    } catch {
      setAudit([]);
    }
  };

  const loadStoredMessages = (msgs: IpcStoredMessage[]) => {
    const mapped: Item[] = msgs.map((m) => {
      if (m.role === "user") return { id: nid(), kind: "user", text: m.content };
      if (m.role === "tool") {
        const parsed = parseJson(m.content);
        return {
          id: nid(),
          kind: "tool",
          name: m.name ?? "tool",
          result: m.content,
          resultOk: parsed ? parsed["ok"] !== false : true,
        };
      }
      return { id: nid(), kind: "assistant", text: m.content, streaming: false };
    });
    setItems(mapped);
    setStick(true);
    scrollDown();
  };

  // ---- streaming: deltas are batched per animation frame (v1.1) ------
  let deltaText = "";
  let rafHandle = 0;
  const flushDeltas = () => {
    rafHandle = 0;
    const text = deltaText;
    deltaText = "";
    if (!text) return;
    setItems((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.kind === "assistant" && last.streaming) {
        return [...prev.slice(0, -1), { ...last, text: last.text + text }];
      }
      return [...prev, { id: nid(), kind: "assistant", text, streaming: true }];
    });
    scrollDown();
  };
  const queueDelta = (delta: string) => {
    if (!delta) return;
    deltaText += delta;
    if (!rafHandle) rafHandle = requestAnimationFrame(flushDeltas);
  };
  onCleanup(() => {
    if (rafHandle) cancelAnimationFrame(rafHandle);
  });

  // ---- push application (live, replayed, and re-delivered alike) -----
  const handleAgentEvent = (push: { runId: string; event: IpcAgentEvent }) => {
    const ev = push.event;
    if (ev.type === "text_delta") {
      queueDelta(ev.message ?? "");
    } else if (ev.type === "tool_call") {
      flushDeltas();
      if (ev.name === "auto_checkpoint" || ev.name === "auto_format") return;
      setItems((prev) => [
        ...prev,
        { id: nid(), kind: "tool", name: ev.name ?? "tool", detail: ev.detail, startedAt: Date.now() },
      ]);
    } else if (ev.type === "tool_result") {
      if (ev.name === "update_plan") {
        try {
          const parsed = JSON.parse(ev.detail ?? "{}") as { data?: { items?: PlanItem[] } };
          if (parsed.data?.items) setPlan(parsed.data.items);
        } catch {
          // Plan card keeps its last good state.
        }
      }
      setItems((prev) => {
        for (let i = prev.length - 1; i >= 0; i--) {
          const it = prev[i] as Item;
          if (it.kind === "tool" && it.name === ev.name && it.result === undefined) {
            const copy = [...prev];
            const data = parseJson(ev.detail)?.["data"] as Record<string, unknown> | undefined;
            copy[i] = {
              ...it,
              resultOk: ev.ok,
              result: ev.detail,
              ...(typeof data?.["durationMs"] === "number"
                ? { durationMs: data["durationMs"] as number }
                : it.startedAt
                  ? { durationMs: Date.now() - it.startedAt }
                  : {}),
            };
            return copy;
          }
        }
        return prev;
      });
    } else if (ev.type === "steering") {
      setItems((prev) => [...prev, { id: nid(), kind: "steering", text: ev.message ?? "" }]);
    } else if (ev.type === "step_retry") {
      // A stream dropped mid-response and the step is being re-issued.
      // The partial text was never persisted, so drop the in-progress
      // bubble it streamed into (the retry streams into a fresh one)
      // and leave a small system line explaining what happened. Replay
      // takes the same path, so a re-attached view matches the live one.
      flushDeltas();
      setItems((prev) => {
        const last = prev[prev.length - 1];
        const base =
          last && last.kind === "assistant" && last.streaming ? prev.slice(0, -1) : prev;
        return [
          ...base,
          {
            id: nid(),
            kind: "note" as const,
            text: ev.message ?? "Stream dropped mid-response — retrying this step.",
            tone: "info" as const,
          },
        ];
      });
    } else if (ev.type === "final") {
      flushDeltas();
      const finalText = ev.message ?? "";
      setItems((prev) => {
        const last = prev[prev.length - 1];
        if (last && last.kind === "assistant" && last.streaming) {
          return [...prev.slice(0, -1), { ...last, text: finalText || last.text, streaming: false }];
        }
        if (finalText) return [...prev, { id: nid(), kind: "assistant", text: finalText, streaming: false }];
        return prev;
      });
    } else if (ev.type === "provider_error") {
      pushNote(ev.message ?? "Provider error.", "error");
    }
    scrollDown();
  };

  const handleDone = (push: AgentDonePush) => {
    if (activeRunId() && push.runId !== activeRunId()) return;
    stateEpoch++;
    flushDeltas();
    // The composer switcher follows the mode the run actually executed
    // in — after a Plan→Build handover the service flips the session
    // server-side, and this is where the switcher catches up live.
    if (push.result.mode) setMode(push.result.mode);
    setRunning(false);
    setActiveRunId(null);
    setApproval(null);
    setQuestion(null);
    setItems((prev) =>
      prev.map((it) => (it.kind === "assistant" && it.streaming ? { ...it, streaming: false } : it)),
    );
    const r = push.result;
    if (r.context) {
      setContext({
        percent: r.context.percent,
        tokens: r.context.estimatedTokens,
        window: r.context.contextWindow,
      });
      if (r.context.compacted) {
        pushNote("Context was compacted at the start of this run to stay inside the model's window.");
      }
    }
    if (r.stopReason !== "final") {
      pushNote(`Run ended: ${r.stopReason}.`, "error");
    }
    if (r.diagnostics && r.diagnostics.status === "errors") {
      pushNote(
        `Diagnostics (${r.diagnostics.label ?? "project check"}): ${r.diagnostics.errorCount} error(s) found.`,
        "error",
      );
    }
    void refreshReview();
    void refreshTabs();
    void refreshAudit();
    scrollDown();
  };

  const applyPush = (channel: string, payload: unknown) => {
    switch (channel) {
      case "agent:event":
        handleAgentEvent(payload as { runId: string; event: IpcAgentEvent });
        break;
      case "agent:done":
        handleDone(payload as AgentDonePush);
        break;
      case "approval:request":
        setApproval(payload as ApprovalRequestPush);
        void refreshSessionStatus();
        break;
      case "approval:resolved": {
        const p = payload as ApprovalResolvedPush;
        if (approval()?.approvalId === p.approvalId) setApproval(null);
        break;
      }
      case "question:request":
        setQuestion(payload as QuestionRequestPush);
        setQuestionText("");
        void refreshSessionStatus();
        break;
      case "question:resolved": {
        const p = payload as QuestionResolvedPush;
        if (question()?.questionId === p.questionId) setQuestion(null);
        break;
      }
    }
  };

  // Live pushes pass a sequence gate: anything already covered by a
  // replay (seq <= lastSeq) is dropped, so live and replay can overlap
  // without ever double-applying.
  let lastSeq = 0;
  let attaching = false;
  // Bumped by send() and handleDone(); attach() snapshots it to tell
  // whether its fetched state is still current when it lands.
  let stateEpoch = 0;
  const bufferedPushes: Array<{ channel: string; payload: unknown }> = [];
  const onLivePush =
    (channel: string) =>
    (payload: unknown): void => {
      if (attaching) {
        bufferedPushes.push({ channel, payload });
        return;
      }
      const seq = (payload as { seq?: unknown })?.seq;
      if (typeof seq === "number") {
        if (seq <= lastSeq) return;
        lastSeq = seq;
      }
      // Adopt a run this view did not start — the Plan→Build handover
      // executing an approved plan server-side, or a queued follow-up:
      // its events stream in live, so show it as the active run (with a
      // working Stop) instead of only catching up on the next attach.
      // Replay never passes through here, so stale runs cannot adopt.
      if (channel === "agent:event" && !activeRunId()) {
        const rid = (payload as { runId?: unknown })?.runId;
        if (typeof rid === "string" && rid) {
          setActiveRunId(rid);
          setRunning(true);
        }
      }
      applyPush(channel, payload);
    };

  /**
   * The re-attach protocol (v1.1) — runs on EVERY mount, including
   * returning from Settings and after a full webview reload:
   *   1. load the stored transcript (tool rows included),
   *   2. read the run-state snapshot (agent:status),
   *   3. restore running/plan/context and any pending approval/question,
   *   4. replay logged events after the transcript's watermark,
   *   5. drain live pushes buffered meanwhile, then go live.
   * The run lives on the server; navigation costs nothing.
   */
  const attach = async () => {
    const sid = sessionId();
    if (!sid || attaching) return;
    attaching = true;
    // Epoch guard: a send or a done landing WHILE attach is in flight
    // makes the fetched snapshot stale — it must never clobber the
    // live state the pushes already produced (a fast send right after
    // mount raced exactly this way: attach's "no active run" snapshot
    // landed after send() and hid the running composer).
    const epochAtStart = stateEpoch;
    try {
      let msgs: SessionMessagesData;
      try {
        msgs = await rpc<SessionMessagesData>("sessions:messages", { sessionId: sid });
      } catch {
        // Older server without the RPC: fall back to the resume prop.
        const resume = props.resume();
        if (resume && resume.session.id === sid) {
          loadStoredMessages(resume.messages);
          if (!resume.hasMessages) {
            pushNote("This session predates stored conversations — only its audit trail exists.");
          }
        }
        return;
      }
      if (sessionId() !== sid) return;
      if (stateEpoch === epochAtStart) {
        loadStoredMessages(msgs.messages);
        if (!msgs.hasMessages && props.resume() && !props.resume()?.hasMessages) {
          pushNote("This session predates stored conversations — only its audit trail exists.");
        }
      }
      lastSeq = Math.max(lastSeq, msgs.lastEventSeq);
      const st = await rpc<AgentStatusData>("agent:status");
      if (sessionId() !== sid) return;
      if (st.sessionId === sid) {
        setPlan(st.plan);
        setMode(st.mode);
        if (st.context) {
          setContext({
            percent: st.context.percent,
            tokens: st.context.estimatedTokens,
            window: st.context.contextWindow,
          });
        }
        if (st.pendingApproval) setApproval(st.pendingApproval);
        if (st.pendingQuestion) {
          setQuestion(st.pendingQuestion);
          setQuestionText("");
        }
        if (stateEpoch === epochAtStart) {
          if (st.activeRun) {
            setRunning(true);
            setActiveRunId(st.activeRun.runId);
          } else {
            setRunning(false);
            setActiveRunId(null);
          }
        } else if (st.activeRun && !activeRunId()) {
          // A run started elsewhere while attaching: adopt it.
          setRunning(true);
          setActiveRunId(st.activeRun.runId);
        }
        const ev = await rpc<SessionEventsData>("sessions:events", {
          sessionId: sid,
          sinceSeq: lastSeq,
        });
        if (sessionId() !== sid) return;
        for (const e of ev.events) {
          if (e.seq <= lastSeq) continue;
          lastSeq = e.seq;
          applyPush(e.channel, e.payload);
        }
        lastSeq = Math.max(lastSeq, ev.latestSeq);
      }
    } catch {
      // Keep whatever the view already shows; a later reconnect retries.
    } finally {
      attaching = false;
      const pending = bufferedPushes.splice(0);
      for (const b of pending) onLivePush(b.channel)(b.payload);
      setStick(true);
      scrollDown();
    }
  };

  onMount(async () => {
    const s = props.settings();
    if (s) setEffort(s.effort);
    const resume = props.resume();
    if (resume) {
      setSessionId(resume.session.id);
      setMode(resume.mode);
    }
    try {
      setCommands(await rpc<IpcSlashCommand[]>("commands:list"));
    } catch {
      setCommands([]);
    }
    void refreshTabs();
    void refreshReview();
    void refreshFiles();
    void refreshAudit();
    if (props.settings()?.notificationsEnabled && "Notification" in window) {
      if (Notification.permission === "default") void Notification.requestPermission();
    }
    await attach();
  });

  onMount(() => {
    const offs = [
      onPush<{ runId: string; event: IpcAgentEvent }>("agent:event", onLivePush("agent:event")),
      onPush<AgentDonePush>("agent:done", onLivePush("agent:done")),
      onPush<ApprovalRequestPush>("approval:request", onLivePush("approval:request")),
      onPush<ApprovalResolvedPush>("approval:resolved", onLivePush("approval:resolved")),
      onPush<QuestionRequestPush>("question:request", onLivePush("question:request")),
      onPush<QuestionResolvedPush>("question:resolved", onLivePush("question:resolved")),
      onPush<{ title: string; body: string }>("notification", (n) => {
        if (props.settings()?.notificationsEnabled && "Notification" in window && Notification.permission === "granted") {
          new Notification(n.title, { body: n.body });
        }
      }),
      onReconnect(() => {
        void attach();
      }),
    ];
    onCleanup(() => offs.forEach((off) => off()));
  });

  // Approval/question cards take keyboard focus when they appear:
  // Enter approves from the focused button, Esc denies (v1.1).
  createEffect(() => {
    if (approval()) requestAnimationFrame(() => approveBtnRef?.focus());
  });
  // The session this view opened with is by definition an open tab.
  createEffect(() => {
    const sid = sessionId();
    if (sid) unhideTab(sid);
  });
  createEffect(() => {
    if (question()) requestAnimationFrame(() => questionInputRef?.focus());
  });

  // ---- composer ------------------------------------------------------------
  const modelOptions = createMemo(() => {
    const s = props.settings();
    const out: { value: string; label: string }[] = [];
    if (s) {
      for (const p of s.profiles) {
        for (const m of p.models) {
          if (m.enabled) out.push({ value: `${p.id}::${m.id}`, label: `${m.id} · ${p.name}` });
        }
      }
    }
    return out;
  });

  const currentModelValue = createMemo(() => {
    const s = props.settings();
    if (!s) return "";
    if (s.activeProfileId) return `${s.activeProfileId}::${s.model}`;
    return `direct::${s.model}`;
  });

  const pickModel = async (value: string) => {
    const [head, model] = value.split("::");
    const patch: Record<string, string> = { "provider.model": model ?? "" };
    if (head !== "direct") patch["provider.activeProfileId"] = head ?? "";
    try {
      await rpc("settings:set", patch);
      props.onSettingsChanged();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const send = async (disposition?: "steer" | "queue") => {
    let text = draft().trim();
    if (!text && attachments().length === 0) return;
    setError(null);

    // Slash commands (only for a fresh send).
    if (!disposition && text.startsWith("/")) {
      const sp = text.indexOf(" ");
      const name = sp === -1 ? text.slice(1) : text.slice(1, sp);
      const rest = sp === -1 ? "" : text.slice(sp + 1).trim();
      const cmd = commands().find((c) => c.name === name);
      if (cmd) {
        setDraft("");
        setMenu(null);
        if (cmd.action === "compact") {
          try {
            const r = await rpc<{ compacted: boolean; summary?: string }>("agent:compact");
            pushNote(r.compacted ? "Conversation compacted." : "Nothing to compact yet.");
          } catch (err) {
            pushNote(err instanceof Error ? err.message : String(err), "error");
          }
          return;
        }
        if (cmd.action === "checkpoint") {
          try {
            const cp = await rpc<{ id: string; kind: string }>("checkpoint:create");
            pushNote(`Checkpoint created (${cp.kind}).`);
          } catch (err) {
            pushNote(err instanceof Error ? err.message : String(err), "error");
          }
          return;
        }
        if (cmd.action === "plan" || cmd.action === "build") {
          setMode(cmd.action);
          void rpc("agent:setMode", { mode: cmd.action }).catch(() => undefined);
          if (!rest) return;
          text = rest;
        } else if (cmd.body !== undefined) {
          text = cmd.body.replace("$ARGUMENTS", rest);
        }
      }
    }

    const payload: Record<string, unknown> = {
      task: text,
      effort: effort(),
      mode: mode(),
    };
    if (attachments().length > 0) payload.attachments = attachments();
    if (disposition) payload.disposition = disposition;

    if (!disposition) {
      stateEpoch++;
      setItems((prev) => [...prev, { id: nid(), kind: "user", text }]);
      setRunning(true);
      setStick(true);
      // Accidental-stop guard (v1.1, the OpenCode 400ms rule): a Stop
      // click in the first moments after Send is almost always a
      // mis-aimed Send — ignore it briefly.
      setStopGuard(true);
      setTimeout(() => setStopGuard(false), 400);
    } else if (disposition === "queue") {
      pushNote(`Queued: ${text}`);
    }
    setDraft("");
    setAttachments([]);
    setMenu(null);
    scrollDown();
    try {
      const res = await rpc<{ runId: string; steered?: boolean; queued?: boolean }>("agent:run", payload);
      if (!disposition) setActiveRunId(res.runId);
    } catch (err) {
      if (!disposition) setRunning(false);
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const stop = async () => {
    if (stopGuard()) return;
    const runId = activeRunId();
    // v1.1: with no known run id (e.g. right after a re-attach race),
    // ask the server for the authoritative one instead of sending an
    // undefined id into the void — the old wedged-Stop bug.
    let target = runId;
    if (!target) {
      try {
        const st = await rpc<AgentStatusData>("agent:status");
        target = st.activeRun?.runId ?? null;
      } catch {
        target = null;
      }
    }
    if (!target) {
      setRunning(false);
      return;
    }
    try {
      await rpc("agent:cancel", { runId: target });
    } catch {
      // The done push will settle the UI.
    }
  };

  const switchMode = (m: AgentMode) => {
    setMode(m);
    void rpc("agent:setMode", { mode: m }).catch(() => undefined);
  };

  const onDraftInput = (value: string) => {
    setDraft(value);
    const upto = value.slice(0, textareaRef?.selectionStart ?? value.length);
    const token = upto.split(/\s/).pop() ?? "";
    if (token.startsWith("/") && upto.trimStart() === token) setMenu("slash");
    else if (token.startsWith("@") && token.length > 1) setMenu("mention");
    else setMenu(null);
  };

  const mentionMatches = createMemo(() => {
    const token = (draft().split(/\s/).pop() ?? "").slice(1).toLowerCase();
    return allFiles().filter((f) => f.toLowerCase().includes(token)).slice(0, 8);
  });

  const slashMatches = createMemo(() => {
    const token = draft().trimStart().slice(1).split(/\s/)[0]?.toLowerCase() ?? "";
    return commands().filter((c) => c.name.toLowerCase().startsWith(token)).slice(0, 8);
  });

  const pickMention = (file: string) => {
    const parts = draft().split(/\s/);
    parts[parts.length - 1] = `@${file} `;
    setDraft(parts.join(" "));
    setAttachments((prev) => [...prev, { kind: "file", path: file }]);
    setMenu(null);
    textareaRef?.focus();
  };

  const pickCommand = (name: string) => {
    setDraft(`/${name} `);
    setMenu(null);
    textareaRef?.focus();
  };

  const onImagePicked = (files: FileList | null) => {
    if (!files) return;
    for (const file of Array.from(files)) {
      const reader = new FileReader();
      reader.onload = () => {
        setAttachments((prev) => [
          ...prev,
          { kind: "image", name: file.name, dataUrl: String(reader.result) },
        ]);
      };
      reader.readAsDataURL(file);
    }
  };

  // ---- header actions -------------------------------------------------------
  const newSession = async () => {
    try {
      const r = await rpc<{ sessionId: string }>("sessions:new");
      setSessionId(r.sessionId);
      lastSeq = 0;
      setItems([]);
      setPlan([]);
      setContext(null);
      void refreshTabs();
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const switchTab = async (id: string) => {
    if (id === sessionId() || running()) return;
    unhideTab(id);
    try {
      const data = await rpc<ResumeData>("sessions:resume", { id });
      setSessionId(data.session.id);
      setMode(data.mode);
      setPlan([]);
      lastSeq = 0;
      // Re-attach (not just the resume payload): restores the plan,
      // context meter, and — for the live session — any active run.
      await attach();
      void refreshReview();
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  /**
   * Close a tab (×): hide it from the strip ONLY. The session and any
   * run in it are server-owned and keep going; the session reopens
   * from Home/Recent with its state intact (re-attach). Closing the
   * active tab activates a neighbour; closing the last visible tab —
   * or the active tab mid-run (tab switching is paused during a run)
   * — goes Home instead.
   */
  const closeTab = (id: string) => {
    const vis = visibleTabs();
    if (id !== sessionId()) {
      hideTab(id);
      return;
    }
    const idx = vis.findIndex((t) => t.id === id);
    const neighbour = vis[idx + 1] ?? vis[idx - 1];
    hideTab(id);
    if (neighbour && !running()) void switchTab(neighbour.id);
    else props.onHome();
  };

  /**
   * Permanently delete the CURRENT session (the "…" menu's Delete
   * action, two-step confirmed in the menu). The server stops an
   * active run in it first, deletes the record, and opens a fresh
   * session in its place; here we navigate to a neighbour tab when
   * one is open, else Home.
   */
  const doDeleteSession = async () => {
    const id = sessionId();
    setDeleteArmed(false);
    if (!id) return;
    try {
      const vis = visibleTabs();
      const idx = vis.findIndex((t) => t.id === id);
      const neighbour = vis[idx + 1] ?? vis[idx - 1];
      await rpc<DeleteSessionData>("sessions:delete", { id });
      hideTab(id);
      // The run (if any) is stopped server-side; settle local state
      // so the neighbour switch isn't blocked by the stale flag.
      setRunning(false);
      setActiveRunId(null);
      await refreshTabs();
      if (neighbour) await switchTab(neighbour.id);
      else props.onHome();
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const doExport = async (format: "markdown" | "json") => {
    try {
      const data = await rpc<ExportData>("sessions:export", { format });
      const blob = new Blob([data.content], {
        type: format === "json" ? "application/json" : "text/markdown",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = data.filename;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const doUndo = async () => {
    try {
      const r = await rpc<{ note: string }>("checkpoint:undo");
      pushNote(r.note);
      void refreshReview();
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const doWorktree = async () => {
    try {
      const wt = await rpc<WorktreeData>("workspace:worktree", {});
      const info = await rpc<WorkspaceInfo>("workspace:openPath", { path: wt.root });
      props.onWorkspaceChanged(info);
      setItems([]);
      setPlan([]);
      setSessionId(info.sessionId ?? null);
      pushNote(`Worktree opened on branch ${wt.branch}.`);
      void refreshTabs();
      void refreshReview();
      void refreshFiles();
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const openVsCode = async () => {
    try {
      await rpc("workspace:openInVsCode");
      pushNote("Opened in VS Code.");
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const openFile = async (relPath: string) => {
    try {
      setFilePreview(await rpc<FileReadData>("files:read", { relPath }));
      setPanelTab("files");
      setPanelOpen(true);
    } catch (err) {
      pushNote(err instanceof Error ? err.message : String(err), "error");
    }
  };

  const diffSections = createMemo(() => {
    const diff = gitDiff()?.diff ?? "";
    if (!diff.trim()) return [] as { file: string; lines: string[] }[];
    const parts = diff.split(/(?=^diff --git )/m).filter((p) => p.trim());
    return parts.map((p) => {
      const first = p.split("\n")[0] ?? "";
      const m = / b\/(.+)$/.exec(first);
      return { file: m?.[1] ?? first, lines: p.split("\n") };
    });
  });

  createEffect(() => {
    if (panelTab() === "activity" && panelOpen()) void refreshAudit();
  });

  // ---- command palette (v1.1) ----------------------------------------------
  const paletteEntries = createMemo<PaletteEntry[]>(() => {
    const out: PaletteEntry[] = [];
    for (const t of tabs()) {
      out.push({
        id: `session:${t.id}`,
        title: `Switch to session: ${t.title ?? "Untitled"}`,
        hint: "session",
        run: () => void switchTab(t.id),
      });
    }
    for (const c of commands()) {
      out.push({
        id: `cmd:${c.name}`,
        title: `/${c.name}`,
        hint: c.description,
        run: () => {
          setDraft(`/${c.name} `);
          textareaRef?.focus();
        },
      });
    }
    out.push(
      { id: "act:new", title: "New session", hint: "action", run: () => void newSession() },
      {
        id: "act:mode",
        title: mode() === "plan" ? "Switch to Build mode" : "Switch to Plan mode",
        hint: "action",
        run: () => switchMode(mode() === "plan" ? "build" : "plan"),
      },
      { id: "act:settings", title: "Open settings", hint: "action", run: () => props.onSettings() },
      { id: "act:home", title: "Go home (projects)", hint: "action", run: () => props.onHome() },
      {
        id: "act:review",
        title: panelOpen() ? "Hide review panel" : "Show review panel",
        hint: "action",
        run: () => setPanelOpen(!panelOpen()),
      },
      { id: "act:exportmd", title: "Export session as Markdown", hint: "action", run: () => void doExport("markdown") },
      { id: "act:exportjson", title: "Export session as JSON", hint: "action", run: () => void doExport("json") },
      { id: "act:undo", title: "Undo last turn", hint: "action", run: () => void doUndo() },
      { id: "act:vscode", title: "Open workspace in VS Code", hint: "action", run: () => void openVsCode() },
      { id: "act:worktree", title: "Create worktree copy", hint: "action", run: () => void doWorktree() },
    );
    return out;
  });

  const paletteMatches = createMemo(() => {
    const q = paletteQuery();
    const scored: Array<{ e: PaletteEntry; s: number }> = [];
    for (const e of paletteEntries()) {
      const s = fuzzyScore(q, `${e.title} ${e.hint ?? ""}`);
      if (s !== null) scored.push({ e, s });
    }
    scored.sort((a, b) => b.s - a.s);
    return scored.slice(0, 12).map((x) => x.e);
  });

  createEffect(() => {
    paletteQuery();
    setPaletteIndex(0);
  });
  createEffect(() => {
    if (paletteOpen()) requestAnimationFrame(() => paletteInputRef?.focus());
  });

  const runPaletteEntry = (e: PaletteEntry | undefined) => {
    if (!e) return;
    setPaletteOpen(false);
    setPaletteQuery("");
    e.run();
  };

  onMount(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === "k" || e.key.toLowerCase() === "p")) {
        e.preventDefault();
        setPaletteOpen(!paletteOpen());
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  /** Live supervision status for a tab: the open session's own signals
   * are freshest; other tabs read the server snapshot. */
  const tabStatus = (t: IpcSessionInfo): "running" | "needs_input" | "idle" => {
    if (t.id === sessionId()) {
      if (approval() || question()) return "needs_input";
      if (running()) return "running";
    }
    return liveStatus().get(t.id)?.status ?? "idle";
  };

  // ---- v1.2 rendering: skill grouping + composer -------------------------
  type RenderRow =
    | { type: "item"; item: Item }
    | { type: "skills"; key: number; items: ToolItem[] };

  /** Consecutive load_skill tool items collapse into one activity group. */
  const renderRows = createMemo<RenderRow[]>(() => {
    const rows: RenderRow[] = [];
    let group: ToolItem[] = [];
    const flush = () => {
      if (group.length > 0) {
        rows.push({ type: "skills", key: group[0]!.id, items: group });
        group = [];
      }
    };
    for (const item of items()) {
      if (item.kind === "tool" && item.name === "load_skill") {
        group.push(item);
      } else {
        flush();
        rows.push({ type: "item", item });
      }
    }
    flush();
    return rows;
  });

  const currentTitle = createMemo(
    () => tabs().find((t) => t.id === sessionId())?.title ?? "Session",
  );

  const modelMenuOptions = createMemo(() => {
    const q = modelQuery().trim().toLowerCase();
    return modelOptions().filter((o) => !q || o.label.toLowerCase().includes(q));
  });

  const currentModelLabel = createMemo(() => {
    const s = props.settings();
    if (!s) return { provider: "", model: "Select model" };
    const opt = modelOptions().find((o) => o.value === currentModelValue());
    if (opt) {
      const parts = opt.label.split(" · ");
      return { provider: parts.slice(1).join(" · "), model: parts[0] ?? opt.label };
    }
    return { provider: s.activeProfileId ? "" : "Direct", model: s.model || "Select model" };
  });

  const toggleSkillGroup = (key: number) =>
    setSkillGroupsOpen((prev) => ({ ...prev, [key]: !prev[key] }));

  /**
   * The composer card (v1.2 anatomy): textarea, then a bottom row with
   * attach +, the Build/Plan menu, the searchable model picker, effort,
   * and the send (↑) / stop (■) square at the bottom-right. Rendered
   * centred in the empty state and docked once the session has content.
   */
  const composerCard = (placement: "hero" | "dock") => (
    <div class="relative">
      <Show when={menu() === "slash" && slashMatches().length > 0}>
        <div class="fa-menu absolute bottom-full mb-2 left-0 w-72 z-10">
          <For each={slashMatches()}>
            {(c) => (
              <button class="fa-menu-item flex-col !items-start !gap-0.5 py-1.5" onClick={() => pickCommand(c.name)}>
                <span class="font-mono text-[13px]">/{c.name}</span>
                <span class="text-xs text-ink-400 truncate max-w-full">{c.description}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={menu() === "mention" && mentionMatches().length > 0}>
        <div class="fa-menu absolute bottom-full mb-2 left-0 w-96 max-w-full z-10">
          <For each={mentionMatches()}>
            {(f) => (
              <button
                class="fa-menu-item font-mono !text-xs truncate"
                onClick={() => pickMention(f)}
              >
                {f}
              </button>
            )}
          </For>
        </div>
      </Show>

      <Show when={attachments().length > 0}>
        <div class="flex flex-wrap gap-1.5 mb-2">
          <For each={attachments()}>
            {(a, i) => (
              <span class="flex items-center gap-1.5 text-xs bg-ink-800 border border-line rounded-full pl-2.5 pr-1.5 py-1">
                {a.kind === "file" ? a.path : a.kind === "image" ? `Image · ${a.name}` : a.name}
                <button
                  class="w-4 h-4 rounded-full hover:bg-ink-600 leading-none"
                  onClick={() => setAttachments((prev) => prev.filter((_, j) => j !== i()))}
                >
                  ×
                </button>
              </span>
            )}
          </For>
        </div>
      </Show>

      <div class="rounded-xl bg-ink-850 border border-line shadow-raised focus-within:border-line-strong transition-colors">
        <textarea
          ref={textareaRef}
          class="w-full bg-transparent resize-none outline-none px-4 pt-3 pb-1 text-sm max-h-44 placeholder:text-ink-600"
          rows={3}
          placeholder={
            running()
              ? "Add follow-up, / for commands, @ for context..."
              : "Ask anything, / for commands, @ for context…"
          }
          value={draft()}
          onInput={(e) => onDraftInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              if (running()) {
                const pref = followUpDefault();
                void send(e.ctrlKey ? (pref === "steer" ? "queue" : "steer") : pref);
              } else {
                void send();
              }
            }
            if (e.key === "Escape") setMenu(null);
          }}
        />
        <div class="flex items-center gap-1 px-2 pb-2">
          <button
            class="w-8 h-8 flex items-center justify-center rounded-lg text-ink-300 hover:bg-ink-800 transition-colors shrink-0"
            title="Attach an image"
            onClick={() => imageInputRef?.click()}
          >
            <Icon name="plus" size={17} />
          </button>
          <input
            ref={imageInputRef}
            type="file"
            accept="image/*"
            multiple
            class="hidden"
            onChange={(e) => onImagePicked(e.currentTarget.files)}
          />

          {/* Build / Plan menu */}
          <MenuButton
            dropUp={placement === "dock"}
            menuClass="min-w-[160px]"
            trigger={() => (
              <span
                class={`flex items-center gap-1.5 h-8 px-2 rounded-lg hover:bg-ink-800 text-[13px] font-medium transition-colors ${
                  mode() === "build" ? "text-ember-300" : "text-plan-400"
                }`}
              >
                {mode() === "build" ? "Build" : "Plan"}
                <span class="text-ink-600">
                  <Icon name="chevronDown" size={13} />
                </span>
              </span>
            )}
          >
            {(close) => (
              <div class="flex flex-col">
                {(["build", "plan"] as const).map((m) => (
                  <button
                    class="fa-menu-item capitalize"
                    onClick={() => {
                      switchMode(m);
                      close();
                    }}
                  >
                    <span class="w-4 shrink-0 text-ink-300">
                      <Show when={mode() === m}>
                        <Icon name="check" size={13} />
                      </Show>
                    </span>
                    {m}
                  </button>
                ))}
              </div>
            )}
          </MenuButton>

          {/* Model picker */}
          <MenuButton
            dropUp={placement === "dock"}
            menuClass="w-[340px] max-w-[86vw]"
            trigger={() => (
              <span class="flex items-center gap-1.5 h-8 px-2 rounded-lg hover:bg-ink-800 text-[13px] transition-colors max-w-[280px]">
                <Show when={currentModelLabel().provider}>
                  <span class="text-ink-600 truncate shrink-[2]">{currentModelLabel().provider}</span>
                  <span class="text-ink-600 shrink-0">/</span>
                </Show>
                <span class="truncate">{currentModelLabel().model}</span>
                <span class="text-ink-600 shrink-0">
                  <Icon name="chevronDown" size={13} />
                </span>
              </span>
            )}
          >
            {(close) => (
              <div>
                <input
                  class="w-full bg-ink-950/60 border border-line rounded-md h-8 px-2.5 text-[13px] outline-none focus:border-line-strong placeholder:text-ink-600 mb-1.5"
                  placeholder="Search models"
                  value={modelQuery()}
                  onInput={(e) => setModelQuery(e.currentTarget.value)}
                  onClick={(e) => e.stopPropagation()}
                />
                <div class="max-h-56 overflow-y-auto flex flex-col">
                  <For each={modelMenuOptions()}>
                    {(o) => {
                      const parts = o.label.split(" · ");
                      return (
                        <button
                          class="fa-menu-item"
                          data-active={o.value === currentModelValue() ? "true" : undefined}
                          onClick={() => {
                            void pickModel(o.value);
                            setModelQuery("");
                            close();
                          }}
                        >
                          <span class="w-4 shrink-0 text-ink-300">
                            <Show when={o.value === currentModelValue()}>
                              <Icon name="check" size={13} />
                            </Show>
                          </span>
                          <span class="truncate flex-1">{parts[0]}</span>
                          <span class="text-xs text-ink-600 truncate">{parts.slice(1).join(" · ")}</span>
                        </button>
                      );
                    }}
                  </For>
                  <Show when={modelMenuOptions().length === 0}>
                    <div class="px-2 py-2 text-[13px] text-ink-400">
                      No models yet — add a provider in Settings.
                    </div>
                  </Show>
                </div>
                <div class="border-t border-line mt-1.5 pt-1.5">
                  <button
                    class="fa-menu-item text-ink-300"
                    onClick={() => {
                      close();
                      if (props.onOpenSettingsPage) props.onOpenSettingsPage("models");
                      else props.onSettings();
                    }}
                  >
                    <span class="w-4 shrink-0 flex">
                      <Icon name="gear" size={13} />
                    </span>
                    Manage models
                  </button>
                </div>
              </div>
            )}
          </MenuButton>

          <select
            class="h-8 bg-transparent hover:bg-ink-800 rounded-lg text-xs text-ink-400 px-1.5 outline-none cursor-pointer transition-colors shrink-0"
            value={effort()}
            onChange={(e) => setEffort(e.currentTarget.value as EffortSetting)}
            title="Reasoning effort"
          >
            <option value="auto">Effort · auto</option>
            <option value="low">Effort · low</option>
            <option value="medium">Effort · medium</option>
            <option value="high">Effort · high</option>
          </select>

          <div class="flex-1" />

          <Show
            when={running()}
            fallback={
              <button
                class="w-8 h-8 rounded-lg bg-ink-750 text-ink-100 flex items-center justify-center hover:bg-ink-700 disabled:opacity-40 transition-colors shrink-0"
                aria-label="Send"
                title="Send"
                disabled={!draft().trim() && attachments().length === 0}
                onClick={() => void send()}
              >
                <Icon name="arrowUp" size={16} />
              </button>
            }
          >
            <button
              class="h-8 px-2.5 rounded-lg text-[13px] text-ink-300 hover:bg-ink-800 disabled:opacity-40 transition-colors"
              disabled={!draft().trim()}
              onClick={() => void send("steer")}
            >
              Steer
            </button>
            <button
              class="h-8 px-2.5 rounded-lg text-[13px] text-ink-300 hover:bg-ink-800 disabled:opacity-40 transition-colors"
              disabled={!draft().trim()}
              onClick={() => void send("queue")}
            >
              Queue
            </button>
            <button
              class="w-8 h-8 rounded-lg bg-ink-100 text-ink-950 flex items-center justify-center hover:opacity-85 disabled:opacity-40 transition-opacity shrink-0"
              aria-label="Stop"
              disabled={stopGuard()}
              title={stopGuard() ? "Just a moment…" : "Stop"}
              onClick={() => void stop()}
            >
              <Icon name="stop" size={13} />
            </button>
          </Show>
        </div>
      </div>
      <Show when={error()}>
        <div class="mt-2 text-xs text-rose-400">{error()}</div>
      </Show>
    </div>
  );

  return (
    <div class="h-full flex flex-col">
      {/* Integrated title bar (v1.3.2): the window runs without native
          decorations, so this slim strip IS the title bar — ☰ panel
          toggle, Home grid, session tabs (each closable), a draggable
          middle (double-click toggles maximize, Tauri-native), the
          quiet ⌘K / Settings buttons, and — under Tauri only — the
          window controls at the far right. In a plain browser the
          strip renders without window controls. */}
      <div
        class="flex items-center gap-1 pl-2 h-10 border-b border-line-soft shrink-0"
        data-tauri-drag-region
      >
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors shrink-0"
          title={panelOpen() ? "Hide side panel" : "Show side panel"}
          onClick={() => setPanelOpen((v) => !v)}
        >
          <Icon name="menu" size={16} />
        </button>
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors shrink-0"
          title="Home — all projects"
          onClick={props.onHome}
        >
          <Icon name="grid" size={16} />
        </button>
        <div
          class="flex items-center gap-1 overflow-x-auto min-w-0 px-1"
          data-tauri-drag-region
        >
          <For each={visibleTabs()}>
            {(t) => (
              <div
                role="button"
                tabindex={0}
                class={`group flex items-center gap-2 h-7 pl-2.5 pr-1 rounded-lg text-[13px] whitespace-nowrap cursor-pointer transition-colors ${
                  t.id === sessionId()
                    ? "bg-ink-850 text-ink-100"
                    : "text-ink-400 hover:bg-ink-800/60 hover:text-ink-200"
                }`}
                onClick={() => void switchTab(t.id)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void switchTab(t.id);
                }}
              >
                <span class={t.id === sessionId() ? "text-ink-400" : "text-ink-600"}>
                  <Icon name="monitor" size={14} />
                </span>
                <Show when={tabStatus(t) === "running"}>
                  <span class="w-2 h-2 rounded-full bg-ember-400 pulse-dot shrink-0" title="Running" />
                </Show>
                <Show when={tabStatus(t) === "needs_input"}>
                  <span
                    class="w-4 h-4 rounded-full bg-gold-400 text-ink-950 text-[10px] font-bold flex items-center justify-center shrink-0"
                    title="Needs your input"
                  >
                    !
                  </span>
                </Show>
                <span class="max-w-[180px] truncate">{t.title ?? "Session"}</span>
                <span
                  role="button"
                  aria-label="Close tab"
                  title="Close tab — the session and any run in it keep going; reopen it from Home"
                  class={`p-0.5 rounded text-ink-500 hover:bg-ink-700 hover:text-ink-100 transition-opacity ${
                    t.id === sessionId() ? "opacity-100" : "opacity-0 group-hover:opacity-100"
                  }`}
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(t.id);
                  }}
                >
                  <Icon name="x" size={11} />
                </span>
              </div>
            )}
          </For>
          <button
            class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 shrink-0"
            title="New session"
            onClick={() => void newSession()}
          >
            <Icon name="plus" size={15} />
          </button>
        </div>
        <div class="flex-1 self-stretch min-w-2" data-tauri-drag-region />
        <button
          class="h-7 px-2 rounded-md text-[11px] text-ink-500 hover:bg-ink-800 hover:text-ink-200 transition-colors shrink-0"
          title="Command palette (Ctrl+K)"
          onClick={() => setPaletteOpen(true)}
        >
          ⌘K
        </button>
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors shrink-0"
          title="Settings"
          onClick={props.onSettings}
        >
          <Icon name="gear" size={16} />
        </button>
        <WindowControls />
      </div>

      <div class="flex-1 flex min-h-0">
        {/* Conversation column */}
        <div class="flex-1 flex flex-col min-w-0">
          {/* Session header: title + actions left, context + panel right */}
          <div class="flex items-center gap-2 px-4 h-11 shrink-0">
            <span class="text-ink-600 flex">
              <Icon name="monitor" size={15} />
            </span>
            <span class="text-[13px] font-medium truncate">{currentTitle()}</span>
            <MenuButton
              menuClass="min-w-[220px]"
              trigger={() => (
                <span class="flex p-1 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors">
                  <Icon name="dots" size={15} />
                </span>
              )}
            >
              {(close) => (
                <Show
                  when={!deleteArmed()}
                  fallback={
                    <div class="flex flex-col px-3 py-2 w-[248px]">
                      <div class="text-[13px] font-medium text-ink-100">
                        Delete this session?
                      </div>
                      <div class="text-xs text-ink-400 mt-1 leading-relaxed">
                        Its conversation and history are removed permanently — this
                        cannot be undone.
                        <Show when={running()}>
                          {" "}
                          Its active run will be stopped first.
                        </Show>
                      </div>
                      <div class="flex gap-2 mt-3">
                        <button
                          class="h-7 px-3 rounded-md bg-rose-400/15 hover:bg-rose-400/25 text-rose-400 text-xs font-medium transition-colors"
                          onClick={() => {
                            close();
                            void doDeleteSession();
                          }}
                        >
                          Delete session
                        </button>
                        <button
                          class="h-7 px-3 rounded-md bg-ink-800 text-ink-200 text-xs hover:bg-ink-700 transition-colors"
                          onClick={() => setDeleteArmed(false)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  }
                >
                <div class="flex flex-col">
                  <button
                    class="fa-menu-item"
                    onClick={() => {
                      close();
                      void newSession();
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="plus" size={13} />
                    </span>
                    New session
                  </button>
                  <button
                    class="fa-menu-item"
                    disabled={!undo()?.available}
                    title={undo()?.label ?? "No checkpoint yet"}
                    onClick={() => {
                      close();
                      void doUndo();
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="undo" size={13} />
                    </span>
                    Undo turn
                  </button>
                  <button
                    class="fa-menu-item"
                    onClick={() => {
                      close();
                      void doWorktree();
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="branch" size={13} />
                    </span>
                    Create worktree copy
                  </button>
                  <button
                    class="fa-menu-item"
                    onClick={() => {
                      close();
                      void openVsCode();
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="external" size={13} />
                    </span>
                    Open in VS Code
                  </button>
                  <div class="border-t border-line my-1.5" />
                  <button
                    class="fa-menu-item"
                    onClick={() => {
                      close();
                      void doExport("markdown");
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="export_" size={13} />
                    </span>
                    Export as Markdown
                  </button>
                  <button
                    class="fa-menu-item"
                    onClick={() => {
                      close();
                      void doExport("json");
                    }}
                  >
                    <span class="w-4 shrink-0 flex text-ink-400">
                      <Icon name="export_" size={13} />
                    </span>
                    Export as JSON
                  </button>
                  <div class="border-t border-line my-1.5" />
                  <button
                    class="fa-menu-item !text-rose-400"
                    onClick={() => setDeleteArmed(true)}
                  >
                    <span class="w-4 shrink-0 flex text-rose-400">
                      <Icon name="trash" size={13} />
                    </span>
                    Delete session…
                  </button>
                </div>
                </Show>
              )}
            </MenuButton>
            <div class="flex-1" />
            <Show when={context()}>
              <div
                class="flex items-center gap-1.5 text-xs text-ink-400"
                title={`Context: ${context()!.tokens.toLocaleString()} / ${context()!.window.toLocaleString()} tokens`}
              >
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
                  <circle cx="7" cy="7" r="5.5" fill="none" stroke="var(--color-ink-750)" stroke-width="2" />
                  <circle
                    cx="7"
                    cy="7"
                    r="5.5"
                    fill="none"
                    stroke={
                      context()!.percent > 85
                        ? "var(--color-rose-400)"
                        : context()!.percent > 60
                          ? "var(--color-gold-400)"
                          : "var(--color-ember-400)"
                    }
                    stroke-width="2"
                    stroke-linecap="round"
                    stroke-dasharray={`${(Math.min(100, context()!.percent) / 100) * 34.6} 34.6`}
                    transform="rotate(-90 7 7)"
                  />
                </svg>
                {Math.round(context()!.percent)}%
              </div>
            </Show>
            <button
              class={`p-1.5 rounded-md transition-colors ${
                panelOpen() ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:bg-ink-800 hover:text-ink-100"
              }`}
              title="Toggle review panel"
              onClick={() => setPanelOpen(!panelOpen())}
            >
              <Icon name="panelRight" size={15} />
            </button>
          </div>

          <div class="relative flex-1 min-h-0">
            <div
              ref={transcriptRef}
              class="h-full overflow-y-auto"
              onScroll={onTranscriptScroll}
            >
              <Show
                when={items().length > 0}
                fallback={
                  <div class="flex flex-col items-center px-6 pt-[11vh]">
                    <div class="fa-wordmark text-[58px] leading-none">ForgeAgent</div>
                    <div class="w-full max-w-[880px] mt-10">{composerCard("hero")}</div>
                    <div class="flex items-center gap-1.5 mt-2.5">
                      <button
                        class="flex h-7 items-center gap-1.5 rounded px-1.5 pr-2 text-[13px] text-ink-400 transition-colors hover:bg-ink-800 hover:text-ink-100"
                        title={props.workspace.root}
                        onClick={props.onHome}
                      >
                        <Avatar name={props.workspace.name} size={16} />
                        {props.workspace.name}
                        <Icon name="chevronDown" size={12} />
                      </button>
                      <span class="flex h-7 items-center gap-1.5 rounded px-2 text-[13px] text-ink-400">
                        <Icon name="branch" size={13} />
                        {gitStatus()?.isRepo ? (gitStatus()?.branch ?? "detached") : "No Git"}
                      </span>
                    </div>
                    <p class="mt-8 text-[13px] text-ink-600 text-center max-w-[520px] leading-5">
                      Describe a task. Plan mode explores read-only; Build mode makes changes
                      under the approval policy you set in Settings.
                    </p>
                  </div>
                }
              >
                <div class="mx-auto w-full max-w-[840px] px-6 py-6 flex flex-col gap-4">
                  <For each={renderRows()}>
                    {(row) => (
                      <>
                        <Show when={row.type === "skills"}>
                          <SkillGroup
                            items={(row as Extract<RenderRow, { type: "skills" }>).items}
                            open={!!skillGroupsOpen()[(row as Extract<RenderRow, { type: "skills" }>).key]}
                            onToggle={() =>
                              toggleSkillGroup((row as Extract<RenderRow, { type: "skills" }>).key)
                            }
                          />
                        </Show>
                        <Show when={row.type === "item"}>
                          {(() => {
                            const item = (row as Extract<RenderRow, { type: "item" }>).item;
                            return (
                              <>
                                <Show when={item.kind === "user"}>
                                  <div class="self-end w-fit max-w-[min(82%,64ch)] bg-ink-800 rounded-[10px] px-3 py-2 whitespace-pre-wrap text-sm leading-[1.5]">
                                    {(item as Extract<Item, { kind: "user" }>).text}
                                  </div>
                                </Show>
                                <Show when={item.kind === "assistant"}>
                                  <div class="text-sm leading-[1.5]">
                                    <Markdown text={(item as Extract<Item, { kind: "assistant" }>).text} />
                                    <Show when={(item as Extract<Item, { kind: "assistant" }>).streaming}>
                                      <span class="pulse-dot inline-block w-2 h-2 ml-1 rounded-full bg-ember-400 align-middle" />
                                    </Show>
                                  </div>
                                </Show>
                                <Show when={item.kind === "tool"}>
                                  <ToolRow item={item as ToolItem} />
                                </Show>
                                <Show when={item.kind === "steering"}>
                                  <div class="self-end w-fit max-w-[min(82%,64ch)] bg-ink-800 border border-sky-400/30 rounded-[10px] px-3 py-2 text-sm leading-[1.5]">
                                    <span class="text-[10px] uppercase tracking-wide text-sky-400 block mb-0.5">
                                      Steering
                                    </span>
                                    {(item as Extract<Item, { kind: "steering" }>).text}
                                  </div>
                                </Show>
                                <Show when={item.kind === "note"}>
                                  <Show
                                    when={(item as Extract<Item, { kind: "note" }>).tone === "error"}
                                    fallback={
                                      <div class="text-xs text-ink-600 text-center py-0.5">
                                        {(item as Extract<Item, { kind: "note" }>).text}
                                      </div>
                                    }
                                  >
                                    <div class="text-xs text-rose-400 bg-danger-bg border border-rose-400/25 rounded-lg px-3 py-2">
                                      {(item as Extract<Item, { kind: "note" }>).text}
                                    </div>
                                  </Show>
                                </Show>
                              </>
                            );
                          })()}
                        </Show>
                      </>
                    )}
                  </For>
                </div>
              </Show>
            </div>
            <Show when={!stick() && items().length > 0}>
              <button
                class="absolute bottom-3 right-4 px-3 py-1.5 rounded-full bg-ink-750 hover:bg-ink-700 text-xs shadow-overlay border border-line"
                onClick={jumpToLatest}
              >
                ↓ Jump to latest
              </button>
            </Show>
          </div>

          {/* Plan / approval / question cards + docked composer */}
          <Show when={items().length > 0 || plan().length > 0 || approval() || question()}>
            <div class="shrink-0 px-6 pb-4">
              <div class="mx-auto w-full max-w-[840px]">
                {/* Plan card (collapsible: header chevron folds the list
                    to a one-line "n/total done" summary) */}
                <Show when={plan().length > 0}>
                  <div class="mb-2 bg-ink-850 border border-line rounded-lg px-4 py-3">
                    <button
                      class="flex w-full items-center gap-2 text-left"
                      onClick={() => setPlanCollapsed((v) => !v)}
                      aria-expanded={!planCollapsed()}
                      title={planCollapsed() ? "Expand plan" : "Collapse plan"}
                    >
                      <span class="text-[11px] font-semibold uppercase tracking-wide text-ink-400">Plan</span>
                      <Show when={planCollapsed()}>
                        <span class="text-xs text-ink-500">
                          · {plan().filter((p) => p.status === "done").length}/{plan().length} done
                        </span>
                      </Show>
                      <span class="flex-1" />
                      <span
                        class="text-ink-600 shrink-0 flex transition-transform"
                        style={{ transform: planCollapsed() ? undefined : "rotate(90deg)" }}
                      >
                        <Icon name="chevronRight" size={13} />
                      </span>
                    </button>
                    <Show when={!planCollapsed()}>
                      <div class="flex flex-col gap-1.5 mt-2">
                        <For each={plan()}>
                          {(p) => (
                            <div class="flex items-center gap-2 text-sm">
                              <span
                                class={`w-4 h-4 rounded border flex items-center justify-center text-[10px] shrink-0 ${
                                  p.status === "done"
                                    ? "bg-ember-500 border-ember-500 text-white"
                                    : p.status === "in_progress"
                                      ? "border-ember-400 text-ember-400 pulse-dot"
                                      : "border-ink-600 text-transparent"
                                }`}
                              >
                                ✓
                              </span>
                              <span class={p.status === "done" ? "text-ink-400 line-through" : ""}>{p.text}</span>
                            </div>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>

                {/* Approval card */}
                <Show when={approval()}>
                  {(req) => (
                    <div
                      class="mb-2 bg-warning-bg/50 border border-gold-400/40 rounded-lg px-4 py-3"
                      onKeyDown={(e) => {
                        if (e.key === "Escape") {
                          void rpc("approval:respond", {
                            approvalId: req().approvalId,
                            approved: false,
                          }).then(() => setApproval(null));
                        }
                      }}
                    >
                      <div class="flex items-center gap-2 mb-1">
                        <span class="text-gold-400 flex">
                          <Icon name="alert" size={15} />
                        </span>
                        <span class="font-semibold text-sm">Approval needed</span>
                        <span class="font-mono text-xs bg-ink-800 rounded px-1.5 py-0.5">{req().tool}</span>
                        <Show when={req().kind}>
                          <span class="text-xs text-ink-400">{req().kind}</span>
                        </Show>
                        <div class="flex-1" />
                        <span class="text-[11px] text-ink-400">Enter approves · Esc denies</span>
                      </div>
                      <div class="text-sm mb-1">{req().summary}</div>
                      <Show when={req().detail}>
                        <pre class="text-xs text-ink-300 whitespace-pre-wrap break-all max-h-32 overflow-y-auto bg-ink-950/60 rounded-md p-2 mb-2">
                          {req().detail}
                        </pre>
                      </Show>
                      <div class="flex gap-2">
                        <button
                          ref={approveBtnRef}
                          class="px-3.5 py-1.5 rounded-lg bg-ember-500 hover:bg-ember-600 text-white text-sm font-medium transition-colors"
                          onClick={() =>
                            void rpc("approval:respond", { approvalId: req().approvalId, approved: true }).then(() =>
                              setApproval(null),
                            )
                          }
                        >
                          Approve
                        </button>
                        <button
                          class="px-3.5 py-1.5 rounded-lg border border-line hover:bg-ink-800 text-sm transition-colors"
                          onClick={() =>
                            void rpc("approval:respond", { approvalId: req().approvalId, approved: false }).then(() =>
                              setApproval(null),
                            )
                          }
                        >
                          Deny
                        </button>
                      </div>
                    </div>
                  )}
                </Show>

                {/* Question card */}
                <Show when={question()}>
                  {(q) => (
                    <div class="mb-2 bg-info-bg/60 border border-sky-400/40 rounded-lg px-4 py-3">
                      <div class="text-sky-400 font-semibold text-sm mb-1">The agent asks</div>
                      <div class="text-sm mb-2 whitespace-pre-wrap">{q().question}</div>
                      <Show when={(q().options?.length ?? 0) > 0}>
                        <div class="flex flex-wrap gap-2 mb-2">
                          <For each={q().options ?? []}>
                            {(opt) => (
                              <button
                                class="px-3 py-1.5 rounded-lg bg-ink-800 hover:bg-ink-750 text-sm transition-colors"
                                onClick={() =>
                                  void rpc("question:respond", { questionId: q().questionId, answer: opt }).then(() =>
                                    setQuestion(null),
                                  )
                                }
                              >
                                {opt}
                              </button>
                            )}
                          </For>
                        </div>
                      </Show>
                      <div class="flex gap-2">
                        <input
                          ref={questionInputRef}
                          class="flex-1 bg-ink-950/60 border border-line rounded-lg px-3 py-1.5 text-sm outline-none focus:border-sky-400"
                          placeholder="Type an answer…"
                          value={questionText()}
                          onInput={(e) => setQuestionText(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter" && questionText().trim()) {
                              void rpc("question:respond", {
                                questionId: q().questionId,
                                answer: questionText().trim(),
                              }).then(() => setQuestion(null));
                            }
                            if (e.key === "Escape") {
                              void rpc("question:respond", {
                                questionId: q().questionId,
                                answer: null,
                              }).then(() => setQuestion(null));
                            }
                          }}
                        />
                        <button
                          class="px-3.5 py-1.5 rounded-lg bg-ember-500 hover:bg-ember-600 text-white text-sm font-medium disabled:opacity-40 transition-colors"
                          disabled={!questionText().trim()}
                          onClick={() =>
                            void rpc("question:respond", {
                              questionId: q().questionId,
                              answer: questionText().trim(),
                            }).then(() => setQuestion(null))
                          }
                        >
                          Answer
                        </button>
                        <button
                          class="px-3 py-1.5 rounded-lg border border-line hover:bg-ink-800 text-sm transition-colors"
                          onClick={() =>
                            void rpc("question:respond", { questionId: q().questionId, answer: null }).then(() =>
                              setQuestion(null),
                            )
                          }
                        >
                          Skip
                        </button>
                      </div>
                    </div>
                  )}
                </Show>

                {composerCard("dock")}
              </div>
            </div>
          </Show>
        </div>

        {/* Review / Files / Activity panel */}
        <Show when={panelOpen()}>
          <aside class="w-[380px] shrink-0 border-l border-line-soft flex flex-col min-h-0">
            <div class="flex items-center gap-1 px-3 py-2 border-b border-line-soft">
              {(["review", "files", "activity"] as const).map((t) => (
                <button
                  class={`px-3 py-1 rounded-md text-xs capitalize transition-colors ${panelTab() === t ? "bg-ink-800 text-ink-100" : "text-ink-400 hover:bg-ink-800/60"}`}
                  onClick={() => setPanelTab(t)}
                >
                  {t}
                </button>
              ))}
              <div class="flex-1" />
              <button
                class="p-1.5 rounded-md text-xs text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
                title="Refresh panel"
                onClick={() => {
                  void refreshReview();
                  void refreshFiles();
                }}
              >
                <Icon name="refresh" size={13} />
              </button>
            </div>

            <Show when={panelTab() === "review"}>
              <div class="flex-1 overflow-y-auto p-3">
                <Show
                  when={gitStatus()?.isRepo}
                  fallback={<p class="text-xs text-ink-400">This workspace is not a git repository.</p>}
                >
                  <div class="text-xs mb-2">
                    <span class="text-ink-300 font-medium">
                      {gitStatus()?.clean ? "Working tree clean" : `${gitStatus()?.entries.length} changed file(s)`}
                    </span>
                    <Show when={gitDiff()?.truncated}>
                      <span class="text-gold-400"> · diff truncated</span>
                    </Show>
                  </div>
                  <div class="flex flex-col gap-1 mb-3">
                    <For each={gitStatus()?.entries ?? []}>
                      {(e) => (
                        <button
                          class="flex items-center gap-2 text-left text-xs font-mono hover:bg-ink-800 rounded-md px-2 py-1"
                          onClick={() => void openFile(e.path)}
                        >
                          <span class="text-gold-400 w-6 shrink-0">{e.status}</span>
                          <span class="truncate">{e.path}</span>
                        </button>
                      )}
                    </For>
                  </div>
                  <For each={diffSections()}>
                    {(sec) => (
                      <details class="mb-2 border border-line rounded-lg overflow-hidden" open>
                        <summary class="cursor-pointer bg-ink-850 px-2.5 py-1.5 text-xs font-mono truncate">
                          {sec.file}
                        </summary>
                        <pre class="text-[11px] leading-relaxed overflow-x-auto p-2">
                          <For each={sec.lines}>
                            {(line) => (
                              <div
                                class={
                                  line.startsWith("+") && !line.startsWith("+++")
                                    ? "diff-add"
                                    : line.startsWith("-") && !line.startsWith("---")
                                      ? "diff-del"
                                      : line.startsWith("@@")
                                        ? "text-sky-400"
                                        : "text-ink-300"
                                }
                              >
                                {line || " "}
                              </div>
                            )}
                          </For>
                        </pre>
                      </details>
                    )}
                  </For>
                </Show>
              </div>
            </Show>

            <Show when={panelTab() === "files"}>
              <div class="flex-1 flex flex-col min-h-0">
                <div class="p-2 border-b border-line-soft">
                  <input
                    class="w-full bg-ink-950/60 border border-line rounded-lg px-2.5 py-1.5 text-xs outline-none focus:border-line-strong placeholder:text-ink-600"
                    placeholder="Filter files…"
                    value={fileFilter()}
                    onInput={(e) => setFileFilter(e.currentTarget.value)}
                  />
                </div>
                <div class="h-44 overflow-y-auto p-1.5 border-b border-line-soft shrink-0">
                  <For
                    each={allFiles()
                      .filter((f) => !fileFilter() || f.toLowerCase().includes(fileFilter().toLowerCase()))
                      .slice(0, 300)}
                  >
                    {(f) => (
                      <button
                        class="block w-full text-left font-mono text-[11px] px-2 py-1 rounded-md hover:bg-ink-800 truncate"
                        onClick={() => void openFile(f)}
                      >
                        {f}
                      </button>
                    )}
                  </For>
                </div>
                <div class="flex-1 overflow-auto p-3">
                  <Show
                    when={filePreview()}
                    fallback={<p class="text-xs text-ink-400">Pick a file to preview it.</p>}
                  >
                    {(fp) => (
                      <>
                        <div class="text-xs font-mono text-ink-300 mb-1">
                          {fp().path}
                          <Show when={fp().truncated}>
                            <span class="text-gold-400"> · truncated</span>
                          </Show>
                        </div>
                        <pre class="text-[11px] leading-relaxed whitespace-pre-wrap break-all">{fp().content}</pre>
                      </>
                    )}
                  </Show>
                </div>
              </div>
            </Show>

            <Show when={panelTab() === "activity"}>
              <div class="flex-1 overflow-y-auto p-3 flex flex-col divide-y divide-line-soft">
                <For each={audit()}>
                  {(a) => (
                    <div class="text-[11px] py-2">
                      <span class={`w-1.5 h-1.5 rounded-full inline-block mr-1.5 ${a.ok ? "bg-mint-400" : "bg-rose-400"}`} />
                      <span class="font-mono text-ink-300">{a.tool || a.kind}</span>{" "}
                      <span class="text-ink-600">{new Date(a.ts).toLocaleTimeString()}</span>
                      <div class="text-ink-400 truncate mt-0.5">{a.summary}</div>
                    </div>
                  )}
                </For>
                <Show when={audit().length === 0}>
                  <p class="text-xs text-ink-400">No audit events yet.</p>
                </Show>
              </div>
            </Show>
          </aside>
        </Show>
      </div>

      {/* Command palette (v1.1) */}
      <Show when={paletteOpen()}>
        <div
          class="fixed inset-0 z-50 bg-ink-950/70 flex items-start justify-center pt-[12vh]"
          onClick={() => setPaletteOpen(false)}
        >
          <div
            class="fa-menu w-[560px] max-w-[92vw] !p-1.5"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center gap-2.5 px-2.5 border-b border-line">
              <span class="text-ink-600 flex">
                <Icon name="search" size={15} />
              </span>
              <input
                ref={paletteInputRef}
                class="flex-1 bg-transparent py-3 text-sm outline-none placeholder:text-ink-600"
                placeholder="Type a session, command, or action…"
                value={paletteQuery()}
                onInput={(e) => setPaletteQuery(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "ArrowDown") {
                    e.preventDefault();
                    setPaletteIndex(Math.min(paletteIndex() + 1, paletteMatches().length - 1));
                  } else if (e.key === "ArrowUp") {
                    e.preventDefault();
                    setPaletteIndex(Math.max(paletteIndex() - 1, 0));
                  } else if (e.key === "Enter") {
                    e.preventDefault();
                    runPaletteEntry(paletteMatches()[paletteIndex()]);
                  } else if (e.key === "Escape") {
                    setPaletteOpen(false);
                  }
                }}
              />
            </div>
            <div class="max-h-[46vh] overflow-y-auto py-1.5">
              <For each={paletteMatches()}>
                {(entry, i) => (
                  <button
                    class={`w-full flex items-center gap-3 text-left px-3 py-2 text-sm rounded-md ${
                      i() === paletteIndex() ? "bg-ink-800" : "hover:bg-ink-800/60"
                    }`}
                    onMouseEnter={() => setPaletteIndex(i())}
                    onClick={() => runPaletteEntry(entry)}
                  >
                    <span class="flex-1 truncate">{entry.title}</span>
                    <Show when={entry.hint}>
                      <span class="text-xs text-ink-600 truncate max-w-[240px]">{entry.hint}</span>
                    </Show>
                  </button>
                )}
              </For>
              <Show when={paletteMatches().length === 0}>
                <div class="px-3 py-3 text-sm text-ink-400">No matches.</div>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}
