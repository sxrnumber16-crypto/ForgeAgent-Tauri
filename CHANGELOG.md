# Changelog

## [1.1.0] — 2026-12-03

The "the run lives on the server, the view only attaches" release.
v1.0.1 kept the transcript and live run state inside the workspace
view, so opening Settings unmounted it — the conversation vanished
and a run parked on an approval could never be answered (the approval
had been broadcast exactly once, to a listener that no longer
existed; Stop sent an undefined run id). All of that state is now
server-owned and replayable:

### Session lifecycle (the fix)

- **Persisted event log**: every agent event (text deltas coalesced,
  tool calls/results, plan updates, approval/question asked AND
  answered, done, errors) is appended to a per-session SQLite event
  table with a monotonic sequence number, as it happens. Session
  messages are persisted incrementally at step boundaries, not only
  when a run ends.
- **Run-state snapshot RPCs**: `agent:status` (active run, pending
  approval/question, plan, context) and `sessions:events(sessionId,
  sinceSeq)` for replay; `sessions:status` gives every session's live
  status for tabs and lists.
- **Broker re-delivery**: a pending approval/question is queryable via
  `agent:status` and re-emitted to every newly subscribed SSE client.
  The no-timeout safety invariant is unchanged — a run waits as long
  as it takes, and can always be answered.
- **Client re-attach protocol**: the workspace rebuilds itself from
  the server on every mount (messages → status → event replay → live),
  with a sequence gate so replay and live pushes never double-apply,
  and an epoch guard so a stale snapshot can never overwrite live
  state. Views are also kept mounted-but-hidden across navigation.
  Stop resolves an unknown run id via `agent:status` instead of
  sending undefined.
- **Resume fidelity**: restored transcripts include tool rows again.
- Regression-proof: `tests/reattach.test.ts` replays the owner's
  scenario at the server level (subscribers dropped mid-approval,
  status queried, answered via RPC, full event replay asserted,
  incremental persistence proven), and `ui-tests/reattach.mjs`
  drives the real UI through Settings → Back with Playwright.

### Interface

- Assistant messages render as **Markdown with syntax-highlighted
  code** (marked + DOMPurify + highlight.js); streaming deltas are
  batched per animation frame.
- **Per-tool rows**: one-line summary + status + duration, expandable
  in place — file edits lead with their inline diff, commands with a
  terminal block (command, output, exit code, duration); raw JSON is
  kept as the deepest detail level only.
- **Scroll discipline**: sticks to the bottom only while you are near
  it; a "Jump to latest" button appears when you scroll up mid-run.
- **Command palette** (Ctrl+K / Ctrl+P): fuzzy search over sessions,
  slash commands, and app actions, fully keyboard navigable.
- **Live session status**: running dot / needs-input badge on session
  tabs and the Home recent list; context meter restored on re-attach.
- Toasts when a run finishes or needs approval while you are looking
  elsewhere; approval card keyboard flow (Enter approves, Esc
  denies); 400 ms accidental-Stop guard.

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
