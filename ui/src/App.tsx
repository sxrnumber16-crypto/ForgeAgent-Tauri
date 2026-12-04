import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import { onPush, rpc } from "./api";
import type {
  AgentDonePush,
  AppInfo,
  ApprovalRequestPush,
  DeleteSessionData,
  IpcSessionInfo,
  RecentWorkspace,
  ResumeData,
  SessionLiveStatus,
  SessionsStatusData,
  SettingsView,
  WorkspaceInfo,
} from "../../src/service/api-types";
import Workspace from "./Workspace";
import Settings from "./Settings";
import { applyClientPrefs, Avatar, getPref, Icon, PREF_KEYS } from "./ui";
import { isTauri, pickDirectory } from "./tauri";
import { WindowControls } from "./WindowControls";

export type View = "home" | "workspace" | "settings";

export function Logo(props: { size?: number }) {
  const s = props.size ?? 28;
  return (
    <svg width={s} height={s} viewBox="0 0 32 32" aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="7" fill="#f97e1e" />
      <path
        d="M10 23V9h11v3.4h-6.6v2.8h5.4v3.4h-5.4V23H10z"
        fill="#121317"
      />
    </svg>
  );
}

function Home(props: {
  appInfo: AppInfo | null;
  onOpen: (path: string) => Promise<void>;
  onResume: (sessionId: string) => Promise<void>;
  onSettings: () => void;
  /** Fired after a session is deleted from the Recent list, so the
   * app shell can re-point a mounted workspace view when the deleted
   * session was its live one. */
  onSessionDeleted?: (data: DeleteSessionData) => void;
}) {
  const [recents, setRecents] = createSignal<RecentWorkspace[]>([]);
  const [sessions, setSessions] = createSignal<IpcSessionInfo[]>([]);
  const [liveStatus, setLiveStatus] = createSignal<Map<string, SessionLiveStatus>>(new Map());
  const [path, setPath] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  const [selected, setSelected] = createSignal<string | null>(null);
  const [query, setQuery] = createSignal("");
  const [helpOpen, setHelpOpen] = createSignal(false);
  const [deleteArmId, setDeleteArmId] = createSignal<string | null>(null);

  /** Permanently delete a session from the Recent list (two-step
   * armed button in the row). The server stops an active run in the
   * session first; the shell is notified so a mounted workspace view
   * of that session can be re-pointed at its fresh successor. */
  const doDeleteSession = async (id: string) => {
    setDeleteArmId(null);
    try {
      const data = await rpc<DeleteSessionData>("sessions:delete", { id });
      await load();
      props.onSessionDeleted?.(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };
  let pathInputRef: HTMLInputElement | undefined;

  const load = async () => {
    try {
      setRecents(await rpc<RecentWorkspace[]>("workspace:recents"));
      setSessions(await rpc<IpcSessionInfo[]>("sessions:list"));
      const st = await rpc<SessionsStatusData>("sessions:status");
      setLiveStatus(new Map(st.sessions.map((s) => [s.sessionId, s])));
    } catch {
      // Home still renders; lists just stay empty.
    }
  };
  onMount(load);

  const open = async (p: string) => {
    const target = p.trim();
    if (!target) return;
    setBusy(true);
    setError(null);
    try {
      await props.onOpen(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  // v1.2.1: inside the Tauri shell, choosing a project folder uses
  // the native directory picker (no typing paths, like the reference
  // app). In a plain browser the manual path input below stays the
  // flow. Cancelling the picker changes nothing.
  const inTauri = isTauri();
  const browse = async () => {
    const picked = await pickDirectory("Open a project folder");
    if (picked) await open(picked);
  };
  const addProject = () => {
    if (inTauri) void browse();
    else pathInputRef?.focus();
  };

  const selectedProject = () => recents().find((r) => r.root === selected()) ?? null;

  const visibleSessions = () => {
    const scope = selected();
    const q = query().trim().toLowerCase();
    return sessions()
      .filter((s) => !scope || s.workspaceRoot === scope)
      .filter((s) => !q || (s.title ?? "Untitled session").toLowerCase().includes(q))
      .slice(0, 20);
  };

  const newSession = () => {
    const target = selected() ?? recents()[0]?.root;
    if (!target) {
      addProject();
      return;
    }
    void open(target);
  };

  return (
    <div class="h-full flex flex-col">
      {/* Integrated title bar (same strip as the workspace view):
          ☰, the Home grid in its active pill, +, a draggable middle,
          then the quiet version note, Settings gear, and — under
          Tauri only — the window controls. */}
      <header
        class="flex items-center gap-1 pl-2 h-10 border-b border-line-soft shrink-0"
        data-tauri-drag-region
      >
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
          title="All projects"
          onClick={() => setSelected(null)}
        >
          <Icon name="menu" size={16} />
        </button>
        <span
          class="flex items-center justify-center w-7 h-7 rounded-lg bg-ink-800 text-ink-100"
          title="Home"
        >
          <Icon name="grid" size={16} />
        </span>
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
          title="Open a project folder"
          onClick={addProject}
        >
          <Icon name="plus" size={16} />
        </button>
        <div class="flex-1 self-stretch" data-tauri-drag-region />
        <Show when={props.appInfo}>
          <span class="text-xs text-ink-600 mr-1">ForgeAgent v{props.appInfo?.version}</span>
        </Show>
        <button
          class="p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors"
          title="Settings"
          onClick={props.onSettings}
        >
          <Icon name="gear" size={16} />
        </button>
        <WindowControls />
      </header>

      <div class="flex-1 overflow-y-auto min-h-0">
        <div class="mx-auto grid w-full max-w-[1056px] grid-cols-1 lg:grid-cols-[256px_minmax(0,720px)] gap-8 px-6 py-6 min-h-full">
          {/* Projects column */}
          <div class="flex flex-col min-h-0">
            <div class="flex items-center gap-2 px-2 mb-1.5">
              <h2 class="text-[13px] font-medium flex-1">Projects</h2>
              <button
                class="p-1 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100"
                title="Add project"
                onClick={addProject}
              >
                <Icon name="plus" size={15} />
              </button>
            </div>
            <div class="flex flex-col">
              <For each={recents()}>
                {(r) => (
                  <button
                    class={`flex items-center gap-2.5 px-2 py-[7px] rounded-md text-left transition-colors ${
                      selected() === r.root ? "bg-ink-800" : "hover:bg-ink-800/60"
                    }`}
                    title={r.root}
                    onClick={() => setSelected(selected() === r.root ? null : r.root)}
                    onDblClick={() => void open(r.root)}
                  >
                    <Avatar name={r.name} size={20} />
                    <span class="text-[13px] truncate">{r.name}</span>
                  </button>
                )}
              </For>
              <Show when={recents().length === 0}>
                <p class="px-2 py-1 text-[13px] text-ink-600">No projects yet — open a folder below.</p>
              </Show>
            </div>

            <div class="mt-7 px-2">
              <div class="text-xs text-ink-400 mb-2">Open a project folder</div>
              <Show
                when={inTauri}
                fallback={
                  <>
                    <input
                      ref={pathInputRef}
                      class="w-full bg-ink-950 border border-line rounded-lg px-3 h-9 font-mono text-[13px] outline-none focus:border-ember-400 placeholder:text-ink-600"
                      placeholder="/path/to/your/project"
                      value={path()}
                      onInput={(e) => setPath(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") void open(path());
                      }}
                    />
                    <button
                      class="mt-2 w-full h-9 rounded-lg bg-ember-500 hover:bg-ember-600 text-white font-medium text-[13px] disabled:opacity-50 transition-colors"
                      disabled={busy() || !path().trim()}
                      onClick={() => void open(path())}
                    >
                      Open project
                    </button>
                  </>
                }
              >
                <button
                  class="w-full h-9 rounded-lg bg-ember-500 hover:bg-ember-600 text-white font-medium text-[13px] disabled:opacity-50 transition-colors"
                  disabled={busy()}
                  onClick={() => void browse()}
                >
                  Select folder…
                </button>
              </Show>
              <Show when={error()}>
                <div class="mt-3 text-[13px] text-rose-400 bg-danger-bg border border-rose-400/30 rounded-lg px-3 py-2">
                  {error()}
                </div>
              </Show>
              <p class="mt-3 text-xs leading-5 text-ink-600">
                ForgeAgent works inside one workspace at a time. Access outside it always asks
                first, and secret files are never read.
              </p>
            </div>

            <div class="flex-1" />
            <div class="flex flex-col mt-8">
              <button
                class="flex items-center gap-2.5 px-2 py-[7px] rounded-md text-[13px] text-ink-300 hover:bg-ink-800/60 hover:text-ink-100 text-left"
                onClick={props.onSettings}
              >
                <Icon name="gear" size={15} />
                Settings
              </button>
              <button
                class="flex items-center gap-2.5 px-2 py-[7px] rounded-md text-[13px] text-ink-300 hover:bg-ink-800/60 hover:text-ink-100 text-left"
                onClick={() => setHelpOpen(true)}
              >
                <Icon name="help" size={15} />
                Help
              </button>
            </div>
          </div>

          {/* Sessions column */}
          <div class="flex flex-col min-h-0">
            <div class="relative">
              <span class="absolute left-3 top-1/2 -translate-y-1/2 text-ink-600 pointer-events-none">
                <Icon name="search" size={15} />
              </span>
              <input
                class="w-full h-10 rounded-[10px] bg-ink-850 border border-line-soft pl-9 pr-3 text-sm outline-none focus:border-line-strong placeholder:text-ink-600"
                placeholder={
                  selectedProject()
                    ? `Search sessions in ${selectedProject()!.name}`
                    : "Search sessions"
                }
                value={query()}
                onInput={(e) => setQuery(e.currentTarget.value)}
              />
            </div>
            <div class="flex items-center mt-5 mb-1 px-2">
              <h2 class="text-[13px] font-medium flex-1">Recent sessions</h2>
              <button
                class="flex items-center gap-1.5 h-7 px-2.5 rounded-md bg-ink-800 hover:bg-ink-750 text-[13px] transition-colors"
                onClick={newSession}
              >
                <Icon name="pencil" size={13} />
                New session
              </button>
            </div>
            <Show
              when={visibleSessions().length > 0}
              fallback={
                <div class="flex flex-col items-center text-center pt-20">
                  <p class="font-semibold">Nothing here yet</p>
                  <p class="text-sm text-ink-400 mt-1">Create a session to get started</p>
                  <button
                    class="mt-4 flex items-center gap-1.5 h-8 px-3.5 rounded-lg bg-ink-800 hover:bg-ink-750 text-[13px] font-medium transition-colors"
                    onClick={newSession}
                  >
                    <Icon name="pencil" size={13} />
                    New session
                  </button>
                </div>
              }
            >
              <div class="flex flex-col divide-y divide-line-soft">
                <For each={visibleSessions()}>
                  {(s) => (
                    <div
                      class={`group flex items-center gap-3 px-2 py-2.5 rounded-md ${
                        s.hasMessages ? "cursor-pointer hover:bg-ink-800/60" : ""
                      }`}
                      onClick={() => {
                        if (s.hasMessages) void props.onResume(s.id);
                      }}
                    >
                      <span class="text-ink-600 shrink-0">
                        <Icon name="monitor" size={15} />
                      </span>
                      <span class="text-[13px] truncate flex-1">{s.title ?? "Untitled session"}</span>
                      <Show when={liveStatus().get(s.id)?.status === "running"}>
                        <span class="w-2 h-2 rounded-full bg-ember-400 pulse-dot shrink-0" title="Running" />
                      </Show>
                      <Show when={liveStatus().get(s.id)?.status === "needs_input"}>
                        <span
                          class="w-4 h-4 rounded-full bg-gold-400 text-ink-950 text-[10px] font-bold flex items-center justify-center shrink-0"
                          title="Needs your input"
                        >
                          !
                        </span>
                      </Show>
                      <span class="text-xs text-ink-600 shrink-0">
                        {new Date(s.createdAt).toLocaleDateString()}
                      </span>
                      <Show
                        when={deleteArmId() === s.id}
                        fallback={
                          <button
                            class="p-1 rounded text-ink-600 hover:text-rose-400 hover:bg-rose-400/10 opacity-0 group-hover:opacity-100 transition-opacity shrink-0"
                            title="Delete session permanently"
                            onClick={(e) => {
                              e.stopPropagation();
                              setDeleteArmId(s.id);
                            }}
                          >
                            <Icon name="trash" size={13} />
                          </button>
                        }
                      >
                        <span
                          class="flex items-center gap-1.5 shrink-0"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <span class="text-[11px] text-rose-400">
                            {liveStatus().get(s.id)?.status === "running"
                              ? "Stop run & delete?"
                              : "Delete permanently?"}
                          </span>
                          <button
                            class="px-2 py-0.5 rounded bg-rose-400/15 hover:bg-rose-400/25 text-rose-400 text-[11px] font-medium"
                            onClick={() => void doDeleteSession(s.id)}
                          >
                            Delete
                          </button>
                          <button
                            class="px-2 py-0.5 rounded bg-ink-800 hover:bg-ink-700 text-ink-200 text-[11px]"
                            onClick={() => setDeleteArmId(null)}
                          >
                            Cancel
                          </button>
                        </span>
                      </Show>
                      <Show
                        when={s.hasMessages}
                        fallback={<span class="text-xs text-ink-600 shrink-0">audit only</span>}
                      >
                        <button
                          class="px-2.5 py-1 rounded-md text-xs text-ink-300 hover:bg-ink-750 hover:text-ink-100 shrink-0"
                          onClick={(e) => {
                            e.stopPropagation();
                            void props.onResume(s.id);
                          }}
                        >
                          Resume
                        </button>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </div>
      </div>

      {/* Help dialog */}
      <Show when={helpOpen()}>
        <div
          class="fixed inset-0 z-50 bg-ink-950/70 flex items-start justify-center pt-[12vh]"
          onClick={() => setHelpOpen(false)}
        >
          <div
            class="fa-menu w-[480px] max-w-[92vw] p-5"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              if (e.key === "Escape") setHelpOpen(false);
            }}
          >
            <div class="flex items-center gap-2.5 mb-1">
              <Logo size={24} />
              <span class="font-semibold">ForgeAgent</span>
              <Show when={props.appInfo}>
                <span class="text-xs text-ink-400">v{props.appInfo?.version}</span>
              </Show>
              <div class="flex-1" />
              <button class="p-1 rounded-md hover:bg-ink-800 text-ink-400" onClick={() => setHelpOpen(false)}>
                <Icon name="x" size={15} />
              </button>
            </div>
            <p class="text-[13px] leading-5 text-ink-400 mb-4">
              A local-first AI coding agent. The server core runs on this machine; models are
              whatever endpoint you configure in Settings → Providers.
            </p>
            <div class="text-[13px] font-medium mb-2">Keyboard shortcuts</div>
            <div class="flex flex-col gap-1.5 text-[13px] text-ink-300">
              {[
                ["Ctrl+K / Ctrl+P", "Command palette"],
                ["Enter", "Send the message (Shift+Enter for a newline)"],
                ["Ctrl+Enter", "While running: switch between Steer and Queue"],
                ["/ …", "Slash commands in the composer"],
                ["@ …", "Attach a workspace file by name"],
                ["Enter / Esc", "Approve / deny on a focused approval card"],
              ].map(([keys, what]) => (
                <div class="flex items-center gap-3">
                  <span class="font-mono text-xs bg-ink-800 border border-line rounded px-1.5 py-0.5 shrink-0">
                    {keys}
                  </span>
                  <span>{what}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </Show>
    </div>
  );
}

interface Toast {
  id: number;
  title: string;
  body: string;
}
let toastId = 1;

export default function App() {
  const [view, setView] = createSignal<View>("home");
  const [workspace, setWorkspace] = createSignal<WorkspaceInfo | null>(null);
  const [settings, setSettings] = createSignal<SettingsView | null>(null);
  const [appInfo, setAppInfo] = createSignal<AppInfo | null>(null);
  const [resume, setResume] = createSignal<ResumeData | null>(null);
  const [settingsFrom, setSettingsFrom] = createSignal<View>("home");
  const [settingsVisited, setSettingsVisited] = createSignal(false);
  const [toasts, setToasts] = createSignal<Toast[]>([]);

  // Toasts (v1.1): when a run finishes or parks on an approval while
  // the user is NOT looking at the workspace (Settings open, Home, or
  // the window unfocused), a toast bottom-right says so — clicking it
  // jumps back to the session. Feedback never lands in the transcript.
  // v1.2: the three categories can be muted in Settings → Notifications
  // (client-side prefs; the master switch is the server setting).
  const pushToast = (title: string, body: string) => {
    const id = toastId++;
    setToasts((prev) => [...prev.slice(-3), { id, title, body }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 9000);
  };
  onMount(() => {
    const offs = [
      onPush<AgentDonePush>("agent:done", (p) => {
        if (view() !== "workspace" || document.hidden) {
          if (p.result.stopReason === "final") {
            if (getPref(PREF_KEYS.notifDone, "on") === "off") return;
            pushToast("Run finished", (p.result.finalText || "").slice(0, 140));
          } else {
            if (getPref(PREF_KEYS.notifErrors, "on") === "off") return;
            pushToast(`Run ended: ${p.result.stopReason}`, (p.result.finalText || "").slice(0, 140));
          }
        }
      }),
      onPush<ApprovalRequestPush>("approval:request", (p) => {
        if (view() !== "workspace" || document.hidden) {
          if (getPref(PREF_KEYS.notifApprovals, "on") === "off") return;
          pushToast("Approval needed", p.summary);
        }
      }),
    ];
    return () => offs.forEach((off) => off());
  });

  const applyTheme = (theme: string | undefined) => {
    const root = document.documentElement;
    if (theme === "light") root.dataset.theme = "light";
    else if (theme === "system") {
      root.dataset.theme = window.matchMedia("(prefers-color-scheme: light)").matches
        ? "light"
        : "dark";
    } else root.dataset.theme = "dark";
  };

  const refreshSettings = async () => {
    try {
      const s = await rpc<SettingsView>("settings:get");
      setSettings(s);
      applyTheme(s.theme);
      return s;
    } catch {
      return null;
    }
  };

  onMount(async () => {
    applyClientPrefs();
    try {
      setAppInfo(await rpc<AppInfo>("app:info"));
    } catch {
      // Server not up yet; views still render and retry on action.
    }
    await refreshSettings();
    try {
      const info = await rpc<WorkspaceInfo | null>("workspace:info");
      if (info) {
        setWorkspace(info);
        setView("workspace");
      }
    } catch {
      // Stay home.
    }
  });

  createEffect(() => applyTheme(settings()?.theme));

  const openWorkspace = async (path: string) => {
    const info = await rpc<WorkspaceInfo>("workspace:openPath", { path });
    setResume(null);
    setWorkspace(info);
    setView("workspace");
  };

  const resumeSession = async (sessionId: string) => {
    const data = await rpc<ResumeData>("sessions:resume", { id: sessionId });
    setWorkspace(data.workspace);
    setResume(data);
    setView("workspace");
  };

  /** A session deleted from Home's Recent list: when it was the open
   * workspace's LIVE session, the server replaced it with a fresh
   * one — re-point the mounted workspace view at the successor (a
   * new workspace object remounts it, keyed Show). */
  const handleSessionDeleted = (data: DeleteSessionData) => {
    if (!data.wasLive || !data.sessionId) return;
    const ws = workspace();
    if (ws) setWorkspace({ ...ws, sessionId: data.sessionId });
  };

  const [settingsPage, setSettingsPage] = createSignal<string | null>(null);
  const openSettings = (page?: string) => {
    if (page) setSettingsPage(page);
    setSettingsFrom(view() === "settings" ? "home" : view());
    setSettingsVisited(true);
    setView("settings");
  };

  // v1.1: views are kept MOUNTED and only hidden — opening Settings
  // (or Home) never unmounts the workspace, so navigation cannot
  // destroy view state. The Workspace still re-attaches from the
  // server on every mount, so a full webview reload is equally safe;
  // this is defence in depth, not the fix itself. The keyed Show
  // remounts Workspace only when a DIFFERENT workspace opens.
  // v1.2: each view sits in a raised panel (10px radius, 8px inset)
  // over the deep frame, per the reference shell.
  const panelWrap = (visible: boolean) => ({
    display: visible ? undefined : "none",
  });
  return (
    <>
      <div class="h-full p-2" style={panelWrap(view() === "home")}>
        <div class="h-full rounded-[10px] bg-ink-900 shadow-raised overflow-hidden">
          <Home
            appInfo={appInfo()}
            onOpen={openWorkspace}
            onResume={resumeSession}
            onSettings={openSettings}
            onSessionDeleted={handleSessionDeleted}
          />
        </div>
      </div>
      <Show when={workspace()} keyed>
        {(ws) => (
          <div class="h-full p-2" style={panelWrap(view() === "workspace")}>
            <div class="h-full rounded-[10px] bg-ink-900 shadow-raised overflow-hidden">
              <Workspace
                workspace={ws}
                settings={settings}
                resume={resume}
                onHome={() => setView("home")}
                onSettings={() => openSettings()}
                onOpenSettingsPage={(p) => openSettings(p)}
                onWorkspaceChanged={(info) => setWorkspace(info)}
                onSettingsChanged={() => void refreshSettings()}
              />
            </div>
          </div>
        )}
      </Show>
      <Show when={settingsVisited()}>
        <div class="h-full p-2" style={panelWrap(view() === "settings")}>
          <div class="h-full rounded-[10px] bg-ink-900 shadow-raised overflow-hidden">
            <Settings
              settings={settings}
              appInfo={appInfo()}
              onBack={() => setView(settingsFrom())}
              onSettingsChanged={() => void refreshSettings()}
              onResume={resumeSession}
              pageRequest={settingsPage}
              onOpenProject={openWorkspace}
            />
          </div>
        </div>
      </Show>

      {/* Toasts, bottom-right (v1.1) */}
      <Show when={toasts().length > 0}>
        <div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-[320px]">
          <For each={toasts()}>
            {(t) => (
              <button
                class="fa-menu text-left px-3.5 py-2.5 hover:bg-ink-800"
                onClick={() => {
                  setToasts((prev) => prev.filter((x) => x.id !== t.id));
                  if (workspace()) setView("workspace");
                }}
              >
                <div class="text-sm font-medium">{t.title}</div>
                <div class="text-xs text-ink-400 truncate">{t.body}</div>
              </button>
            )}
          </For>
        </div>
      </Show>
    </>
  );
}
