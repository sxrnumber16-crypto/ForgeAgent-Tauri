# Changelog

## [1.0.1] — 2026-12-03

Windows CI fixes (the 1.0.0 tag's windows-latest jobs failed 58/61
tests; Ubuntu and the Tauri cargo-check job were green). Test-suite
only — no product behaviour changed:

- **approval-policy test**: the "paths outside the root" expectation
  was POSIX-specific. On Windows a rooted but driveless reference
  (`/etc/hostname`) resolves against the current drive
  (`D:\etc\hostname`) — still outside the workspace, so still flagged.
  The test now expects the platform-resolved path (computed the same
  way the implementation resolves it) and also asserts an absolute
  in-workspace path is NOT flagged.
- **Temp-workspace cleanup (tests/helpers)**: on Windows a just-closed
  bun:sqlite handle is released asynchronously, so removing the temp
  dir immediately after `close()` could fail with EBUSY (server and
  store persistence tests). Cleanup now retries the removal briefly;
  a still-locked temp dir is tolerated on Windows only (the CI runner
  discards the temp area), while POSIX still throws.

## [1.0.0] — 2026-12-03

First release of the ground-up rebuild on the OpenCode stack. Feature
parity with the previous (Electron) app's v1.7.0, on a new architecture:

### Architecture

- Core rewritten as a **Bun + TypeScript** server (Hono): REST RPC + SSE
  push on localhost; the server is the single brain for all clients.
- Storage on **SQLite via `bun:sqlite`** (sessions, messages, audit,
  settings, checkpoints, provider keys).
- UI rewritten in **SolidJS + Vite + Tailwind** (was React): Home with
  Projects + Recent sessions, workspace with streaming conversation,
  composer, session tabs and a Review/diff panel, full-screen Settings.
- Desktop shell in **Tauri 2**: spawns the core server — compiled with
  `bun build --compile` — as a sidecar with a per-launch token, and hosts
  the same UI the server serves in a browser.
- Headless **CLI** (`run` / `serve` / `sessions` / `models`) speaking the
  same HTTP+SSE protocol.

### New in this rebuild

- **Streaming completions** end-to-end (SSE from provider → agent →
  SSE to clients), including streamed tool-call assembly.
- **Steer / queue** while a run is in flight (the old app refused a
  second run outright).
- Server hardening found in testing: Bun's default 10 s idle timeout
  must not cut SSE streams — the server runs with `idleTimeout: 0`.

### Carried over at parity

- Agent loop with the full tool set (files, commands, search, plan,
  ask_user, web, diagnostics + repair loop, task subagent, load_skill,
  MCP), Build/Plan modes, smart + strict approval policies, workspace
  sandbox with absolute secret-file refusal, AGENTS.md, context meter +
  auto-compaction, @mentions + image attachments, the 23-preset provider
  catalog with per-profile keys and full model scans (cap 1000), 10
  built-in skills, MCP client (stdio + streamable HTTP, Trusted toggle),
  slash commands, Prettier after edits, per-turn checkpoints + Undo,
  session tabs, git worktrees, session export (MD/JSON), session resume,
  notifications, Open in VS Code.

### Known limitations

- The Tauri shell is compiled in CI only (no Rust toolchain on the
  development VM); the NSIS installer comes from the release workflow.
- API keys are stored unencrypted in the local database (see
  SECURITY.md).
- Real-model acceptance (a live LM Studio/Ollama run) is a first-run
  check on the target machine; the automated suite verifies behaviour
  against scripted stub providers.
