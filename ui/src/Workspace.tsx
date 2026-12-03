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
import { Logo } from "./App";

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
    <div class="text-xs bg-ink-900 border border-ink-800 rounded-lg px-3 py-2">
      <button class="w-full flex items-center gap-2 text-left" onClick={() => setOpen(!open())}>
        <span
          class={`w-1.5 h-1.5 rounded-full shrink-0 ${
            item.resultOk === undefined
              ? "bg-gold-400 pulse-dot"
              : item.resultOk
                ? "bg-mint-400"
                : "bg-rose-400"
          }`}
        />
        <span class="font-mono font-medium shrink-0">{item.name}</span>
        <span class="text-ink-400 truncate flex-1">{toolSummary(item)}</span>
        <Show when={diffCounts()}>
          {(c) => (
            <span class="shrink-0 font-mono">
              <span class="text-mint-400">+{c().add}</span>{" "}
              <span class="text-rose-400">−{c().del}</span>
            </span>
          )}
        </Show>
        <Show when={duration()}>
          <span class="text-ink-400 shrink-0">{duration()}</span>
        </Show>
        <span class="text-ink-400 shrink-0">{open() ? "▾" : "▸"}</span>
      </button>
      <Show when={open()}>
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
  onWorkspaceChanged: (info: WorkspaceInfo) => void;
  onSettingsChanged: () => void;
}) {
  const [items, setItems] = createSignal<Item[]>([]);
  const [running, setRunning] = createSignal(false);
  const [activeRunId, setActiveRunId] = createSignal<string | null>(null);
  const [plan, setPlan] = createSignal<PlanItem[]>([]);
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

  return (
    <div class="h-full flex flex-col">
      {/* Header */}
      <header class="flex items-center gap-2 px-4 py-2.5 border-b border-ink-800 shrink-0">
        <button class="p-1.5 rounded-md hover:bg-ink-800" title="Home" onClick={props.onHome}>
          <Logo size={22} />
        </button>
        <div class="min-w-0">
          <div class="font-semibold leading-tight truncate">{props.workspace.name}</div>
          <div class="text-[11px] text-ink-400 font-mono truncate max-w-[420px]">
            {props.workspace.root}
            <Show when={gitStatus()?.branch}>
              <span> · ⎇ {gitStatus()?.branch}</span>
            </Show>
          </div>
        </div>
        <div class="flex-1" />
        <button
          class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs"
          title="Command palette (Ctrl+K)"
          onClick={() => setPaletteOpen(true)}
        >
          ⌘K
        </button>
        <button
          class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs disabled:opacity-40"
          disabled={!undo()?.available}
          title={undo()?.label ?? "No checkpoint yet"}
          onClick={() => void doUndo()}
        >
          Undo turn
        </button>
        <button class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs" onClick={() => void doWorktree()}>
          Worktree
        </button>
        <button class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs" onClick={() => void openVsCode()}>
          VS Code
        </button>
        <button class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs" onClick={() => void doExport("markdown")}>
          Export MD
        </button>
        <button class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs" onClick={() => void doExport("json")}>
          Export JSON
        </button>
        <button
          class={`px-2.5 py-1.5 rounded-md text-xs ${panelOpen() ? "bg-ink-700" : "bg-ink-800 hover:bg-ink-700"}`}
          onClick={() => setPanelOpen(!panelOpen())}
        >
          Review
        </button>
        <button class="px-2.5 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-xs" onClick={props.onSettings}>
          Settings
        </button>
      </header>

      {/* Session tabs with live status (v1.1) */}
      <div class="flex items-center gap-1 px-3 py-1.5 border-b border-ink-800 overflow-x-auto shrink-0">
        <For each={tabs()}>
          {(t) => (
            <button
              class={`flex items-center gap-1.5 px-3 py-1 rounded-full text-xs whitespace-nowrap ${
                t.id === sessionId() ? "bg-ember-500 text-ink-950 font-medium" : "bg-ink-800 hover:bg-ink-700"
              }`}
              onClick={() => void switchTab(t.id)}
            >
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
              {t.title ?? "Untitled"}
            </button>
          )}
        </For>
        <button
          class="px-3 py-1 rounded-full text-xs bg-ink-800 hover:bg-ink-700 whitespace-nowrap"
          onClick={() => void newSession()}
        >
          + New session
        </button>
      </div>

      <div class="flex-1 flex min-h-0">
        {/* Conversation column */}
        <div class="flex-1 flex flex-col min-w-0">
          <div class="relative flex-1 min-h-0">
            <div
              ref={transcriptRef}
              class="h-full overflow-y-auto px-5 py-4"
              onScroll={onTranscriptScroll}
            >
              <div class="max-w-3xl mx-auto flex flex-col gap-3">
                <Show when={items().length === 0}>
                  <div class="text-center text-ink-400 mt-16">
                    <p class="text-lg text-ink-200 mb-1">What should we build?</p>
                    <p class="text-sm">
                      Describe a task. Use <span class="font-mono">@file</span> to attach files,
                      <span class="font-mono"> /</span> for commands, <span class="font-mono">Ctrl+K</span> for
                      the command palette. Plan mode explores read-only; Build mode makes changes
                      under the approval policy you set.
                    </p>
                  </div>
                </Show>
                <For each={items()}>
                  {(item) => (
                    <>
                      <Show when={item.kind === "user"}>
                        <div class="self-end max-w-[85%] bg-ink-800 rounded-2xl rounded-br-md px-4 py-2.5 whitespace-pre-wrap text-sm">
                          {(item as Extract<Item, { kind: "user" }>).text}
                        </div>
                      </Show>
                      <Show when={item.kind === "assistant"}>
                        <div class="text-sm leading-relaxed">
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
                        <div class="self-end max-w-[85%] border border-sky-400/40 bg-sky-400/10 rounded-2xl rounded-br-md px-4 py-2 text-sm">
                          <span class="text-[10px] uppercase tracking-wide text-sky-400 block mb-0.5">
                            Steering
                          </span>
                          {(item as Extract<Item, { kind: "steering" }>).text}
                        </div>
                      </Show>
                      <Show when={item.kind === "note"}>
                        <div
                          class={`text-xs px-3 py-2 rounded-lg ${
                            (item as Extract<Item, { kind: "note" }>).tone === "error"
                              ? "text-rose-400 bg-rose-400/10 border border-rose-400/30"
                              : "text-ink-400 bg-ink-900 border border-ink-800"
                          }`}
                        >
                          {(item as Extract<Item, { kind: "note" }>).text}
                        </div>
                      </Show>
                    </>
                  )}
                </For>
              </div>
            </div>
            <Show when={!stick()}>
              <button
                class="absolute bottom-3 right-4 px-3 py-1.5 rounded-full bg-ink-700 hover:bg-ink-600 text-xs shadow-lg border border-ink-600"
                onClick={jumpToLatest}
              >
                ↓ Jump to latest
              </button>
            </Show>
          </div>

          {/* Plan card */}
          <Show when={plan().length > 0}>
            <div class="mx-5 mb-2 max-w-3xl w-full self-center bg-ink-900 border border-ink-700 rounded-xl px-4 py-3">
              <div class="text-xs font-semibold uppercase tracking-wide text-ink-300 mb-2">Plan</div>
              <div class="flex flex-col gap-1.5">
                <For each={plan()}>
                  {(p) => (
                    <div class="flex items-center gap-2 text-sm">
                      <span
                        class={`w-4 h-4 rounded border flex items-center justify-center text-[10px] shrink-0 ${
                          p.status === "done"
                            ? "bg-mint-400 border-mint-400 text-ink-950"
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
            </div>
          </Show>

          {/* Approval card */}
          <Show when={approval()}>
            {(req) => (
              <div
                class="mx-5 mb-2 max-w-3xl w-full self-center bg-gold-400/10 border border-gold-400/50 rounded-xl px-4 py-3"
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
                  <span class="text-gold-400 font-semibold text-sm">Approval needed</span>
                  <span class="font-mono text-xs bg-ink-800 rounded px-1.5 py-0.5">{req().tool}</span>
                  <Show when={req().kind}>
                    <span class="text-xs text-ink-400">{req().kind}</span>
                  </Show>
                  <span class="text-[11px] text-ink-400">Enter approves · Esc denies</span>
                </div>
                <div class="text-sm mb-1">{req().summary}</div>
                <Show when={req().detail}>
                  <pre class="text-xs text-ink-300 whitespace-pre-wrap break-all max-h-32 overflow-y-auto bg-ink-950/60 rounded p-2 mb-2">
                    {req().detail}
                  </pre>
                </Show>
                <div class="flex gap-2">
                  <button
                    ref={approveBtnRef}
                    class="px-3 py-1.5 rounded-md bg-mint-400 text-ink-950 text-sm font-medium"
                    onClick={() =>
                      void rpc("approval:respond", { approvalId: req().approvalId, approved: true }).then(() =>
                        setApproval(null),
                      )
                    }
                  >
                    Approve
                  </button>
                  <button
                    class="px-3 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-sm"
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
              <div class="mx-5 mb-2 max-w-3xl w-full self-center bg-sky-400/10 border border-sky-400/50 rounded-xl px-4 py-3">
                <div class="text-sky-400 font-semibold text-sm mb-1">The agent asks</div>
                <div class="text-sm mb-2 whitespace-pre-wrap">{q().question}</div>
                <Show when={(q().options?.length ?? 0) > 0}>
                  <div class="flex flex-wrap gap-2 mb-2">
                    <For each={q().options ?? []}>
                      {(opt) => (
                        <button
                          class="px-3 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-sm"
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
                    class="flex-1 bg-ink-900 border border-ink-700 rounded-md px-3 py-1.5 text-sm outline-none focus:border-sky-400"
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
                    class="px-3 py-1.5 rounded-md bg-sky-400 text-ink-950 text-sm font-medium disabled:opacity-40"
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
                    class="px-3 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-sm"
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

          {/* Composer */}
          <div class="px-5 pb-4 shrink-0">
            <div class="max-w-3xl mx-auto relative">
              <Show when={menu() === "slash" && slashMatches().length > 0}>
                <div class="absolute bottom-full mb-2 left-0 w-72 bg-ink-850 border border-ink-700 rounded-xl shadow-xl overflow-hidden z-10">
                  <For each={slashMatches()}>
                    {(c) => (
                      <button
                        class="w-full text-left px-3 py-2 hover:bg-ink-750 flex flex-col"
                        onClick={() => pickCommand(c.name)}
                      >
                        <span class="font-mono text-sm">/{c.name}</span>
                        <span class="text-xs text-ink-400 truncate">{c.description}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <Show when={menu() === "mention" && mentionMatches().length > 0}>
                <div class="absolute bottom-full mb-2 left-0 w-96 bg-ink-850 border border-ink-700 rounded-xl shadow-xl overflow-hidden z-10">
                  <For each={mentionMatches()}>
                    {(f) => (
                      <button
                        class="w-full text-left px-3 py-2 hover:bg-ink-750 font-mono text-xs truncate"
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
                      <span class="flex items-center gap-1.5 text-xs bg-ink-800 border border-ink-700 rounded-full pl-2.5 pr-1.5 py-1">
                        {a.kind === "file" ? a.path : a.kind === "image" ? `🖼 ${a.name}` : a.name}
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

              <div class="bg-ink-900 border border-ink-700 rounded-2xl focus-within:border-ember-500 transition-colors">
                <textarea
                  ref={textareaRef}
                  class="w-full bg-transparent resize-none outline-none px-4 pt-3 pb-1 text-sm max-h-44"
                  rows={3}
                  placeholder={
                    running()
                      ? "Steer the running agent, or queue a follow-up…"
                      : "Describe the task…  (@ file, / command, Enter to send)"
                  }
                  value={draft()}
                  onInput={(e) => onDraftInput(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void send(running() ? "steer" : undefined);
                    }
                    if (e.key === "Escape") setMenu(null);
                  }}
                />
                <div class="flex items-center gap-2 px-3 pb-2.5">
                  <div class="flex rounded-lg overflow-hidden border border-ink-700 text-xs">
                    <button
                      class={`px-2.5 py-1.5 ${mode() === "build" ? "bg-ember-500 text-ink-950 font-medium" : "bg-ink-800"}`}
                      onClick={() => switchMode("build")}
                    >
                      Build
                    </button>
                    <button
                      class={`px-2.5 py-1.5 ${mode() === "plan" ? "bg-sky-400 text-ink-950 font-medium" : "bg-ink-800"}`}
                      onClick={() => switchMode("plan")}
                    >
                      Plan
                    </button>
                  </div>
                  <select
                    class="bg-ink-800 border border-ink-700 rounded-lg text-xs px-2 py-1.5 max-w-[220px]"
                    value={currentModelValue()}
                    onChange={(e) => void pickModel(e.currentTarget.value)}
                  >
                    <Show when={modelOptions().length === 0}>
                      <option value={currentModelValue()}>
                        {props.settings()?.model || "no model configured"}
                      </option>
                    </Show>
                    <For each={modelOptions()}>
                      {(o) => <option value={o.value}>{o.label}</option>}
                    </For>
                  </select>
                  <select
                    class="bg-ink-800 border border-ink-700 rounded-lg text-xs px-2 py-1.5"
                    value={effort()}
                    onChange={(e) => setEffort(e.currentTarget.value as EffortSetting)}
                    title="Reasoning effort"
                  >
                    <option value="auto">effort: auto</option>
                    <option value="low">effort: low</option>
                    <option value="medium">effort: medium</option>
                    <option value="high">effort: high</option>
                  </select>
                  <button
                    class="px-2 py-1.5 rounded-lg bg-ink-800 hover:bg-ink-700 text-xs"
                    title="Attach an image"
                    onClick={() => imageInputRef?.click()}
                  >
                    Image
                  </button>
                  <input
                    ref={imageInputRef}
                    type="file"
                    accept="image/*"
                    multiple
                    class="hidden"
                    onChange={(e) => onImagePicked(e.currentTarget.files)}
                  />
                  <div class="flex-1" />
                  <Show when={context()}>
                    <div class="flex items-center gap-1.5 text-[11px] text-ink-400" title="Context window usage">
                      <div class="w-16 h-1.5 bg-ink-700 rounded-full overflow-hidden">
                        <div
                          class={`h-full ${context()!.percent > 85 ? "bg-rose-400" : context()!.percent > 60 ? "bg-gold-400" : "bg-mint-400"}`}
                          style={{ width: `${Math.min(100, context()!.percent)}%` }}
                        />
                      </div>
                      {context()!.tokens.toLocaleString()} / {context()!.window.toLocaleString()}
                    </div>
                  </Show>
                  <Show
                    when={running()}
                    fallback={
                      <button
                        class="px-4 py-1.5 rounded-lg bg-ember-500 hover:bg-ember-600 text-ink-950 text-sm font-medium disabled:opacity-40"
                        disabled={!draft().trim() && attachments().length === 0}
                        onClick={() => void send()}
                      >
                        Send
                      </button>
                    }
                  >
                    <button
                      class="px-3 py-1.5 rounded-lg bg-sky-400 text-ink-950 text-sm font-medium disabled:opacity-40"
                      disabled={!draft().trim()}
                      onClick={() => void send("steer")}
                    >
                      Steer
                    </button>
                    <button
                      class="px-3 py-1.5 rounded-lg bg-ink-800 hover:bg-ink-700 text-sm disabled:opacity-40"
                      disabled={!draft().trim()}
                      onClick={() => void send("queue")}
                    >
                      Queue
                    </button>
                    <button
                      class="px-3 py-1.5 rounded-lg bg-rose-400 text-ink-950 text-sm font-medium disabled:opacity-40"
                      disabled={stopGuard()}
                      title={stopGuard() ? "Just a moment…" : "Stop the run"}
                      onClick={() => void stop()}
                    >
                      Stop
                    </button>
                  </Show>
                </div>
              </div>
              <Show when={error()}>
                <div class="mt-2 text-xs text-rose-400">{error()}</div>
              </Show>
            </div>
          </div>
        </div>

        {/* Review / Files / Activity panel */}
        <Show when={panelOpen()}>
          <aside class="w-[380px] shrink-0 border-l border-ink-800 flex flex-col min-h-0 bg-ink-900/40">
            <div class="flex items-center gap-1 px-3 py-2 border-b border-ink-800">
              {(["review", "files", "activity"] as const).map((t) => (
                <button
                  class={`px-3 py-1 rounded-md text-xs capitalize ${panelTab() === t ? "bg-ink-700" : "hover:bg-ink-800"}`}
                  onClick={() => setPanelTab(t)}
                >
                  {t}
                </button>
              ))}
              <div class="flex-1" />
              <button
                class="px-2 py-1 rounded-md text-xs hover:bg-ink-800"
                onClick={() => {
                  void refreshReview();
                  void refreshFiles();
                }}
              >
                Refresh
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
                          class="flex items-center gap-2 text-left text-xs font-mono hover:bg-ink-800 rounded px-2 py-1"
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
                      <details class="mb-2 border border-ink-800 rounded-lg overflow-hidden" open>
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
                <div class="p-2 border-b border-ink-800">
                  <input
                    class="w-full bg-ink-900 border border-ink-700 rounded-md px-2.5 py-1.5 text-xs outline-none focus:border-ember-500"
                    placeholder="Filter files…"
                    value={fileFilter()}
                    onInput={(e) => setFileFilter(e.currentTarget.value)}
                  />
                </div>
                <div class="h-44 overflow-y-auto p-1.5 border-b border-ink-800 shrink-0">
                  <For
                    each={allFiles()
                      .filter((f) => !fileFilter() || f.toLowerCase().includes(fileFilter().toLowerCase()))
                      .slice(0, 300)}
                  >
                    {(f) => (
                      <button
                        class="block w-full text-left font-mono text-[11px] px-2 py-1 rounded hover:bg-ink-800 truncate"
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
              <div class="flex-1 overflow-y-auto p-3 flex flex-col gap-1.5">
                <For each={audit()}>
                  {(a) => (
                    <div class="text-[11px] bg-ink-900 border border-ink-800 rounded-lg px-2.5 py-1.5">
                      <span class={`w-1.5 h-1.5 rounded-full inline-block mr-1.5 ${a.ok ? "bg-mint-400" : "bg-rose-400"}`} />
                      <span class="font-mono text-ink-300">{a.tool || a.kind}</span>{" "}
                      <span class="text-ink-400">{new Date(a.ts).toLocaleTimeString()}</span>
                      <div class="text-ink-400 truncate">{a.summary}</div>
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
            class="w-[560px] max-w-[92vw] bg-ink-850 border border-ink-700 rounded-2xl shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <input
              ref={paletteInputRef}
              class="w-full bg-transparent px-4 py-3 text-sm outline-none border-b border-ink-700"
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
            <div class="max-h-[46vh] overflow-y-auto py-1.5">
              <For each={paletteMatches()}>
                {(entry, i) => (
                  <button
                    class={`w-full flex items-center gap-3 text-left px-4 py-2 text-sm ${
                      i() === paletteIndex() ? "bg-ink-700" : "hover:bg-ink-800"
                    }`}
                    onMouseEnter={() => setPaletteIndex(i())}
                    onClick={() => runPaletteEntry(entry)}
                  >
                    <span class="flex-1 truncate">{entry.title}</span>
                    <Show when={entry.hint}>
                      <span class="text-xs text-ink-400 truncate max-w-[240px]">{entry.hint}</span>
                    </Show>
                  </button>
                )}
              </For>
              <Show when={paletteMatches().length === 0}>
                <div class="px-4 py-3 text-sm text-ink-400">No matches.</div>
              </Show>
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}
