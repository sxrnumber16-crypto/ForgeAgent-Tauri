# ForgeAgent

A local-first AI coding agent for Windows, rebuilt on the OpenCode stack:
a **Bun + TypeScript core server** (Hono, REST + SSE) is the brain; every
client — the **SolidJS** web UI, the **Tauri 2** desktop shell, and the
headless **CLI** — talks to it over HTTP. Sessions, settings, and the audit
trail live in **SQLite** (`bun:sqlite`) on your machine. Bring your own
model: any OpenAI-compatible endpoint, local (LM Studio, Ollama) or hosted.

ForgeAgent is an original implementation. Its design was informed by
publicly documented behaviour of modern coding agents (streaming runs,
steer/queue while a run is in flight, plan/build modes, per-turn
checkpoints, a diff review panel); no third-party product's code, name, or
assets are used.

## What it does

- **Streaming agent loop** with tool use: read/write/edit files,
  `run_command`, search/list, `update_plan`, `ask_user`, `web_fetch` /
  `web_search`, `project_diagnostics` (with a bounded post-edit repair
  loop), a `task` subagent, `load_skill`, and MCP tools.
- **Steer / queue** while a run is in flight — correct the agent mid-run or
  line up the next task, without stopping it.
- **Build / Plan modes.** Plan is read-only at the tool layer: writes,
  commands, and subagents are refused before they can run.
- **Smart approval policy.** Normal work inside the open workspace is
  automatic; installs, publishing, privilege escalation, network access,
  and anything touching paths outside the workspace asks first. Secret
  files (`.env`, keys, credentials) are refused outright — no approval can
  override that. Strict mode restores ask-for-everything.
- **Providers:** a built-in catalog of 23 presets with verified base URLs.
  Add one, paste its API key once — the key is stored in the local
  database, used automatically for model scans and chats, and never shown,
  logged, or exported. Scans list *all* models an endpoint reports (cap
  1000) with per-model on/off toggles; switch models from the composer.
- **Context meter + auto-compaction**, AGENTS.md loading, @file mentions,
  image attachments, slash commands, 10 built-in skills, MCP client
  (stdio + streamable HTTP, per-server Trusted toggle), Prettier after
  edits, per-turn auto-checkpoints with Undo, git worktrees, session
  tabs, session resume, and MD/JSON export.
- **Review panel**: live git status and a color-coded diff of everything
  the agent changed.

## Layout

```
src/
  server/     Hono app (REST RPC + SSE) and the server entry point
  service/    ForgeService — the transport-agnostic application core
  agent-core/ agent loop, context/compaction, checkpoints, diagnostics
  agent/      the smart approval policy
  tools/      the tool implementations
  providers/  OpenAI-compatible client (streaming + non-streaming), catalog
  mcp/        MCP client (stdio + streamable HTTP)
  storage/    ForgeStore over bun:sqlite
  workspace/  sandboxed workspace + path/secret guards
  cli/        the headless CLI (talks to the same server core)
ui/           SolidJS + Vite + Tailwind UI (served by the server; also
              runs standalone against the dev server)
src-tauri/    Tauri 2 shell: spawns the compiled server as a sidecar
skills/       the 10 built-in skills
tests/        bun test suite
```

## Develop

Prereqs: [Bun](https://bun.sh) 1.4+, Node 20+ (used by a few tools/tests),
git. Rust is only needed to build the desktop shell (CI does it).

```sh
bun install

# Terminal 1 — the core server (http://127.0.0.1:4096)
bun run serve

# Terminal 2 — the UI in dev mode (http://localhost:5173, proxies /api)
bun run dev:ui

# Or build the UI once and let the server serve it at :4096
bun run build:ui && bun run serve
```

CLI:

```sh
bun run cli run "fix the failing test" --cwd ./my-project
bun run cli run "explain this repo" --plan
bun run cli sessions
bun run cli serve --port 4096     # same as `bun run serve`
```

Gates:

```sh
bun run typecheck   # core + UI
bun test            # 61 tests
bun run build:ui
bun run build:sidecar   # compiles the server to dist/forgeagent-server
```

## Releases

Tagging `v*` runs `.github/workflows/release.yml` on Windows: gates first,
then the server is compiled with `bun build --compile --target
bun-windows-x64` into the Tauri `externalBin` location, and `tauri build`
produces an NSIS installer, attached to a **draft** GitHub Release for a
human to publish. CI (`.github/workflows/ci.yml`) runs typecheck + tests
on Ubuntu and Windows for every push, and `cargo check` for the shell.

## Security posture

See [SECURITY.md](SECURITY.md) — in short: the server binds to localhost,
the desktop shell gates it with a per-launch token, API keys live only in
the local SQLite database (unencrypted at rest, like the old app's MCP env
values — protect your Windows account), and secret files are never read
by the agent at all.

Setup help: [SETUP.md](SETUP.md). Changes: [CHANGELOG.md](CHANGELOG.md).
