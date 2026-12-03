import { homedir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "./limits.js";

export interface ProviderConfig {
  /** OpenAI-compatible base URL, e.g. http://127.0.0.1:1234/v1 (LM Studio default). */
  baseUrl: string;
  /** Model identifier understood by the endpoint. Empty until the user sets one. */
  model: string;
  /** Optional API key, read from the environment only. Never logged or persisted. */
  apiKey?: string;
  timeoutMs: number;
}

export interface ForgeConfig {
  provider: ProviderConfig;
  /** Path of the SQLite database for sessions/audit/settings. */
  dbPath: string;
  maxAgentIterations: number;
}

export function defaultDbPath(): string {
  return join(homedir(), ".forgeagent", "forgeagent.sqlite");
}

/**
 * Loads configuration from the environment. Deliberately small: the desktop
 * settings UI (Milestone 4) will write the same shape through the settings
 * table. The local endpoint is the default; a remote endpoint only ever
 * appears here if the user explicitly set FORGEAGENT_PROVIDER_URL.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): ForgeConfig {
  const apiKey = env["FORGEAGENT_API_KEY"];
  return {
    provider: {
      baseUrl: env["FORGEAGENT_PROVIDER_URL"] ?? "http://127.0.0.1:1234/v1",
      model: env["FORGEAGENT_MODEL"] ?? "",
      ...(apiKey ? { apiKey } : {}),
      timeoutMs: LIMITS.providerTimeoutMs,
    },
    dbPath: env["FORGEAGENT_DB"] ?? defaultDbPath(),
    maxAgentIterations: LIMITS.maxAgentIterations,
  };
}
