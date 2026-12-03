import { createMemo, createSignal, For, onMount, Show } from "solid-js";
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
  ScanProfileData,
  SettingsView,
} from "../../src/service/api-types";
import { Logo } from "./App";

type Page = "general" | "providers" | "models" | "skills" | "mcp" | "commands" | "safety" | "sessions";

const PAGES: { id: Page; label: string }[] = [
  { id: "general", label: "General" },
  { id: "providers", label: "Providers" },
  { id: "models", label: "Models" },
  { id: "skills", label: "Skills" },
  { id: "mcp", label: "MCP servers" },
  { id: "commands", label: "Commands" },
  { id: "safety", label: "Safety" },
  { id: "sessions", label: "Sessions" },
];

function Field(props: { label: string; hint?: string; children: unknown }) {
  return (
    <label class="block mb-4">
      <span class="block text-sm font-medium mb-1">{props.label}</span>
      <Show when={props.hint}>
        <span class="block text-xs text-ink-400 mb-1.5">{props.hint}</span>
      </Show>
      {props.children as never}
    </label>
  );
}

const inputCls =
  "w-full bg-ink-900 border border-ink-700 rounded-lg px-3 py-2 text-sm outline-none focus:border-ember-500";
const btnCls = "px-3 py-2 rounded-lg bg-ink-800 hover:bg-ink-700 text-sm";
const primaryCls =
  "px-3 py-2 rounded-lg bg-ember-500 hover:bg-ember-600 text-ink-950 text-sm font-medium disabled:opacity-40";

