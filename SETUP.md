# Setup

## 1. Install

Download the latest `ForgeAgent Setup x.y.z.exe` from the project's
GitHub Releases and run it. The installer is per-user (no admin needed)
and bundles everything: the desktop shell, the core server, the UI, and
the built-in skills. No separate Bun/Node install is required.

## 2. First run — pick a model endpoint

ForgeAgent ships with **no model configured**. Open
**Settings → Providers**:

- **Local (recommended first run):** install
  [LM Studio](https://lmstudio.ai) or [Ollama](https://ollama.com),
  load/download a model, start its local server, then add the matching
  preset in ForgeAgent (LM Studio / Ollama — no API key needed). The
  preset scans the endpoint and lists every model it serves.
- **Hosted:** pick a preset (OpenAI, Anthropic, OpenRouter, Groq,
  DeepSeek, …), paste your API key once, and the model list scans
  automatically. The key is stored in ForgeAgent's local database and
  used for scans and chats; it is never displayed again — to change it,
  use *Replace key* on the provider card.

Then click **Set active** on the provider. You can switch models any
time from the composer in a workspace.

> Acceptance check with a real model (do this once after installing):
> open any project, ask the agent to read a file and summarize it, then
> ask it to make a small edit. You should see streaming text, a tool
> activity row for the read, an edit that applies without a prompt
> (in-workspace), and the change appear in the Review panel.

## 3. Open a project

From Home, type or paste a folder path (or pick a recent project).
Everything the agent does is scoped to that folder:

- reads/edits inside it are automatic;
- anything outside it, installs, and publishing ask first;
- secret files (`.env`, `*.pem`, credentials…) are never touched.

Add an `AGENTS.md` in the project root to give the agent standing
instructions for that codebase; it is loaded automatically.

## 4. Optional

- **MCP servers** (Settings → MCP): add stdio or HTTP MCP servers to
  extend the toolset. Mark a server **Trusted** only if you accept its
  tools running without prompts.
- **Strict mode** (Settings → Safety): ask before every edit/command.
- **CLI:** the same core is scriptable — see `forgeagent help` after
  adding the app directory to your PATH, or run the server headless and
  drive it over HTTP.

## Data locations

- Database (sessions, settings, audit, saved provider keys):
  `%USERPROFILE%\.forgeagent\forgeagent.sqlite`
  (override with the `FORGEAGENT_DB` environment variable).
- Checkpoints for non-git workspaces live under
  `<workspace>\.forgeagent\checkpoints\`.
