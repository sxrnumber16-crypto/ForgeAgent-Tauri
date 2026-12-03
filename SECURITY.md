# Security

ForgeAgent is a local-first tool that runs an autonomous agent with real
tools on your machine. This document states plainly what protects you,
and what does not.

## The server

- The core server binds to **127.0.0.1 only** by default. It is not
  reachable from your network.
- The desktop shell launches it with a **per-launch random token**;
  every API call (RPC + SSE) must present it. The token exists only in
  the shell process memory and the UI page URL for that launch.
- If you run the server yourself (`bun run serve` / the CLI), you can
  pass `--token <value>` / `FORGEAGENT_TOKEN` to require the same gate.
  Without a token, anything running as your user can call the API —
  the same trust boundary as other local dev servers.

## The agent's reach

- **Workspace sandbox.** File tools resolve every path against the open
  workspace; `..` escapes and symlink escapes are refused with typed
  errors. Access outside the workspace requires an explicit
  `outside_access` approval naming the exact path.
- **Secret files are refused outright.** `.env*`, private keys
  (`*.pem`, `*.key`, `id_rsa*`, …), and credential stores are never
  listed as readable, read, searched, checkpointed, or sent to a model.
  No approval, policy setting, or strict/smart mode changes this.
- **Approvals.** Installs, publishing, privilege escalation,
  download-and-execute, destructive disk operations, network tools
  (`web_fetch`/`web_search`), untrusted MCP tools, and outside-workspace
  access all require an explicit user decision under the default smart
  policy. Strict mode asks for every write and command. Every decision —
  automatic or user-made — is written to the audit log with its reasons.
- **Plan mode** refuses writes, commands, checkpoints, and subagents at
  the tool layer, before execution.
- **Checkpoints.** Each turn starts by snapshotting the workspace (git
  ref or file backup, secret files excluded), so Undo can restore the
  pre-turn state. Restoring is destructive and always asks first in the
  UI.
- **Commands run without a shell** (argv arrays), with timeouts and
  output caps. The classifier that drives approvals inspects the argv,
  not a shell string.

## API keys

- Provider API keys entered in Settings are stored **only** in the
  local SQLite database (`provider.profileKeys`), are used automatically
  for that profile's scans and chats, and are **never** written to the
  audit log, session exports, settings views, or any UI surface — the UI
  only ever learns `hasApiKey: true/false`.
- Keys are **unencrypted at rest** in that database file (the same
  posture as MCP server env values, which also live in the local
  settings store). Anyone who can read your Windows user profile can
  read them. Protect your OS account; delete keys from Settings →
  Providers when they are no longer needed.
- Session keys (Settings → General) are kept in server memory only and
  die with the process.
- Provider error messages are redacted before display so a key echoed by
  an endpoint is not shown or logged.

## Model traffic

Chats go directly from the core server to the endpoint **you**
configured — no ForgeAgent-operated service is in the loop. With a local
endpoint (LM Studio/Ollama on loopback) nothing leaves your machine.
Workspace file contents are sent to that endpoint as part of the
conversation, subject to the secret-file refusals above.
