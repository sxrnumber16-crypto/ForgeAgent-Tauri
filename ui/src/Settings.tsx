import { createEffect, createMemo, createSignal, For, onMount, Show, type JSX } from "solid-js";
import { rpc } from "./api";
import type {
  AppInfo,
  IpcMcpServer,
  IpcMcpServerStatus,
  IpcProviderPreset,
  IpcSessionInfo,
  IpcSkillInfo,
  IpcSlashCommand,
  ModelListData,
  ProviderProfile,
  RecentWorkspace,
  ScanProfileData,
  SettingsView,
  WorkspaceInfo,
  WorktreeData,
} from "../../src/service/api-types";
import { Logo } from "./App";
import { WindowControls } from "./WindowControls";
import {
  ACCENTS,
  applyClientPrefs,
  Avatar,
  Dropdown,
  getPref,
  Icon,
  MenuButton,
  PREF_KEYS,
  setPref,
  Toggle,
} from "./ui";

type Page =
  | "preferences"
  | "appearance"
  | "notifications"
  | "shortcuts"
  | "projects"
  | "worktrees"
  | "providers"
  | "models"
  | "extensions"
  | "server"
  | "about";

const PAGES: { id: Page; label: string; icon: string; keywords: string }[] = [
  { id: "preferences", label: "Preferences", icon: "sliders", keywords: "general effort follow-up steer queue permissions strict endpoint model key" },
  { id: "appearance", label: "Appearance", icon: "appearance", keywords: "theme color scheme dark light font accent" },
  { id: "notifications", label: "Notifications", icon: "bell", keywords: "desktop alerts toasts" },
  { id: "shortcuts", label: "Shortcuts", icon: "keyboard", keywords: "keyboard keybinds hotkeys" },
  { id: "projects", label: "Projects", icon: "folder", keywords: "workspaces sessions history resume" },
  { id: "worktrees", label: "Worktrees", icon: "branch", keywords: "git branch copy" },
  { id: "providers", label: "Providers", icon: "providers", keywords: "api key catalog openai anthropic models endpoint connect" },
  { id: "models", label: "Models", icon: "models", keywords: "enable disable scan list" },
  { id: "extensions", label: "Extensions", icon: "extensions", keywords: "mcp skills plugins commands" },
  { id: "server", label: "Server", icon: "server", keywords: "local connection database port" },
  { id: "about", label: "About", icon: "info", keywords: "version credits license" },
];

const POPULAR_IDS = ["openai", "anthropic", "gemini", "openrouter", "groq", "deepseek", "lmstudio", "ollama"];

const inputCls =
  "bg-ink-950/60 border border-line rounded-lg px-3 h-9 text-[13px] outline-none focus:border-line-strong placeholder:text-ink-600";
const btnCls =
  "h-8 px-3 rounded-lg bg-ink-800 hover:bg-ink-750 text-[13px] transition-colors disabled:opacity-40 shrink-0";
const primaryCls =
  "h-8 px-3.5 rounded-lg bg-ember-500 hover:bg-ember-600 text-white text-[13px] font-medium transition-colors disabled:opacity-40 shrink-0";
const chipCls = "text-[10px] rounded-full px-2 py-0.5 font-medium shrink-0";

function Section(props: { title: string; children: JSX.Element }) {
  return (
    <section class="flex flex-col gap-3">
      <h3 class="text-[13px] font-medium">{props.title}</h3>
      <div class="settings-list">{props.children}</div>
    </section>
  );
}

function Row(props: {
  title: string;
  desc?: string;
  align?: "start";
  children: JSX.Element;
}) {
  return (
    <div class="settings-row" data-align={props.align}>
      <div class="settings-row-copy">
        <div class="settings-row-title">{props.title}</div>
        <Show when={props.desc}>
          <div class="settings-row-desc">{props.desc}</div>
        </Show>
      </div>
      <div class="settings-row-control">{props.children}</div>
    </div>
  );
}

function PageHeader(props: { title: string; subtitle: string; action?: JSX.Element }) {
  return (
    <div class="flex items-start gap-4 mb-7">
      <div class="flex-1 min-w-0">
        <h2 class="text-xl font-semibold">{props.title}</h2>
        <p class="text-[13px] text-ink-400 mt-1 leading-5">{props.subtitle}</p>
      </div>
      {props.action}
    </div>
  );
}

function Kbd(props: { children: string }) {
  return (
    <span class="font-mono text-xs bg-ink-800 border border-line rounded px-1.5 py-0.5">
      {props.children}
    </span>
  );
}

