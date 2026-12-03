import { createEffect, createSignal, For, onMount, Show } from "solid-js";
import { onPush, rpc } from "./api";
import type {
  AgentDonePush,
  AppInfo,
  ApprovalRequestPush,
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

export type View = "home" | "workspace" | "settings";

const AVATAR_COLORS = ["#f97e1e", "#38bdf8", "#4ade80", "#fb7185", "#fbbf24", "#a78bfa", "#2dd4bf"];

function avatarColor(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_COLORS[h % AVATAR_COLORS.length] as string;
}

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
}) {
  const [recents, setRecents] = createSignal<RecentWorkspace[]>([]);
  const [sessions, setSessions] = createSignal<IpcSessionInfo[]>([]);
  const [liveStatus, setLiveStatus] = createSignal<Map<string, SessionLiveStatus>>(new Map());
  const [path, setPath] = createSignal("");
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);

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

  return (
    <div class="min-h-full flex flex-col">
      <header class="flex items-center gap-3 px-6 py-4 border-b border-ink-800">
        <Logo />
        <div class="text-lg font-semibold tracking-tight">ForgeAgent</div>
        <Show when={props.appInfo}>
          <span class="text-xs text-ink-400">v{props.appInfo?.version}</span>
        </Show>
        <div class="flex-1" />
        <button
          class="px-3 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-sm"
          onClick={props.onSettings}
        >
          Settings
        </button>
      </header>

      <main class="flex-1 w-full max-w-3xl mx-auto px-6 py-10">
        <h1 class="text-2xl font-semibold mb-1">Open a project</h1>
        <p class="text-sm text-ink-400 mb-5">
          ForgeAgent works inside one workspace at a time. Type or paste a folder path to open it —
          file access outside it always asks first, and secret files are never read.
        </p>
        <div class="flex gap-2">
          <input
            class="flex-1 bg-ink-900 border border-ink-700 rounded-lg px-3 py-2.5 font-mono text-sm outline-none focus:border-ember-500"
            placeholder="/path/to/your/project"
            value={path()}
            onInput={(e) => setPath(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void open(path());
            }}
          />
          <button
            class="px-4 py-2.5 rounded-lg bg-ember-500 hover:bg-ember-600 text-ink-950 font-medium text-sm disabled:opacity-50"
            disabled={busy() || !path().trim()}
            onClick={() => void open(path())}
          >
            Open project
          </button>
        </div>
        <Show when={error()}>
          <div class="mt-3 text-sm text-rose-400 bg-rose-400/10 border border-rose-400/30 rounded-lg px-3 py-2">
            {error()}
          </div>
        </Show>

        <Show when={recents().length > 0}>
          <h2 class="text-sm font-semibold text-ink-300 mt-10 mb-3 uppercase tracking-wide">
            Projects
          </h2>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <For each={recents()}>
              {(r) => (
                <button
                  class="flex items-center gap-3 text-left bg-ink-900 hover:bg-ink-850 border border-ink-800 rounded-xl px-4 py-3"
                  onClick={() => void open(r.root)}
                >
                  <span
                    class="w-9 h-9 rounded-lg flex items-center justify-center font-semibold text-ink-950 shrink-0"
                    style={{ background: avatarColor(r.name) }}
                  >
                    {r.name.slice(0, 1).toUpperCase()}
                  </span>
                  <span class="min-w-0">
                    <span class="block font-medium truncate">{r.name}</span>
                    <span class="block text-xs text-ink-400 font-mono truncate">{r.root}</span>
                  </span>
                </button>
              )}
            </For>
          </div>
        </Show>

        <Show when={sessions().length > 0}>
          <h2 class="text-sm font-semibold text-ink-300 mt-10 mb-3 uppercase tracking-wide">
            Recent sessions
          </h2>
          <div class="flex flex-col gap-2">
            <For each={sessions().slice(0, 12)}>
              {(s) => (
                <div class="flex items-center gap-3 bg-ink-900 border border-ink-800 rounded-xl px-4 py-3">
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
                  <div class="min-w-0 flex-1">
                    <div class="font-medium truncate">{s.title ?? "Untitled session"}</div>
                    <div class="text-xs text-ink-400 font-mono truncate">
                      {s.workspaceRoot ?? "(no workspace)"} · {new Date(s.createdAt).toLocaleString()}
                    </div>
                  </div>
                  <Show
                    when={s.hasMessages}
                    fallback={<span class="text-xs text-ink-400">audit only</span>}
                  >
                    <button
                      class="px-3 py-1.5 rounded-md bg-ink-800 hover:bg-ink-700 text-sm shrink-0"
                      onClick={() => void props.onResume(s.id)}
                    >
                      Resume
                    </button>
                  </Show>
                </div>
              )}
            </For>
          </div>
        </Show>
      </main>
      <footer class="px-6 py-3 text-xs text-ink-400 border-t border-ink-800">
        Local-first: the server core runs on this machine; models are whatever endpoint you
        configure in Settings → Providers.
      </footer>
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
  const pushToast = (title: string, body: string) => {
    const id = toastId++;
    setToasts((prev) => [...prev.slice(-3), { id, title, body }]);
    setTimeout(() => setToasts((prev) => prev.filter((t) => t.id !== id)), 9000);
  };
  onMount(() => {
    const offs = [
      onPush<AgentDonePush>("agent:done", (p) => {
        if (view() !== "workspace" || document.hidden) {
          pushToast(
            p.result.stopReason === "final" ? "Run finished" : `Run ended: ${p.result.stopReason}`,
            (p.result.finalText || "").slice(0, 140),
          );
        }
      }),
      onPush<ApprovalRequestPush>("approval:request", (p) => {
        if (view() !== "workspace" || document.hidden) {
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

  const openSettings = () => {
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
  return (
    <>
      <div class="h-full" style={{ display: view() === "home" ? undefined : "none" }}>
        <Home
          appInfo={appInfo()}
          onOpen={openWorkspace}
          onResume={resumeSession}
          onSettings={openSettings}
        />
      </div>
      <Show when={workspace()} keyed>
        {(ws) => (
          <div class="h-full" style={{ display: view() === "workspace" ? undefined : "none" }}>
            <Workspace
              workspace={ws}
              settings={settings}
              resume={resume}
              onHome={() => setView("home")}
              onSettings={openSettings}
              onWorkspaceChanged={(info) => setWorkspace(info)}
              onSettingsChanged={() => void refreshSettings()}
            />
          </div>
        )}
      </Show>
      <Show when={settingsVisited()}>
        <div class="h-full" style={{ display: view() === "settings" ? undefined : "none" }}>
          <Settings
            settings={settings}
            appInfo={appInfo()}
            onBack={() => setView(settingsFrom())}
            onSettingsChanged={() => void refreshSettings()}
            onResume={resumeSession}
          />
        </div>
      </Show>

      {/* Toasts, bottom-right (v1.1) */}
      <Show when={toasts().length > 0}>
        <div class="fixed bottom-4 right-4 z-50 flex flex-col gap-2 w-[320px]">
          <For each={toasts()}>
            {(t) => (
              <button
                class="text-left bg-ink-850 border border-ink-600 rounded-xl px-3.5 py-2.5 shadow-2xl hover:bg-ink-800"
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