export default function Settings(props: {
  settings: () => SettingsView | null;
  appInfo: AppInfo | null;
  onBack: () => void;
  onSettingsChanged: () => void;
  onResume: (sessionId: string) => Promise<void>;
}) {
  const [page, setPage] = createSignal<Page>("general");
  const [notice, setNotice] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);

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

  // ---- General -------------------------------------------------------------
  const [baseUrl, setBaseUrl] = createSignal("");
  const [model, setModel] = createSignal("");
  const [sessionKey, setSessionKey] = createSignal("");
  const [testResult, setTestResult] = createSignal<ModelListData | null>(null);
  const [testing, setTesting] = createSignal(false);

  // ---- Providers -------------------------------------------------------------
  const [presets, setPresets] = createSignal<IpcProviderPreset[]>([]);
  const [presetFilter, setPresetFilter] = createSignal("");
  const [keyDrafts, setKeyDrafts] = createSignal<Record<string, string>>({});
  const [scanning, setScanning] = createSignal<string | null>(null);
  const [customName, setCustomName] = createSignal("");
  const [customUrl, setCustomUrl] = createSignal("");

  // ---- Models ----------------------------------------------------------------
  const [modelsProfileId, setModelsProfileId] = createSignal<string | null>(null);

  // ---- Skills / MCP / Commands / Sessions ------------------------------------
  const [skills, setSkills] = createSignal<IpcSkillInfo[]>([]);
  const [mcpStatus, setMcpStatus] = createSignal<IpcMcpServerStatus[]>([]);
  const [commands, setCommands] = createSignal<IpcSlashCommand[]>([]);
  const [sessions, setSessions] = createSignal<IpcSessionInfo[]>([]);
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

  const addFromPreset = async (preset: IpcProviderPreset) => {
    const s = props.settings();
    if (!s) return;
    if (s.profiles.some((p) => p.presetId === preset.id)) {
      flash(`${preset.name} is already added.`);
      return;
    }
    const profile: ProviderProfile = {
      id: `p_${Date.now().toString(36)}`,
      name: preset.name,
      baseUrl: preset.baseUrl,
      models: [],
      scannedAt: null,
      presetId: preset.id,
    };
    const profiles = [...s.profiles, profile];
    try {
      await saveProfiles(profiles);
      flash(`${preset.name} added — scanning for models…`);
      await scanInto(profile, profiles);
    } catch (err) {
      fail(err);
    }
  };

  const addCustom = async () => {
    const s = props.settings();
    if (!s || !customUrl().trim()) return;
    const profile: ProviderProfile = {
      id: `p_${Date.now().toString(36)}`,
      name: customName().trim() || customUrl().trim(),
      baseUrl: customUrl().trim(),
      models: [],
      scannedAt: null,
    };
    const profiles = [...s.profiles, profile];
    try {
      await saveProfiles(profiles);
      setCustomName("");
      setCustomUrl("");
      await scanInto(profile, profiles);
    } catch (err) {
      fail(err);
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

  const s = () => props.settings();

  return (
    <div class="h-full flex">
      {/* Nav */}
      <aside class="w-56 shrink-0 border-r border-ink-800 flex flex-col p-3 gap-1">
        <button class="flex items-center gap-2 px-2 py-2 mb-2 text-left" onClick={props.onBack}>
          <Logo size={22} />
          <span class="font-semibold">Settings</span>
        </button>
        <For each={PAGES}>
          {(p) => (
            <button
              class={`text-left px-3 py-2 rounded-lg text-sm ${
                page() === p.id ? "bg-ink-800 font-medium" : "hover:bg-ink-850 text-ink-300"
              }`}
              onClick={() => setPage(p.id)}
            >
              {p.label}
            </button>
          )}
        </For>
        <div class="flex-1" />
        <button class={btnCls} onClick={props.onBack}>
          ← Back
        </button>
      </aside>

      {/* Page body */}
      <main class="flex-1 overflow-y-auto p-6">
        <div class="max-w-2xl">
          <Show when={notice()}>
            <div class="mb-4 text-sm text-mint-400 bg-mint-400/10 border border-mint-400/30 rounded-lg px-3 py-2">
              {notice()}
            </div>
          </Show>
          <Show when={error()}>
            <div class="mb-4 text-sm text-rose-400 bg-rose-400/10 border border-rose-400/30 rounded-lg px-3 py-2">
              {error()}
            </div>
          </Show>

          <Show when={page() === "general"}>
            <h1 class="text-xl font-semibold mb-4">General</h1>
            <Show when={props.appInfo}>
              <div class="text-sm text-ink-400 mb-6 flex flex-col gap-1">
                <span>ForgeAgent v{props.appInfo?.version} · {props.appInfo?.platform}</span>
                <span class="font-mono text-xs">Database: {props.appInfo?.dbPath}</span>
                <Show when={props.appInfo?.skillsDir}>
                  <span class="font-mono text-xs">Skills: {props.appInfo?.skillsDir}</span>
                </Show>
              </div>
            </Show>
            <Field label="Direct endpoint (no profile)" hint="Used when no provider profile is active. Any OpenAI-compatible base URL, e.g. http://127.0.0.1:1234/v1 for LM Studio.">
              <div class="flex gap-2">
                <input class={inputCls} value={baseUrl()} onInput={(e) => setBaseUrl(e.currentTarget.value)} placeholder="http://127.0.0.1:1234/v1" />
                <button class={btnCls} disabled={testing()} onClick={() => void testConnection()}>
                  {testing() ? "Testing…" : "Save + test"}
                </button>
              </div>
            </Field>
            <Show when={testResult()}>
              <div class="text-xs text-ink-400 mb-4 font-mono">
                {testResult()?.models.slice(0, 12).join(", ")}
                {(testResult()?.models.length ?? 0) > 12 ? " …" : ""}
              </div>
            </Show>
            <Field label="Model">
              <input
                class={inputCls}
                value={model()}
                onInput={(e) => setModel(e.currentTarget.value)}
                onBlur={() => void setSetting("provider.model", model().trim()).then(() => flash("Model saved.")).catch(fail)}
                placeholder="model id"
              />
            </Field>
            <Field
              label="Session API key"
              hint={
                s()?.sessionApiKeySet
                  ? "A session key is set (entered here, kept only in memory of the server process)."
                  : s()?.apiKeySet
                    ? "A key is in effect from the environment or the active profile."
                    : "No key in effect. Local endpoints usually need none."
              }
            >
              <div class="flex gap-2">
                <input
                  class={inputCls}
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
            </Field>
            <Field label="Theme">
              <select
                class={inputCls}
                value={s()?.theme ?? "dark"}
                onChange={(e) => void setSetting("ui.theme", e.currentTarget.value).catch(fail)}
              >
                <option value="dark">Dark</option>
                <option value="light">Light</option>
                <option value="system">System</option>
              </select>
            </Field>
            <Field label="Default reasoning effort">
              <select
                class={inputCls}
                value={s()?.effort ?? "auto"}
                onChange={(e) => void setSetting("ui.effort", e.currentTarget.value).catch(fail)}
              >
                <option value="auto">Auto (send no effort field)</option>
                <option value="low">Low</option>
                <option value="medium">Medium</option>
                <option value="high">High</option>
              </select>
            </Field>
            <label class="flex items-center gap-2.5 mb-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={s()?.notificationsEnabled ?? true}
                onChange={(e) => void setSetting("ui.notifications", String(e.currentTarget.checked)).catch(fail)}
              />
              Desktop notifications for finished runs and pending approvals
            </label>
            <label class="flex items-center gap-2.5 mb-3 text-sm cursor-pointer">
              <input
                type="checkbox"
                checked={s()?.formattersAuto ?? true}
                onChange={(e) => void setSetting("formatters.auto", String(e.currentTarget.checked)).catch(fail)}
              />
              Run Prettier on files after the agent edits them
            </label>
          </Show>

          <Show when={page() === "providers"}>
            <h1 class="text-xl font-semibold mb-1">Providers</h1>
            <p class="text-sm text-ink-400 mb-5">
              Add a provider from the built-in catalog — the base URL is filled in for you. Paste its
              API key once: it is saved in the local database, used automatically for scans and
              chats, and never shown again.
            </p>
            <input
              class={`${inputCls} mb-3`}
              placeholder="Search the catalog (OpenAI, Anthropic, Groq, Ollama, …)"
              value={presetFilter()}
              onInput={(e) => setPresetFilter(e.currentTarget.value)}
            />
            <div class="grid grid-cols-2 gap-2 mb-6 max-h-64 overflow-y-auto pr-1">
              <For
                each={presets().filter(
                  (p) =>
                    !presetFilter() ||
                    p.name.toLowerCase().includes(presetFilter().toLowerCase()) ||
                    p.baseUrl.toLowerCase().includes(presetFilter().toLowerCase()),
                )}
              >
                {(p) => (
                  <button
                    class="text-left bg-ink-900 hover:bg-ink-850 border border-ink-800 rounded-xl px-3 py-2.5"
                    onClick={() => void addFromPreset(p)}
                  >
                    <span class="block text-sm font-medium">{p.name}</span>
                    <span class="block text-[11px] text-ink-400 font-mono truncate">{p.baseUrl}</span>
                    <span class="block text-[11px] text-ink-400">
                      {p.requiresKey ? "API key required" : "No key needed"}
                      {p.note ? ` · ${p.note}` : ""}
                    </span>
                  </button>
                )}
              </For>
            </div>

            <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-300 mb-2">Custom endpoint</h2>
            <div class="flex gap-2 mb-6">
              <input class={inputCls} placeholder="Name" value={customName()} onInput={(e) => setCustomName(e.currentTarget.value)} />
              <input class={inputCls} placeholder="https://…/v1" value={customUrl()} onInput={(e) => setCustomUrl(e.currentTarget.value)} />
              <button class={primaryCls} disabled={!customUrl().trim()} onClick={() => void addCustom()}>
                Add
              </button>
            </div>

            <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-300 mb-2">Your providers</h2>
            <div class="flex flex-col gap-3">
              <For each={s()?.profiles ?? []}>
                {(p) => (
                  <div class={`bg-ink-900 border rounded-xl px-4 py-3 ${s()?.activeProfileId === p.id ? "border-ember-500" : "border-ink-800"}`}>
                    <div class="flex items-center gap-2 mb-1">
                      <span class="font-medium">{p.name}</span>
                      <Show when={s()?.activeProfileId === p.id}>
                        <span class="text-[10px] bg-ember-500 text-ink-950 rounded-full px-2 py-0.5 font-semibold">ACTIVE</span>
                      </Show>
                      <span class={`text-[10px] rounded-full px-2 py-0.5 ${p.hasApiKey ? "bg-mint-400/15 text-mint-400" : "bg-ink-800 text-ink-400"}`}>
                        {p.hasApiKey ? "key saved" : "no key"}
                      </span>
                      <div class="flex-1" />
                      <span class="text-xs text-ink-400">
                        {p.models.length} model(s)
                        {p.scannedAt ? ` · scanned ${new Date(p.scannedAt).toLocaleDateString()}` : ""}
                      </span>
                    </div>
                    <div class="text-xs font-mono text-ink-400 mb-2.5 truncate">{p.baseUrl}</div>
                    <div class="flex flex-wrap gap-2 items-center">
                      <input
                        class="flex-1 min-w-[180px] bg-ink-950 border border-ink-700 rounded-lg px-3 py-1.5 text-sm outline-none focus:border-ember-500"
                        type="password"
                        placeholder={p.hasApiKey ? "Replace API key…" : "Paste API key…"}
                        value={keyDrafts()[p.id] ?? ""}
                        onInput={(e) => setKeyDrafts((d) => ({ ...d, [p.id]: e.currentTarget.value }))}
                      />
                      <button class={btnCls} disabled={!(keyDrafts()[p.id] ?? "").trim()} onClick={() => void saveProfileKey(p)}>
                        Save key
                      </button>
                      <Show when={p.hasApiKey}>
                        <button class={btnCls} onClick={() => void removeProfileKey(p)}>
                          Remove key
                        </button>
                      </Show>
                      <button class={btnCls} disabled={scanning() === p.id} onClick={() => void rescan(p)}>
                        {scanning() === p.id ? "Scanning…" : "Rescan"}
                      </button>
                      <button class={btnCls} onClick={() => void activate(p)}>
                        Set active
                      </button>
                      <button class="px-3 py-2 rounded-lg bg-ink-800 hover:bg-rose-400/20 text-sm text-rose-400" onClick={() => void deleteProfile(p)}>
                        Delete
                      </button>
                    </div>
                  </div>
                )}
              </For>
              <Show when={(s()?.profiles.length ?? 0) === 0}>
                <p class="text-sm text-ink-400">No providers yet — add one from the catalog above.</p>
              </Show>
            </div>
          </Show>

          <Show when={page() === "models"}>
            <h1 class="text-xl font-semibold mb-1">Models</h1>
            <p class="text-sm text-ink-400 mb-4">
              Scans list every model the endpoint reports (up to 1000). Only enabled models appear in
              the composer's model picker.
            </p>
            <Show when={modelsProfile()}>
              {(p) => (
                <>
                  <div class="flex items-center gap-2 mb-3">
                    <select
                      class={inputCls}
                      value={p().id}
                      onChange={(e) => setModelsProfileId(e.currentTarget.value)}
                    >
                      <For each={s()?.profiles ?? []}>
                        {(prof) => <option value={prof.id}>{prof.name}</option>}
                      </For>
                    </select>
                    <button class={btnCls} onClick={() => void setAllModels(p(), true)}>Enable all</button>
                    <button class={btnCls} onClick={() => void setAllModels(p(), false)}>Disable all</button>
                  </div>
                  <div class="text-xs text-ink-400 mb-2">
                    {p().models.filter((m) => m.enabled).length} of {p().models.length} enabled
                  </div>
                  <div class="flex flex-col gap-1 max-h-[55vh] overflow-y-auto pr-1">
                    <For each={p().models}>
                      {(m) => (
                        <label class="flex items-center gap-2.5 text-sm bg-ink-900 border border-ink-800 rounded-lg px-3 py-2 cursor-pointer">
                          <input
                            type="checkbox"
                            checked={m.enabled}
                            onChange={(e) => void toggleModel(p(), m.id, e.currentTarget.checked)}
                          />
                          <span class="font-mono text-xs">{m.id}</span>
                        </label>
                      )}
                    </For>
                  </div>
                </>
              )}
            </Show>
            <Show when={!modelsProfile()}>
              <p class="text-sm text-ink-400">Add a provider first — its scanned models will appear here.</p>
            </Show>
          </Show>

          <Show when={page() === "skills"}>
            <h1 class="text-xl font-semibold mb-1">Skills</h1>
            <p class="text-sm text-ink-400 mb-4">
              Built-in playbooks the agent can load with the load_skill tool. Disabled skills are
              hidden from the agent entirely.
            </p>
            <div class="flex flex-col gap-2">
              <For each={skills()}>
                {(sk) => (
                  <details class="bg-ink-900 border border-ink-800 rounded-xl px-4 py-3">
                    <summary class="cursor-pointer flex items-center gap-3">
                      <input
                        type="checkbox"
                        checked={sk.enabled}
                        onClick={(e) => e.stopPropagation()}
                        onChange={(e) => void toggleSkill(sk, e.currentTarget.checked)}
                      />
                      <span class="font-mono text-sm font-medium">{sk.name}</span>
                      <span class="text-xs text-ink-400 truncate">{sk.description}</span>
                    </summary>
                    <pre class="mt-3 text-xs text-ink-300 whitespace-pre-wrap max-h-64 overflow-y-auto">{sk.body}</pre>
                  </details>
                )}
              </For>
              <Show when={skills().length === 0}>
                <p class="text-sm text-ink-400">No skills found.</p>
              </Show>
            </div>
          </Show>

          <Show when={page() === "mcp"}>
            <h1 class="text-xl font-semibold mb-1">MCP servers</h1>
            <p class="text-sm text-ink-400 mb-4">
              Model Context Protocol servers extend the agent's tools. A <b>Trusted</b> server's tool
              calls run without asking; untrusted ones go through the normal approval policy.
            </p>
            <div class="flex flex-col gap-2 mb-6">
              <For each={s()?.mcpServers ?? []}>
                {(srv) => {
                  const st = () => mcpStatus().find((x) => x.name === srv.name);
                  return (
                    <div class="bg-ink-900 border border-ink-800 rounded-xl px-4 py-3">
                      <div class="flex items-center gap-2">
                        <span
                          class={`w-2 h-2 rounded-full ${
                            st()?.state === "ready"
                              ? "bg-mint-400"
                              : st()?.state === "failed"
                                ? "bg-rose-400"
                                : st()?.state === "starting"
                                  ? "bg-gold-400 pulse-dot"
                                  : "bg-ink-600"
                          }`}
                        />
                        <span class="font-medium text-sm">{srv.name}</span>
                        <span class="text-xs text-ink-400">{srv.transport}</span>
                        <span class="text-xs font-mono text-ink-400 truncate">
                          {srv.transport === "stdio" ? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}` : srv.url}
                        </span>
                        <div class="flex-1" />
                        <label class="flex items-center gap-1.5 text-xs cursor-pointer">
                          <input
                            type="checkbox"
                            checked={srv.trusted}
                            onChange={(e) =>
                              void saveMcpServers(
                                (s()?.mcpServers ?? []).map((x) =>
                                  x.name === srv.name ? { ...x, trusted: e.currentTarget.checked } : x,
                                ),
                              ).catch(fail)
                            }
                          />
                          Trusted
                        </label>
                        <button
                          class="text-xs text-rose-400 px-2 py-1 rounded hover:bg-rose-400/10"
                          onClick={() =>
                            void saveMcpServers((s()?.mcpServers ?? []).filter((x) => x.name !== srv.name)).catch(fail)
                          }
                        >
                          Remove
                        </button>
                      </div>
                      <Show when={st()?.error}>
                        <div class="text-xs text-rose-400 mt-1">{st()?.error}</div>
                      </Show>
                      <Show when={(st()?.tools.length ?? 0) > 0}>
                        <div class="text-xs text-ink-400 mt-1">
                          Tools: {st()?.tools.map((t) => t.name).join(", ")}
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
              <Show when={(s()?.mcpServers.length ?? 0) === 0}>
                <p class="text-sm text-ink-400">No MCP servers configured.</p>
              </Show>
            </div>
            <button
              class={`${btnCls} mb-6`}
              onClick={() => void rpc("mcp:restart").then(() => { void loadMcpStatus(); flash("MCP servers restarting."); }).catch(fail)}
            >
              Restart servers
            </button>

            <h2 class="text-sm font-semibold uppercase tracking-wide text-ink-300 mb-2">Add a server</h2>
            <div class="grid grid-cols-2 gap-2 mb-2">
              <input class={inputCls} placeholder="Name" value={mcpForm().name} onInput={(e) => setMcpForm((f) => ({ ...f, name: e.currentTarget.value }))} />
              <select
                class={inputCls}
                value={mcpForm().transport}
                onChange={(e) => setMcpForm((f) => ({ ...f, transport: e.currentTarget.value as "stdio" | "http" }))}
              >
                <option value="stdio">stdio (local command)</option>
                <option value="http">HTTP (streamable)</option>
              </select>
            </div>
            <Show when={mcpForm().transport === "stdio"}>
              <div class="grid grid-cols-2 gap-2 mb-2">
                <input class={inputCls} placeholder="Command (e.g. npx)" value={mcpForm().command} onInput={(e) => setMcpForm((f) => ({ ...f, command: e.currentTarget.value }))} />
                <input class={inputCls} placeholder="Args (space-separated)" value={mcpForm().args} onInput={(e) => setMcpForm((f) => ({ ...f, args: e.currentTarget.value }))} />
              </div>
            </Show>
            <Show when={mcpForm().transport === "http"}>
              <input class={`${inputCls} mb-2`} placeholder="https://…/mcp" value={mcpForm().url} onInput={(e) => setMcpForm((f) => ({ ...f, url: e.currentTarget.value }))} />
            </Show>
            <div class="flex items-center gap-3">
              <label class="flex items-center gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={mcpForm().trusted}
                  onChange={(e) => setMcpForm((f) => ({ ...f, trusted: e.currentTarget.checked }))}
                />
                Trusted (auto-approve its tools)
              </label>
              <button class={primaryCls} disabled={!mcpForm().name.trim()} onClick={() => void addMcpServer()}>
                Add server
              </button>
            </div>
          </Show>

          <Show when={page() === "commands"}>
            <h1 class="text-xl font-semibold mb-1">Slash commands</h1>
            <p class="text-sm text-ink-400 mb-4">
              Type <span class="font-mono">/</span> in the composer. Custom commands live as Markdown
              files in the workspace's <span class="font-mono">.forge/commands/</span> folder or your
              global commands folder; <span class="font-mono">$ARGUMENTS</span> is replaced by what
              you type after the command.
            </p>
            <div class="flex flex-col gap-2">
              <For each={commands()}>
                {(c) => (
                  <div class="bg-ink-900 border border-ink-800 rounded-xl px-4 py-3">
                    <span class="font-mono text-sm font-medium">/{c.name}</span>
                    <span class="ml-2 text-[10px] uppercase tracking-wide text-ink-400">{c.source}</span>
                    <div class="text-sm text-ink-300 mt-0.5">{c.description}</div>
                  </div>
                )}
              </For>
            </div>
          </Show>

          <Show when={page() === "safety"}>
            <h1 class="text-xl font-semibold mb-1">Safety</h1>
            <p class="text-sm text-ink-400 mb-4">
              The approval policy decides what the agent may do without asking:
            </p>
            <ul class="text-sm text-ink-300 list-disc pl-5 flex flex-col gap-1.5 mb-6">
              <li>Reading and editing files <b>inside</b> the open workspace: automatic.</li>
              <li>Installs, publishing, git pushes, and anything touching paths <b>outside</b> the workspace: always asks.</li>
              <li>Secret files (.env, keys, credentials): <b>never</b> read or written — refused outright, no approval can override.</li>
              <li>Every tool call is written to the local audit log either way.</li>
            </ul>
            <label class="flex items-start gap-2.5 text-sm cursor-pointer">
              <input
                type="checkbox"
                class="mt-0.5"
                checked={s()?.strictApprovals ?? false}
                onChange={(e) => void setSetting("safety.strictApprovals", String(e.currentTarget.checked)).then(() => flash("Approval mode saved.")).catch(fail)}
              />
              <span>
                <b>Strict mode</b> — ask before every edit and command, even inside the workspace.
              </span>
            </label>
          </Show>

          <Show when={page() === "sessions"}>
            <h1 class="text-xl font-semibold mb-1">Sessions</h1>
            <p class="text-sm text-ink-400 mb-4">
              Sessions are stored locally in the SQLite database. Resuming reopens the session's
              workspace with its conversation intact.
            </p>
            <div class="flex flex-col gap-2 mb-6">
              <For each={sessions()}>
                {(sess) => (
                  <div class="flex items-center gap-3 bg-ink-900 border border-ink-800 rounded-xl px-4 py-3">
                    <div class="min-w-0 flex-1">
                      <div class="font-medium truncate text-sm">{sess.title ?? "Untitled session"}</div>
                      <div class="text-xs text-ink-400 font-mono truncate">
                        {sess.workspaceRoot ?? "(no workspace)"} · {new Date(sess.createdAt).toLocaleString()}
                      </div>
                    </div>
                    <Show when={sess.hasMessages}>
                      <button class={btnCls} onClick={() => void props.onResume(sess.id).catch(fail)}>
                        Resume
                      </button>
                    </Show>
                  </div>
                )}
              </For>
              <Show when={sessions().length === 0}>
                <p class="text-sm text-ink-400">No sessions stored.</p>
              </Show>
            </div>
            <button
              class="px-3 py-2 rounded-lg bg-rose-400/15 hover:bg-rose-400/25 text-rose-400 text-sm"
              onClick={() => void clearHistory()}
            >
              Clear all history
            </button>
          </Show>
        </div>
      </main>
    </div>
  );
}