export default function Settings(props: {
  settings: () => SettingsView | null;
  appInfo: AppInfo | null;
  onBack: () => void;
  onSettingsChanged: () => void;
  onResume: (sessionId: string) => Promise<void>;
  pageRequest?: () => string | null;
  onOpenProject?: (path: string) => Promise<void>;
}) {
  const [page, setPage] = createSignal<Page>("preferences");
  // External page requests (e.g. the composer's "Manage models").
  createEffect(() => {
    const p = props.pageRequest?.();
    if (p && PAGES.some((x) => x.id === p)) setPage(p as Page);
  });
  const [notice, setNotice] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  const [navQuery, setNavQuery] = createSignal("");

  const flash = (msg: string) => {
    setNotice(msg);
    setError(null);
    setTimeout(() => setNotice(null), 3500);
  };
  const fail = (err: unknown) => setError(err instanceof Error ? err.message : String(err));

  const setSetting = async (key: string, value: string) => {
    await rpc("settings:set", { [key]: value });
    props.onSettingsChanged();
  };

  const saveProfiles = async (profiles: ProviderProfile[]) => {
    await setSetting("provider.profiles", JSON.stringify(profiles));
  };

  // ---- Preferences ---------------------------------------------------------
  const [baseUrl, setBaseUrl] = createSignal("");
  const [model, setModel] = createSignal("");
  const [sessionKey, setSessionKey] = createSignal("");
  const [testResult, setTestResult] = createSignal<ModelListData | null>(null);
  const [testing, setTesting] = createSignal(false);

  // ---- Client-only prefs (localStorage) -------------------------------------
  const [followUp, setFollowUp] = createSignal(getPref(PREF_KEYS.followUp, "steer"));
  const [uiFont, setUiFont] = createSignal(getPref(PREF_KEYS.uiFont, ""));
  const [codeFont, setCodeFont] = createSignal(getPref(PREF_KEYS.codeFont, ""));
  const [accent, setAccent] = createSignal(getPref(PREF_KEYS.accent, "blue"));
  const [notifDone, setNotifDone] = createSignal(getPref(PREF_KEYS.notifDone, "on") !== "off");
  const [notifApprovals, setNotifApprovals] = createSignal(getPref(PREF_KEYS.notifApprovals, "on") !== "off");
  const [notifErrors, setNotifErrors] = createSignal(getPref(PREF_KEYS.notifErrors, "on") !== "off");

  // ---- Providers -------------------------------------------------------------
  const [presets, setPresets] = createSignal<IpcProviderPreset[]>([]);
  const [keyDrafts, setKeyDrafts] = createSignal<Record<string, string>>({});
  const [scanning, setScanning] = createSignal<string | null>(null);
  const [keyFormFor, setKeyFormFor] = createSignal<string | null>(null);
  const [popularExpanded, setPopularExpanded] = createSignal(false);
  // Connect modal state.
  const [connectOpen, setConnectOpen] = createSignal(false);
  const [connectView, setConnectView] = createSignal<"list" | "form">("list");
  const [connectPreset, setConnectPreset] = createSignal<IpcProviderPreset | null>(null);
  const [connectCustom, setConnectCustom] = createSignal(false);
  const [connectSearch, setConnectSearch] = createSignal("");
  const [formName, setFormName] = createSignal("");
  const [formUrl, setFormUrl] = createSignal("");
  const [formKey, setFormKey] = createSignal("");
  const [connectBusy, setConnectBusy] = createSignal(false);

  // ---- Models ----------------------------------------------------------------
  const [modelsProfileId, setModelsProfileId] = createSignal<string | null>(null);

  // ---- Extensions / Projects ---------------------------------------------------
  const [extTab, setExtTab] = createSignal<"mcps" | "plugins" | "skills" | "commands">("mcps");
  const [skills, setSkills] = createSignal<IpcSkillInfo[]>([]);
  const [openSkill, setOpenSkill] = createSignal<string | null>(null);
  const [mcpStatus, setMcpStatus] = createSignal<IpcMcpServerStatus[]>([]);
  const [commands, setCommands] = createSignal<IpcSlashCommand[]>([]);
  const [sessions, setSessions] = createSignal<IpcSessionInfo[]>([]);
  const [recents, setRecents] = createSignal<RecentWorkspace[]>([]);
  const [currentWs, setCurrentWs] = createSignal<WorkspaceInfo | null>(null);
  const [mcpForm, setMcpForm] = createSignal({
    name: "",
    transport: "stdio" as "stdio" | "http",
    command: "",
    args: "",
    url: "",
    trusted: false,
  });

  onMount(async () => {
    const s = props.settings();
    if (s) {
      setBaseUrl(s.baseUrl);
      setModel(s.model);
    }
    try {
      setPresets(await rpc<IpcProviderPreset[]>("provider:listPresets"));
    } catch (err) {
      fail(err);
    }
    void loadSkills();
    void loadMcpStatus();
    try {
      setCommands(await rpc<IpcSlashCommand[]>("commands:list"));
    } catch {
      setCommands([]);
    }
    try {
      setSessions(await rpc<IpcSessionInfo[]>("sessions:list"));
    } catch {
      setSessions([]);
    }
    try {
      setRecents(await rpc<RecentWorkspace[]>("workspace:recents"));
    } catch {
      setRecents([]);
    }
    try {
      setCurrentWs(await rpc<WorkspaceInfo | null>("workspace:info"));
    } catch {
      setCurrentWs(null);
    }
  });

  const loadSkills = async () => {
    try {
      setSkills(await rpc<IpcSkillInfo[]>("skills:list"));
    } catch {
      setSkills([]);
    }
  };
  const loadMcpStatus = async () => {
    try {
      setMcpStatus(await rpc<IpcMcpServerStatus[]>("mcp:status"));
    } catch {
      setMcpStatus([]);
    }
  };

  const testConnection = async () => {
    setTesting(true);
    setTestResult(null);
    try {
      await setSetting("provider.baseUrl", baseUrl().trim());
      const data = await rpc<ModelListData>("provider:test");
      setTestResult(data);
      flash(`Connected — ${data.models.length} model(s) reported.`);
    } catch (err) {
      fail(err);
    } finally {
      setTesting(false);
    }
  };

  /** Scans an endpoint and merges the result into the profile's model list. */
  const scanInto = async (profile: ProviderProfile, profiles: ProviderProfile[]) => {
    setScanning(profile.id);
    try {
      const data = await rpc<ScanProfileData>("provider:scanProfile", {
        baseUrl: profile.baseUrl,
        profileId: profile.id,
      });
      const existing = new Map(profile.models.map((m) => [m.id, m.enabled]));
      const merged: ProviderProfile = {
        ...profile,
        baseUrl: data.baseUrl,
        scannedAt: new Date().toISOString(),
        models: data.models.map((id) => ({ id, enabled: existing.get(id) ?? true })),
      };
      await saveProfiles(profiles.map((p) => (p.id === profile.id ? merged : p)));
      flash(`${profile.name}: ${data.models.length} model(s) found.`);
    } catch (err) {
      fail(err);
    } finally {
      setScanning(null);
    }
  };

  const rescan = async (profile: ProviderProfile) => {
    const s = props.settings();
    if (s) await scanInto(profile, s.profiles);
  };

  const activate = async (profile: ProviderProfile) => {
    const firstEnabled = profile.models.find((m) => m.enabled) ?? profile.models[0];
    try {
      await rpc("settings:set", {
        "provider.activeProfileId": profile.id,
        "provider.baseUrl": profile.baseUrl,
        ...(firstEnabled ? { "provider.model": firstEnabled.id } : {}),
      });
      props.onSettingsChanged();
      setBaseUrl(profile.baseUrl);
      if (firstEnabled) setModel(firstEnabled.id);
      flash(`${profile.name} is now the active provider.`);
    } catch (err) {
      fail(err);
    }
  };

  const deleteProfile = async (profile: ProviderProfile) => {
    const s = props.settings();
    if (!s) return;
    try {
      await rpc("provider:setProfileApiKey", { profileId: profile.id, apiKey: null }).catch(() => undefined);
      await saveProfiles(s.profiles.filter((p) => p.id !== profile.id));
      if (s.activeProfileId === profile.id) {
        await setSetting("provider.activeProfileId", "");
      }
      flash(`${profile.name} removed.`);
    } catch (err) {
      fail(err);
    }
  };

  const saveProfileKey = async (profile: ProviderProfile) => {
    const key = (keyDrafts()[profile.id] ?? "").trim();
    if (!key) return;
    try {
      await rpc("provider:setProfileApiKey", { profileId: profile.id, apiKey: key });
      setKeyDrafts((d) => ({ ...d, [profile.id]: "" }));
      setKeyFormFor(null);
      props.onSettingsChanged();
      flash(`Key saved for ${profile.name}. It is stored only in the local database and never shown again.`);
      await rescan(profile);
    } catch (err) {
      fail(err);
    }
  };

  const removeProfileKey = async (profile: ProviderProfile) => {
    try {
      await rpc("provider:setProfileApiKey", { profileId: profile.id, apiKey: null });
      props.onSettingsChanged();
      flash(`Key removed for ${profile.name}.`);
    } catch (err) {
      fail(err);
    }
  };

  // ---- Connect flow ---------------------------------------------------------
  const openConnectList = () => {
    setConnectSearch("");
    setConnectView("list");
    setConnectOpen(true);
  };
  const openConnectForm = (preset: IpcProviderPreset | null, custom: boolean) => {
    setConnectPreset(preset);
    setConnectCustom(custom);
    setFormName(preset?.name ?? "");
    setFormUrl(preset?.baseUrl ?? "");
    setFormKey("");
    setConnectView("form");
    setConnectOpen(true);
  };
  const submitConnect = async () => {
    const s = props.settings();
    if (!s || !formUrl().trim()) return;
    const preset = connectPreset();
    if (preset && s.profiles.some((p) => p.presetId === preset.id)) {
      flash(`${preset.name} is already added.`);
      setConnectOpen(false);
      return;
    }
    const profile: ProviderProfile = {
      id: `p_${Date.now().toString(36)}`,
      name: formName().trim() || formUrl().trim(),
      baseUrl: formUrl().trim(),
      models: [],
      scannedAt: null,
      ...(preset ? { presetId: preset.id } : {}),
    };
    const profiles = [...s.profiles, profile];
    setConnectBusy(true);
    try {
      await saveProfiles(profiles);
      if (formKey().trim()) {
        await rpc("provider:setProfileApiKey", { profileId: profile.id, apiKey: formKey().trim() });
        props.onSettingsChanged();
      }
      setConnectOpen(false);
      flash(`${profile.name} added — scanning for models…`);
      await scanInto(profile, profiles);
    } catch (err) {
      fail(err);
    } finally {
      setConnectBusy(false);
    }
  };

  const presetOf = (p: ProviderProfile) => presets().find((x) => x.id === p.presetId);
  const authChip = (p: ProviderProfile): { label: string; cls: string } => {
    if (p.hasApiKey) return { label: "API key", cls: "bg-ink-800 text-ink-300" };
    const preset = presetOf(p);
    if (preset && !preset.requiresKey) return { label: "Local", cls: "bg-ink-800 text-ink-300" };
    if (!preset) return { label: "Config", cls: "bg-ink-800 text-ink-300" };
    return { label: "No key", cls: "bg-warning-bg text-gold-400" };
  };
  const notAdded = (preset: IpcProviderPreset) =>
    !(props.settings()?.profiles ?? []).some((p) => p.presetId === preset.id);
  const popularPresets = createMemo(() =>
    POPULAR_IDS.map((id) => presets().find((p) => p.id === id)).filter(
      (p): p is IpcProviderPreset => !!p && notAdded(p),
    ),
  );
  const otherPresets = createMemo(() =>
    presets().filter((p) => !POPULAR_IDS.includes(p.id) && notAdded(p)),
  );
  const connectMatches = (p: IpcProviderPreset) => {
    const q = connectSearch().trim().toLowerCase();
    return !q || p.name.toLowerCase().includes(q) || p.baseUrl.toLowerCase().includes(q);
  };

  const toggleModel = async (profile: ProviderProfile, modelId: string, enabled: boolean) => {
    const s = props.settings();
    if (!s) return;
    const updated = s.profiles.map((p) =>
      p.id === profile.id
        ? { ...p, models: p.models.map((m) => (m.id === modelId ? { ...m, enabled } : m)) }
        : p,
    );
    try {
      await saveProfiles(updated);
    } catch (err) {
      fail(err);
    }
  };

  const setAllModels = async (profile: ProviderProfile, enabled: boolean) => {
    const s = props.settings();
    if (!s) return;
    const updated = s.profiles.map((p) =>
      p.id === profile.id ? { ...p, models: p.models.map((m) => ({ ...m, enabled })) } : p,
    );
    try {
      await saveProfiles(updated);
    } catch (err) {
      fail(err);
    }
  };

  const modelsProfile = createMemo(() => {
    const s = props.settings();
    if (!s || s.profiles.length === 0) return null;
    return s.profiles.find((p) => p.id === modelsProfileId()) ?? s.profiles[0] ?? null;
  });

  const toggleSkill = async (skill: IpcSkillInfo, enabled: boolean) => {
    const disabled = skills().filter((x) => !x.enabled && x.name !== skill.name).map((x) => x.name);
    if (!enabled) disabled.push(skill.name);
    try {
      await setSetting("skills.disabled", JSON.stringify(disabled));
      await loadSkills();
    } catch (err) {
      fail(err);
    }
  };

  const saveMcpServers = async (servers: IpcMcpServer[]) => {
    await setSetting("mcp.servers", JSON.stringify(servers));
    void loadMcpStatus();
  };

  const addMcpServer = async () => {
    const s = props.settings();
    const f = mcpForm();
    if (!s || !f.name.trim()) return;
    const server: IpcMcpServer =
      f.transport === "stdio"
        ? {
            name: f.name.trim(),
            transport: "stdio",
            command: f.command.trim(),
            args: f.args.trim() ? f.args.trim().split(/\s+/) : [],
            trusted: f.trusted,
          }
        : { name: f.name.trim(), transport: "http", url: f.url.trim(), trusted: f.trusted };
    try {
      await saveMcpServers([...s.mcpServers, server]);
      setMcpForm({ name: "", transport: "stdio", command: "", args: "", url: "", trusted: false });
      flash(`MCP server "${server.name}" saved.`);
    } catch (err) {
      fail(err);
    }
  };

  const clearHistory = async () => {
    try {
      const r = await rpc<{ sessions: number; auditEvents: number }>("history:clear");
      setSessions([]);
      flash(`Cleared ${r.sessions} session(s) and ${r.auditEvents} audit event(s).`);
    } catch (err) {
      fail(err);
    }
  };

  const doWorktree = async () => {
    try {
      const wt = await rpc<WorktreeData>("workspace:worktree", {});
      flash(`Worktree created at ${wt.root} (branch ${wt.branch}).`);
      if (props.onOpenProject) await props.onOpenProject(wt.root);
    } catch (err) {
      fail(err);
    }
  };

  const s = () => props.settings();
  const navPages = createMemo(() => {
    const q = navQuery().trim().toLowerCase();
    if (!q) return PAGES;
    return PAGES.filter(
      (p) => p.label.toLowerCase().includes(q) || p.keywords.toLowerCase().includes(q),
    );
  });
  const worktreeRecents = createMemo(() => recents().filter((r) => r.root.includes("-wt-")));

  return (
    <div class="h-full flex relative">
      {/* Title-bar band: the window has no native decorations, so the
          empty top pad (46px, already in the layout) doubles as the
          drag region, with the window controls at the far right. */}
      <div class="absolute inset-x-0 top-0 h-[46px]" data-tauri-drag-region />
      <div class="absolute top-0 right-0 z-10">
        <WindowControls />
      </div>
      {/* Nav */}
      <aside class="w-64 shrink-0 flex flex-col px-3 pt-[46px] pb-5 min-h-0">
        <button
          class="flex items-center gap-2 px-2 h-8 rounded-md text-[13px] text-ink-300 hover:bg-ink-800/60 hover:text-ink-100 w-fit transition-colors"
          onClick={props.onBack}
        >
          <span>←</span> Back to app
        </button>
        <div class="relative mt-5">
          <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-600 pointer-events-none">
            <Icon name="search" size={14} />
          </span>
          <input
            class="w-full h-8 rounded-lg bg-ink-850 border border-line-soft pl-8 pr-2.5 text-[13px] outline-none focus:border-line-strong placeholder:text-ink-600"
            placeholder="Search settings"
            value={navQuery()}
            onInput={(e) => setNavQuery(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                const first = navPages()[0];
                if (first) setPage(first.id);
              }
            }}
          />
        </div>
        <nav class="mt-4 flex flex-col gap-0.5 overflow-y-auto min-h-0">
          <For each={navPages()}>
            {(p) => (
              <button
                class={`flex items-center gap-2.5 px-2 h-8 rounded-md text-[13px] text-left transition-colors ${
                  page() === p.id
                    ? "bg-ink-800 font-medium text-ink-100"
                    : "text-ink-300 hover:bg-ink-800/60 hover:text-ink-100"
                }`}
                onClick={() => setPage(p.id)}
              >
                <span class={page() === p.id ? "text-ink-300" : "text-ink-600"}>
                  <Icon name={p.icon as never} size={15} />
                </span>
                {p.label}
              </button>
            )}
          </For>
          <Show when={navPages().length === 0}>
            <p class="px-2 py-1 text-[13px] text-ink-600">No matching settings.</p>
          </Show>
        </nav>
        <div class="flex-1" />
        <Show when={props.appInfo}>
          <div class="px-2 text-xs text-ink-600">ForgeAgent v{props.appInfo?.version}</div>
        </Show>
      </aside>

      {/* Page body */}
      <main class="flex-1 overflow-y-auto min-w-0">
        <div class="max-w-[728px] px-10 pt-[42px] pb-20">
          <Show when={notice()}>
            <div class="mb-5 text-[13px] text-mint-400 bg-success-bg border border-mint-400/30 rounded-lg px-3 py-2">
              {notice()}
            </div>
          </Show>
          <Show when={error()}>
            <div class="mb-5 text-[13px] text-rose-400 bg-danger-bg border border-rose-400/30 rounded-lg px-3 py-2">
              {error()}
            </div>
          </Show>

          {/* ------------------------------------------------ Preferences */}
          <Show when={page() === "preferences"}>
            <PageHeader
              title="Preferences"
              subtitle="Defaults for new sessions — and how the agent asks permission."
            />
            <div class="flex flex-col gap-8">
              <Section title="General">
                <Row title="Language" desc="The interface language.">
                  <Dropdown
                    value="en"
                    options={[{ value: "en", label: "English" }]}
                    onChange={() => undefined}
                  />
                </Row>
                <Row
                  title="Default reasoning effort"
                  desc="Sent with each run unless you change it in the composer."
                >
                  <Dropdown
                    value={s()?.effort ?? "auto"}
                    options={[
                      { value: "auto", label: "Auto" },
                      { value: "low", label: "Low" },
                      { value: "medium", label: "Medium" },
                      { value: "high", label: "High" },
                    ]}
                    onChange={(v) => void setSetting("ui.effort", v).catch(fail)}
                  />
                </Row>
                <Row
                  title="Follow-up behavior"
                  desc="What Enter does while a run is going. Ctrl+Enter switches to the other for one message."
                >
                  <Dropdown
                    value={followUp()}
                    options={[
                      { value: "steer", label: "Steer" },
                      { value: "queue", label: "Queue" },
                    ]}
                    onChange={(v) => {
                      setFollowUp(v);
                      setPref(PREF_KEYS.followUp, v);
                    }}
                  />
                </Row>
                <Row
                  title="Auto-accept permissions"
                  desc="In-workspace edits and normal commands run automatically. Installs, publishing and paths outside the workspace still ask; secret files are always refused. Turn this off for Strict mode, where everything asks."
                >
                  <Toggle
                    label="Auto-accept permissions"
                    checked={!(s()?.strictApprovals ?? false)}
                    onChange={(v) =>
                      void setSetting("safety.strictApprovals", String(!v))
                        .then(() => flash("Approval mode saved."))
                        .catch(fail)
                    }
                  />
                </Row>
                <Row
                  title="Auto-format edits"
                  desc="Run Prettier on files after the agent edits them."
                >
                  <Toggle
                    label="Auto-format edits"
                    checked={s()?.formattersAuto ?? true}
                    onChange={(v) => void setSetting("formatters.auto", String(v)).catch(fail)}
                  />
                </Row>
              </Section>

              <Section title="Direct endpoint">
                <Row
                  title="Endpoint"
                  desc="Used when no provider profile is active. Any OpenAI-compatible base URL, e.g. http://127.0.0.1:1234/v1 for LM Studio."
                  align="start"
                >
                  <div class="flex gap-2 w-[360px] max-w-full">
                    <input
                      class={`${inputCls} flex-1 min-w-0 font-mono`}
                      value={baseUrl()}
                      onInput={(e) => setBaseUrl(e.currentTarget.value)}
                      placeholder="http://127.0.0.1:1234/v1"
                    />
                    <button class={btnCls} disabled={testing()} onClick={() => void testConnection()}>
                      {testing() ? "Testing…" : "Save + test"}
                    </button>
                  </div>
                </Row>
                <Row title="Model" desc="The model id sent to the direct endpoint.">
                  <input
                    class={`${inputCls} w-[360px] max-w-full font-mono`}
                    value={model()}
                    onInput={(e) => setModel(e.currentTarget.value)}
                    onBlur={() =>
                      void setSetting("provider.model", model().trim())
                        .then(() => flash("Model saved."))
                        .catch(fail)
                    }
                    placeholder="model id"
                  />
                </Row>
                <Row
                  title="Session API key"
                  desc={
                    s()?.sessionApiKeySet
                      ? "A session key is set (entered here, kept only in memory of the server process)."
                      : s()?.apiKeySet
                        ? "A key is in effect from the environment or the active profile."
                        : "No key in effect. Local endpoints usually need none."
                  }
                  align="start"
                >
                  <div class="flex gap-2 w-[360px] max-w-full">
                    <input
                      class={`${inputCls} flex-1 min-w-0`}
                      type="password"
                      value={sessionKey()}
                      onInput={(e) => setSessionKey(e.currentTarget.value)}
                      placeholder="sk-…"
                    />
                    <button
                      class={btnCls}
                      onClick={() =>
                        void rpc("provider:setSessionApiKey", { apiKey: sessionKey().trim() || null })
                          .then(() => {
                            setSessionKey("");
                            props.onSettingsChanged();
                            flash("Session key updated.");
                          })
                          .catch(fail)
                      }
                    >
                      Set key
                    </button>
                  </div>
                </Row>
              </Section>
              <Show when={testResult()}>
                <p class="-mt-4 text-xs text-ink-400 font-mono leading-5">
                  Endpoint reports: {testResult()?.models.slice(0, 12).join(", ")}
                  {(testResult()?.models.length ?? 0) > 12 ? " …" : ""}
                </p>
              </Show>
            </div>
          </Show>

          {/* ------------------------------------------------ Appearance */}
          <Show when={page() === "appearance"}>
            <PageHeader
              title="Appearance"
              subtitle="How ForgeAgent looks. Fonts and accent apply to this window only."
            />
            <Section title="Appearance">
              <Row title="Color scheme" desc="Dark, light, or follow the system.">
                <Dropdown
                  value={s()?.theme ?? "dark"}
                  options={[
                    { value: "dark", label: "Dark" },
                    { value: "light", label: "Light" },
                    { value: "system", label: "System" },
                  ]}
                  onChange={(v) => void setSetting("ui.theme", v).catch(fail)}
                />
              </Row>
              <Row title="Accent" desc="The highlight colour for toggles, links and primary actions.">
                <Dropdown
                  value={accent()}
                  options={Object.entries(ACCENTS).map(([value, a]) => ({ value, label: a.label }))}
                  onChange={(v) => {
                    setAccent(v);
                    setPref(PREF_KEYS.accent, v);
                    applyClientPrefs();
                  }}
                />
              </Row>
              <Row
                title="UI font"
                desc="Font for the interface. Leave empty for the bundled Inter."
                align="start"
              >
                <input
                  class={`${inputCls} w-[260px] max-w-full`}
                  value={uiFont()}
                  placeholder="Inter"
                  onInput={(e) => {
                    setUiFont(e.currentTarget.value);
                    setPref(PREF_KEYS.uiFont, e.currentTarget.value || null);
                    applyClientPrefs();
                  }}
                />
              </Row>
              <Row
                title="Code font"
                desc="Font for code, paths and diffs. Leave empty for the bundled JetBrains Mono."
                align="start"
              >
                <input
                  class={`${inputCls} w-[260px] max-w-full font-mono`}
                  value={codeFont()}
                  placeholder="JetBrains Mono"
                  onInput={(e) => {
                    setCodeFont(e.currentTarget.value);
                    setPref(PREF_KEYS.codeFont, e.currentTarget.value || null);
                    applyClientPrefs();
                  }}
                />
              </Row>
            </Section>
          </Show>

          {/* ------------------------------------------------ Notifications */}
          <Show when={page() === "notifications"}>
            <PageHeader
              title="Notifications"
              subtitle="What ForgeAgent tells you about when you're looking elsewhere."
            />
            <div class="flex flex-col gap-4">
              <Section title="Desktop notifications">
                <Row
                  title="Notifications"
                  desc="Master switch — in-app toasts and system notifications for finished runs and pending approvals."
                >
                  <Toggle
                    label="Notifications"
                    checked={s()?.notificationsEnabled ?? true}
                    onChange={(v) => void setSetting("ui.notifications", String(v)).catch(fail)}
                  />
                </Row>
                <Row title="Agent complete" desc="When a run finishes while you're in another view.">
                  <Toggle
                    label="Agent complete"
                    checked={notifDone()}
                    onChange={(v) => {
                      setNotifDone(v);
                      setPref(PREF_KEYS.notifDone, v ? "on" : "off");
                    }}
                  />
                </Row>
                <Row title="Permissions" desc="When a run parks on an approval and waits for you.">
                  <Toggle
                    label="Permissions"
                    checked={notifApprovals()}
                    onChange={(v) => {
                      setNotifApprovals(v);
                      setPref(PREF_KEYS.notifApprovals, v ? "on" : "off");
                    }}
                  />
                </Row>
                <Row title="Errors" desc="When a run ends with an error instead of an answer.">
                  <Toggle
                    label="Errors"
                    checked={notifErrors()}
                    onChange={(v) => {
                      setNotifErrors(v);
                      setPref(PREF_KEYS.notifErrors, v ? "on" : "off");
                    }}
                  />
                </Row>
              </Section>
              <p class="text-xs leading-5 text-ink-600 px-1">
                The three categories mute the in-app toasts; system notifications follow the
                master switch.
              </p>
            </div>
          </Show>

          {/* ------------------------------------------------ Shortcuts */}
          <Show when={page() === "shortcuts"}>
            <PageHeader title="Shortcuts" subtitle="The keyboard controls the app actually listens to." />
            <Section title="Keyboard shortcuts">
              <Row title="Command palette">
                <span class="flex gap-1.5">
                  <Kbd>Ctrl+K</Kbd>
                  <Kbd>Ctrl+P</Kbd>
                </span>
              </Row>
              <Row title="Send message">
                <Kbd>Enter</Kbd>
              </Row>
              <Row title="New line in the composer">
                <Kbd>Shift+Enter</Kbd>
              </Row>
              <Row title="Switch follow-up between Steer and Queue" desc="While a run is going.">
                <Kbd>Ctrl+Enter</Kbd>
              </Row>
              <Row title="Approve a request" desc="When an approval card has focus.">
                <Kbd>Enter</Kbd>
              </Row>
              <Row title="Deny a request / close menus">
                <Kbd>Esc</Kbd>
              </Row>
              <Row title="Slash commands" desc="Type in the composer to run a command.">
                <Kbd>/</Kbd>
              </Row>
              <Row title="Attach a workspace file" desc="Type in the composer to mention a file.">
                <Kbd>@</Kbd>
              </Row>
            </Section>
          </Show>

          {/* ------------------------------------------------ Projects */}
          <Show when={page() === "projects"}>
            <PageHeader
              title="Projects"
              subtitle="Workspaces you've opened, and the sessions stored on this machine."
            />
            <div class="flex flex-col gap-8">
              <Section title="Projects">
                <For each={recents()}>
                  {(r) => (
                    <div class="settings-row">
                      <Avatar name={r.name} size={20} />
                      <div class="settings-row-copy">
                        <div class="settings-row-title">{r.name}</div>
                        <div class="settings-row-desc font-mono !text-xs truncate">{r.root}</div>
                      </div>
                      <div class="settings-row-control">
                        <Show
                          when={currentWs()?.root !== r.root}
                          fallback={<span class="text-xs text-ink-600">Current</span>}
                        >
                          <button class={btnCls} onClick={() => void props.onOpenProject?.(r.root).catch(fail)}>
                            Open
                          </button>
                        </Show>
                      </div>
                    </div>
                  )}
                </For>
                <Show when={recents().length === 0}>
                  <div class="settings-row">
                    <div class="settings-row-desc">No projects opened yet.</div>
                  </div>
                </Show>
              </Section>

              <Section title="Sessions">
                <For each={sessions()}>
                  {(sess) => (
                    <div class="settings-row">
                      <div class="settings-row-copy">
                        <div class="settings-row-title truncate">{sess.title ?? "Untitled session"}</div>
                        <div class="settings-row-desc font-mono !text-xs truncate">
                          {sess.workspaceRoot ?? "(no workspace)"} ·{" "}
                          {new Date(sess.createdAt).toLocaleString()}
                        </div>
                      </div>
                      <div class="settings-row-control">
                        <Show when={sess.hasMessages}>
                          <button class={btnCls} onClick={() => void props.onResume(sess.id).catch(fail)}>
                            Resume
                          </button>
                        </Show>
                      </div>
                    </div>
                  )}
                </For>
                <Show when={sessions().length === 0}>
                  <div class="settings-row">
                    <div class="settings-row-desc">No sessions stored.</div>
                  </div>
                </Show>
              </Section>
              <div>
                <button
                  class="h-8 px-3 rounded-lg bg-rose-400/15 hover:bg-rose-400/25 text-rose-400 text-[13px] transition-colors"
                  onClick={() => void clearHistory()}
                >
                  Clear all history
                </button>
              </div>
            </div>
          </Show>

          {/* ------------------------------------------------ Worktrees */}
          <Show when={page() === "worktrees"}>
            <PageHeader
              title="Worktrees"
              subtitle="Isolated copies of a project, on their own git branch."
            />
            <div class="flex flex-col gap-8">
              <Section title="Worktrees">
                <Row
                  title="Create a worktree copy"
                  desc={
                    currentWs()
                      ? "Creates a sibling folder named <project>-wt-<branch> on a new branch forge/<branch> and opens it. The current workspace is untouched."
                      : "Open a workspace first — a worktree is a copy of the open project."
                  }
                >
                  <button class={btnCls} disabled={!currentWs()} onClick={() => void doWorktree()}>
                    Create copy
                  </button>
                </Row>
              </Section>
              <Section title="Existing worktrees">
                <For each={worktreeRecents()}>
                  {(r) => (
                    <div class="settings-row">
                      <Avatar name={r.name} size={20} />
                      <div class="settings-row-copy">
                        <div class="settings-row-title">{r.name}</div>
                        <div class="settings-row-desc font-mono !text-xs truncate">{r.root}</div>
                      </div>
                      <div class="settings-row-control">
                        <button class={btnCls} onClick={() => void props.onOpenProject?.(r.root).catch(fail)}>
                          Open
                        </button>
                      </div>
                    </div>
                  )}
                </For>
                <Show when={worktreeRecents().length === 0}>
                  <div class="settings-row">
                    <div class="settings-row-desc">
                      No worktree copies yet — they're ordinary folders next to the project and
                      appear here once created.
                    </div>
                  </div>
                </Show>
              </Section>
            </div>
          </Show>

          {/* ------------------------------------------------ Providers */}
          <Show when={page() === "providers"}>
            <PageHeader
              title="Providers"
              subtitle="Connect a model provider once — its API key is saved in the local database, used automatically for scans and chats, and never shown again."
              action={
                <button class={primaryCls} onClick={openConnectList}>
                  + Add provider
                </button>
              }
            />
            <div class="flex flex-col gap-8">
              <Section title="Connected providers">
                <For each={s()?.profiles ?? []}>
                  {(p) => (
                    <div class="border-b-[0.5px] border-line last:border-b-0">
                      <div class="flex items-center gap-3 py-4">
                        <Avatar name={p.name} size={22} />
                        <div class="min-w-0 flex-1">
                          <div class="flex items-center gap-2">
                            <span class="text-[13px] font-medium truncate">{p.name}</span>
                            <span class={chipCls + " " + authChip(p).cls}>{authChip(p).label}</span>
                            <Show when={s()?.activeProfileId === p.id}>
                              <span class={`${chipCls} bg-ember-500 text-white`}>Active</span>
                            </Show>
                          </div>
                          <div class="text-xs text-ink-400 font-mono truncate mt-0.5">
                            {p.baseUrl} · {p.models.length} model(s)
                            {p.scannedAt ? ` · scanned ${new Date(p.scannedAt).toLocaleDateString()}` : ""}
                          </div>
                        </div>
                        <Show when={s()?.activeProfileId === p.id && s()?.model}>
                          <span class="text-xs text-ink-600 truncate max-w-[140px]">{s()?.model}</span>
                        </Show>
                        <MenuButton
                          align="right"
                          menuClass="min-w-[200px]"
                          trigger={() => (
                            <span class="flex p-1.5 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors">
                              <Icon name="dots" size={15} />
                            </span>
                          )}
                        >
                          {(close) => (
                            <div class="flex flex-col">
                              <button
                                class="fa-menu-item"
                                onClick={() => {
                                  close();
                                  void activate(p);
                                }}
                              >
                                Set active
                              </button>
                              <button
                                class="fa-menu-item"
                                disabled={scanning() === p.id}
                                onClick={() => {
                                  close();
                                  void rescan(p);
                                }}
                              >
                                {scanning() === p.id ? "Scanning…" : "Rescan models"}
                              </button>
                              <button
                                class="fa-menu-item"
                                onClick={() => {
                                  close();
                                  setKeyFormFor(keyFormFor() === p.id ? null : p.id);
                                }}
                              >
                                {p.hasApiKey ? "Replace API key…" : "Add API key…"}
                              </button>
                              <Show when={p.hasApiKey}>
                                <button
                                  class="fa-menu-item"
                                  onClick={() => {
                                    close();
                                    void removeProfileKey(p);
                                  }}
                                >
                                  Remove API key
                                </button>
                              </Show>
                              <div class="border-t border-line my-1.5" />
                              <button
                                class="fa-menu-item !text-rose-400"
                                onClick={() => {
                                  close();
                                  void deleteProfile(p);
                                }}
                              >
                                Delete provider
                              </button>
                            </div>
                          )}
                        </MenuButton>
                      </div>
                      <Show when={keyFormFor() === p.id}>
                        <div class="flex items-center gap-2 pb-4 pl-[34px]">
                          <input
                            class={`${inputCls} flex-1 min-w-0`}
                            type="password"
                            placeholder={p.hasApiKey ? "Replace API key…" : "Paste API key…"}
                            value={keyDrafts()[p.id] ?? ""}
                            onInput={(e) =>
                              setKeyDrafts((d) => ({ ...d, [p.id]: e.currentTarget.value }))
                            }
                          />
                          <button
                            class={primaryCls}
                            disabled={!(keyDrafts()[p.id] ?? "").trim()}
                            onClick={() => void saveProfileKey(p)}
                          >
                            Save key
                          </button>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
                <Show when={(s()?.profiles.length ?? 0) === 0}>
                  <div class="py-4 text-[13px] text-ink-400">
                    No providers connected yet — add one from the catalog below.
                  </div>
                </Show>
              </Section>

              <Section title="Popular providers">
                <For each={popularPresets()}>
                  {(p) => (
                    <div class="flex items-center gap-3 py-3.5 border-b-[0.5px] border-line last:border-b-0">
                      <Avatar name={p.name} size={22} />
                      <div class="min-w-0 flex-1">
                        <div class="text-[13px] font-medium">{p.name}</div>
                        <div class="text-xs text-ink-400 truncate mt-0.5">
                          {p.note ?? p.baseUrl}
                        </div>
                      </div>
                      <button class={btnCls} onClick={() => openConnectForm(p, false)}>
                        + Connect
                      </button>
                    </div>
                  )}
                </For>
                <Show when={popularPresets().length === 0 && otherPresets().length === 0}>
                  <div class="py-4 text-[13px] text-ink-400">
                    The whole catalog is already connected.
                  </div>
                </Show>
              </Section>
              <Show when={otherPresets().length > 0}>
                <div class="-mt-4">
                  <button
                    class="text-[13px] text-ember-400 hover:text-ember-300 transition-colors"
                    onClick={() => setPopularExpanded(!popularExpanded())}
                  >
                    {popularExpanded() ? "Show fewer providers" : "Show more providers"}
                  </button>
                  <Show when={popularExpanded()}>
                    <div class="settings-list mt-3">
                      <For each={otherPresets()}>
                        {(p) => (
                          <div class="flex items-center gap-3 py-3.5 border-b-[0.5px] border-line last:border-b-0">
                            <Avatar name={p.name} size={22} />
                            <div class="min-w-0 flex-1">
                              <div class="text-[13px] font-medium">{p.name}</div>
                              <div class="text-xs text-ink-400 truncate mt-0.5">
                                {p.note ?? p.baseUrl}
                              </div>
                            </div>
                            <button class={btnCls} onClick={() => openConnectForm(p, false)}>
                              + Connect
                            </button>
                          </div>
                        )}
                      </For>
                    </div>
                  </Show>
                </div>
              </Show>
            </div>
          </Show>

          {/* ------------------------------------------------ Models */}
          <Show when={page() === "models"}>
            <PageHeader
              title="Models"
              subtitle="Scans list every model the endpoint reports (up to 1000). Only enabled models appear in the composer's model picker."
            />
            <Show
              when={modelsProfile()}
              fallback={<p class="text-[13px] text-ink-400">Add a provider first — its scanned models will appear here.</p>}
            >
              {(p) => (
                <div class="flex flex-col gap-8">
                  <Section title="Provider">
                    <Row title="Profile" desc={`${p().models.filter((m) => m.enabled).length} of ${p().models.length} models enabled.`}>
                      <Dropdown
                        value={p().id}
                        options={(s()?.profiles ?? []).map((prof) => ({ value: prof.id, label: prof.name }))}
                        onChange={(v) => setModelsProfileId(v)}
                      />
                    </Row>
                    <Row title="Bulk toggle">
                      <span class="flex gap-2">
                        <button class={btnCls} onClick={() => void setAllModels(p(), true)}>
                          Enable all
                        </button>
                        <button class={btnCls} onClick={() => void setAllModels(p(), false)}>
                          Disable all
                        </button>
                      </span>
                    </Row>
                  </Section>
                  <Section title="Models">
                    <div class="max-h-[52vh] overflow-y-auto -mx-5 px-5">
                      <For each={p().models}>
                        {(m) => (
                          <div class="flex items-center gap-3 py-2.5 border-b-[0.5px] border-line last:border-b-0">
                            <span class="font-mono text-xs flex-1 truncate">{m.id}</span>
                            <Toggle
                              label={`Enable ${m.id}`}
                              checked={m.enabled}
                              onChange={(v) => void toggleModel(p(), m.id, v)}
                            />
                          </div>
                        )}
                      </For>
                      <Show when={p().models.length === 0}>
                        <div class="py-4 text-[13px] text-ink-400">
                          No models scanned yet — rescan from the Providers page.
                        </div>
                      </Show>
                    </div>
                  </Section>
                </div>
              )}
            </Show>
          </Show>

          {/* ------------------------------------------------ Extensions */}
          <Show when={page() === "extensions"}>
            <PageHeader
              title="Extensions"
              subtitle="MCP servers, skills and slash commands that extend what the agent can do."
            />
            <div class="flex gap-1 mb-6">
              {(
                [
                  ["mcps", "MCPs"],
                  ["plugins", "Plugins"],
                  ["skills", "Skills"],
                  ["commands", "Commands"],
                ] as const
              ).map(([id, label]) => (
                <button
                  class={`h-8 px-3.5 rounded-lg text-[13px] transition-colors ${
                    extTab() === id ? "bg-ink-800 font-medium text-ink-100" : "text-ink-400 hover:bg-ink-800/60"
                  }`}
                  onClick={() => setExtTab(id)}
                >
                  {label}
                </button>
              ))}
            </div>

            <Show when={extTab() === "mcps"}>
              <div class="flex items-center mb-3">
                <span class="text-[13px] text-ink-400 flex-1">Available to all projects</span>
                <button
                  class={btnCls}
                  onClick={() =>
                    void rpc("mcp:restart")
                      .then(() => {
                        void loadMcpStatus();
                        flash("MCP servers restarting.");
                      })
                      .catch(fail)
                  }
                >
                  Restart servers
                </button>
              </div>
              <div class="settings-list mb-8">
                <For each={s()?.mcpServers ?? []}>
                  {(srv) => {
                    const st = () => mcpStatus().find((x) => x.name === srv.name);
                    return (
                      <div class="py-3.5 border-b-[0.5px] border-line last:border-b-0">
                        <div class="flex items-center gap-2.5">
                          <span
                            class={`w-2 h-2 rounded-full shrink-0 ${
                              st()?.state === "ready"
                                ? "bg-mint-400"
                                : st()?.state === "failed"
                                  ? "bg-rose-400"
                                  : st()?.state === "starting"
                                    ? "bg-gold-400 pulse-dot"
                                    : "bg-ink-600"
                            }`}
                          />
                          <span class="font-medium text-[13px]">{srv.name}</span>
                          <span class="text-xs text-ink-600">{srv.transport}</span>
                          <span class="text-xs font-mono text-ink-400 truncate flex-1">
                            {srv.transport === "stdio" ? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}` : srv.url}
                          </span>
                          <span class="text-xs text-ink-400">Trusted</span>
                          <Toggle
                            label={`Trust ${srv.name}`}
                            checked={srv.trusted}
                            onChange={(v) =>
                              void saveMcpServers(
                                (s()?.mcpServers ?? []).map((x) =>
                                  x.name === srv.name ? { ...x, trusted: v } : x,
                                ),
                              ).catch(fail)
                            }
                          />
                          <button
                            class="p-1.5 rounded-md text-rose-400 hover:bg-rose-400/10 transition-colors"
                            title={`Remove ${srv.name}`}
                            onClick={() =>
                              void saveMcpServers(
                                (s()?.mcpServers ?? []).filter((x) => x.name !== srv.name),
                              ).catch(fail)
                            }
                          >
                            <Icon name="trash" size={14} />
                          </button>
                        </div>
                        <Show when={st()?.error}>
                          <div class="text-xs text-rose-400 mt-1.5 pl-[18px]">{st()?.error}</div>
                        </Show>
                        <Show when={(st()?.tools.length ?? 0) > 0}>
                          <div class="text-xs text-ink-400 mt-1.5 pl-[18px]">
                            Tools: {st()?.tools.map((t) => t.name).join(", ")}
                          </div>
                        </Show>
                      </div>
                    );
                  }}
                </For>
                <Show when={(s()?.mcpServers.length ?? 0) === 0}>
                  <div class="py-4 text-[13px] text-ink-400">No MCP servers configured.</div>
                </Show>
              </div>
              <p class="text-[13px] text-ink-400 leading-5 mb-4 max-w-[560px]">
                A <b class="text-ink-200">Trusted</b> server's tool calls run without asking;
                untrusted ones go through the normal approval policy.
              </p>
              <Section title="Add a server">
                <div class="py-4 flex flex-col gap-2.5">
                  <div class="grid grid-cols-2 gap-2.5">
                    <input
                      class={inputCls}
                      placeholder="Name"
                      value={mcpForm().name}
                      onInput={(e) => setMcpForm((f) => ({ ...f, name: e.currentTarget.value }))}
                    />
                    <select
                      class={`${inputCls} cursor-pointer`}
                      value={mcpForm().transport}
                      onChange={(e) =>
                        setMcpForm((f) => ({ ...f, transport: e.currentTarget.value as "stdio" | "http" }))
                      }
                    >
                      <option value="stdio">stdio (local command)</option>
                      <option value="http">HTTP (streamable)</option>
                    </select>
                  </div>
                  <Show when={mcpForm().transport === "stdio"}>
                    <div class="grid grid-cols-2 gap-2.5">
                      <input
                        class={inputCls}
                        placeholder="Command (e.g. npx)"
                        value={mcpForm().command}
                        onInput={(e) => setMcpForm((f) => ({ ...f, command: e.currentTarget.value }))}
                      />
                      <input
                        class={inputCls}
                        placeholder="Args (space-separated)"
                        value={mcpForm().args}
                        onInput={(e) => setMcpForm((f) => ({ ...f, args: e.currentTarget.value }))}
                      />
                    </div>
                  </Show>
                  <Show when={mcpForm().transport === "http"}>
                    <input
                      class={inputCls}
                      placeholder="https://…/mcp"
                      value={mcpForm().url}
                      onInput={(e) => setMcpForm((f) => ({ ...f, url: e.currentTarget.value }))}
                    />
                  </Show>
                  <div class="flex items-center gap-3 pt-1">
                    <span class="text-[13px] flex-1">Trusted (auto-approve its tools)</span>
                    <Toggle
                      label="Trusted"
                      checked={mcpForm().trusted}
                      onChange={(v) => setMcpForm((f) => ({ ...f, trusted: v }))}
                    />
                    <button class={primaryCls} disabled={!mcpForm().name.trim()} onClick={() => void addMcpServer()}>
                      Add server
                    </button>
                  </div>
                </div>
              </Section>
            </Show>

            <Show when={extTab() === "plugins"}>
              <div class="settings-list">
                <div class="py-5 text-[13px] leading-5 text-ink-400">
                  ForgeAgent has no plugin system yet. The extension points today are MCP servers
                  and skills — see the other tabs.
                </div>
              </div>
            </Show>

            <Show when={extTab() === "skills"}>
              <p class="text-[13px] text-ink-400 leading-5 mb-4 max-w-[560px]">
                Built-in playbooks the agent can load with the load_skill tool. Disabled skills are
                hidden from the agent entirely. Click a skill to read it.
              </p>
              <div class="settings-list">
                <For each={skills()}>
                  {(sk) => (
                    <div class="py-3 border-b-[0.5px] border-line last:border-b-0">
                      <div class="flex items-center gap-3">
                        <button
                          class="font-mono text-[13px] font-medium hover:text-ember-300 transition-colors"
                          onClick={() => setOpenSkill(openSkill() === sk.name ? null : sk.name)}
                        >
                          {sk.name}
                        </button>
                        <span class="text-xs text-ink-400 truncate flex-1">{sk.description}</span>
                        <Toggle
                          label={`Enable ${sk.name}`}
                          checked={sk.enabled}
                          onChange={(v) => void toggleSkill(sk, v)}
                        />
                      </div>
                      <Show when={openSkill() === sk.name}>
                        <pre class="mt-3 text-xs leading-5 text-ink-300 whitespace-pre-wrap max-h-64 overflow-y-auto">
                          {sk.body}
                        </pre>
                      </Show>
                    </div>
                  )}
                </For>
                <Show when={skills().length === 0}>
                  <div class="py-4 text-[13px] text-ink-400">No skills found.</div>
                </Show>
              </div>
            </Show>

            <Show when={extTab() === "commands"}>
              <p class="text-[13px] text-ink-400 leading-5 mb-4 max-w-[560px]">
                Type <span class="font-mono">/</span> in the composer. Custom commands live as
                Markdown files in the workspace's <span class="font-mono">.forge/commands/</span>{" "}
                folder or your global commands folder;{" "}
                <span class="font-mono">$ARGUMENTS</span> is replaced by what you type after the
                command.
              </p>
              <div class="settings-list">
                <For each={commands()}>
                  {(c) => (
                    <div class="py-3 border-b-[0.5px] border-line last:border-b-0">
                      <div class="flex items-center gap-2">
                        <span class="font-mono text-[13px] font-medium">/{c.name}</span>
                        <span class="text-[10px] uppercase tracking-wide text-ink-600">{c.source}</span>
                      </div>
                      <div class="text-[13px] text-ink-400 mt-0.5">{c.description}</div>
                    </div>
                  )}
                </For>
                <Show when={commands().length === 0}>
                  <div class="py-4 text-[13px] text-ink-400">No commands found.</div>
                </Show>
              </div>
            </Show>
          </Show>

          {/* ------------------------------------------------ Server */}
          <Show when={page() === "server"}>
            <PageHeader
              title="Server"
              subtitle="The ForgeAgent core server running on this machine — the desktop shell, the CLI and this window all talk to the same server."
            />
            <Section title="Connection">
              <div class="settings-row">
                <span class="w-2 h-2 rounded-full bg-mint-400 shrink-0" />
                <div class="settings-row-copy">
                  <div class="settings-row-title">Local Server</div>
                  <div class="settings-row-desc font-mono !text-xs">{window.location.origin}</div>
                </div>
                <div class="settings-row-control">
                  <span class="text-xs text-mint-400">Connected</span>
                </div>
              </div>
              <Show when={props.appInfo}>
                <Row title="Database" desc="Sessions, audit log and settings live here.">
                  <span class="font-mono text-xs text-ink-300 max-w-[380px] truncate">
                    {props.appInfo?.dbPath}
                  </span>
                </Row>
                <Show when={props.appInfo?.skillsDir}>
                  <Row title="Skills directory">
                    <span class="font-mono text-xs text-ink-300 max-w-[380px] truncate">
                      {props.appInfo?.skillsDir}
                    </span>
                  </Row>
                </Show>
                <Row title="Platform">
                  <span class="text-[13px] text-ink-300">{props.appInfo?.platform}</span>
                </Row>
              </Show>
            </Section>
          </Show>

          {/* ------------------------------------------------ About */}
          <Show when={page() === "about"}>
            <div class="flex flex-col items-center text-center pt-8">
              <Logo size={56} />
              <h2 class="text-2xl font-semibold mt-4">ForgeAgent</h2>
              <Show when={props.appInfo}>
                <p class="text-[13px] text-ink-400 mt-1">Version {props.appInfo?.version}</p>
              </Show>
              <p class="text-[13px] leading-5 text-ink-400 mt-5 max-w-[440px]">
                A local-first AI coding agent for your own machine. It plans, edits, runs commands
                and calls tools under an approval policy you control — your code never leaves this
                machine except to the model endpoint you choose.
              </p>
              <div class="mt-7 flex flex-col gap-1.5 text-[13px] text-ink-400">
                <span>Built with Bun, Hono, SolidJS and Tauri.</span>
                <span>
                  Interface design adapted from the OpenCode desktop app (MIT License) — see
                  THIRD-PARTY-NOTICES.md in the repository.
                </span>
                <span class="text-ink-600 mt-2">© 2026 ForgeAgent</span>
              </div>
            </div>
          </Show>
        </div>
      </main>

      {/* ------------------------------------------------ Connect modal */}
      <Show when={connectOpen()}>
        <div
          class="fixed inset-0 z-50 bg-ink-950/70 flex items-start justify-center pt-[9vh]"
          onClick={() => setConnectOpen(false)}
        >
          <div
            class="fa-menu w-[560px] max-w-[94vw] !p-0 overflow-hidden max-h-[82vh] flex flex-col"
            onClick={(e) => e.stopPropagation()}
          >
            <div class="flex items-center gap-2 px-5 pt-4 pb-3">
              <h3 class="font-semibold flex-1">
                {connectView() === "list"
                  ? "Connect provider"
                  : `Connect ${connectCustom() ? "custom provider" : (connectPreset()?.name ?? "provider")}`}
              </h3>
              <button
                class="p-1 rounded-md text-ink-400 hover:bg-ink-800 hover:text-ink-100"
                onClick={() => setConnectOpen(false)}
              >
                <Icon name="x" size={15} />
              </button>
            </div>

            <Show when={connectView() === "list"}>
              <div class="px-5 pb-3">
                <div class="relative">
                  <span class="absolute left-2.5 top-1/2 -translate-y-1/2 text-ink-600 pointer-events-none">
                    <Icon name="search" size={14} />
                  </span>
                  <input
                    class="w-full h-9 rounded-lg bg-ink-950/60 border border-line pl-8 pr-3 text-[13px] outline-none focus:border-line-strong placeholder:text-ink-600"
                    placeholder="Search providers"
                    value={connectSearch()}
                    onInput={(e) => setConnectSearch(e.currentTarget.value)}
                  />
                </div>
              </div>
              <div class="overflow-y-auto pb-3">
                <Show when={popularPresets().some(connectMatches)}>
                  <div class="px-5 pt-1 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-600">
                    Popular
                  </div>
                  <For each={popularPresets().filter(connectMatches)}>
                    {(p) => (
                      <button
                        class="w-full flex items-center gap-3 px-5 py-2.5 hover:bg-ink-800/60 text-left"
                        onClick={() => openConnectForm(p, false)}
                      >
                        <Avatar name={p.name} size={22} />
                        <span class="min-w-0 flex-1">
                          <span class="block text-[13px] font-medium">{p.name}</span>
                          <span class="block text-xs text-ink-400 truncate">{p.note ?? p.baseUrl}</span>
                        </span>
                        <span class={`${chipCls} bg-ink-800 text-ink-300`}>Recommended</span>
                      </button>
                    )}
                  </For>
                </Show>
                <div class="px-5 pt-3 pb-1 text-[11px] font-medium uppercase tracking-wide text-ink-600">
                  Other
                </div>
                <button
                  class="w-full flex items-center gap-3 px-5 py-2.5 hover:bg-ink-800/60 text-left"
                  onClick={() => openConnectForm(null, true)}
                >
                  <span class="w-[22px] h-[22px] rounded flex items-center justify-center bg-ink-800 text-ink-300 shrink-0">
                    <Icon name="plus" size={13} />
                  </span>
                  <span class="min-w-0 flex-1">
                    <span class="block text-[13px] font-medium">Custom OpenAI-compatible provider</span>
                    <span class="block text-xs text-ink-400 truncate">
                      Any endpoint that speaks the OpenAI API
                    </span>
                  </span>
                  <span class={`${chipCls} bg-ink-800 text-ink-300`}>Custom</span>
                </button>
                <For each={otherPresets().filter(connectMatches)}>
                  {(p) => (
                    <button
                      class="w-full flex items-center gap-3 px-5 py-2.5 hover:bg-ink-800/60 text-left"
                      onClick={() => openConnectForm(p, false)}
                    >
                      <Avatar name={p.name} size={22} />
                      <span class="min-w-0 flex-1">
                        <span class="block text-[13px] font-medium">{p.name}</span>
                        <span class="block text-xs text-ink-400 truncate">{p.note ?? p.baseUrl}</span>
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>

            <Show when={connectView() === "form"}>
              <div class="px-5 pb-5 flex flex-col gap-3 overflow-y-auto">
                <label class="block">
                  <span class="block text-[13px] font-medium mb-1.5">Name</span>
                  <input
                    class={`${inputCls} w-full`}
                    value={formName()}
                    onInput={(e) => setFormName(e.currentTarget.value)}
                    placeholder="Provider name"
                  />
                </label>
                <label class="block">
                  <span class="block text-[13px] font-medium mb-1.5">Base URL</span>
                  <input
                    class={`${inputCls} w-full font-mono`}
                    value={formUrl()}
                    onInput={(e) => setFormUrl(e.currentTarget.value)}
                    placeholder="https://…/v1"
                  />
                </label>
                <Show
                  when={connectCustom() || (connectPreset()?.requiresKey ?? true)}
                  fallback={
                    <p class="text-[13px] text-ink-400">This provider needs no API key.</p>
                  }
                >
                  <label class="block">
                    <span class="block text-[13px] font-medium mb-1.5">API key</span>
                    <input
                      class={`${inputCls} w-full`}
                      type="password"
                      value={formKey()}
                      onInput={(e) => setFormKey(e.currentTarget.value)}
                      placeholder="sk-…"
                    />
                    <span class="block text-xs text-ink-400 mt-1.5 leading-4">
                      Saved once in the local database and used automatically — it is never shown
                      again.
                    </span>
                  </label>
                </Show>
                <div class="flex gap-2 justify-end pt-1">
                  <button class={btnCls} onClick={() => setConnectView("list")}>
                    Back
                  </button>
                  <button
                    class={primaryCls}
                    disabled={connectBusy() || !formUrl().trim()}
                    onClick={() => void submitConnect()}
                  >
                    {connectBusy() ? "Adding…" : "Add provider"}
                  </button>
                </div>
              </div>
            </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}
