import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { loadConfig } from "../shared/config.js";
import { ForgeStore } from "../storage/db.js";
import { ForgeService } from "../service/service.js";
import { createApp, EventBus } from "./app.js";

/**
 * ForgeAgent server entry — the sidecar the Tauri shell bundles, and
 * the dev server the web UI talks to. One process owns everything:
 * sessions, providers, tools, permissions, MCP. Clients (SolidJS UI,
 * CLI) only speak HTTP + SSE to it.
 *
 * Usage: forgeagent-server [--port 4096] [--host 127.0.0.1]
 * Env: FORGEAGENT_PORT, FORGEAGENT_TOKEN, FORGEAGENT_DB,
 *      FORGEAGENT_SKILLS_DIR, FORGEAGENT_UI_DIR, plus the provider
 *      variables from loadConfig().
 */

function readVersion(): string {
  try {
    const pkg = JSON.parse(
      readFileSync(join(import.meta.dir, "..", "..", "package.json"), "utf8"),
    ) as { version?: string };
    return pkg.version ?? "1.2.0";
  } catch {
    return "1.2.0";
  }
}

/** Skills live next to the repo in dev, beside the binary when bundled,
 * or wherever FORGEAGENT_SKILLS_DIR points. First existing dir wins. */
export function resolveSkillsDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = env["FORGEAGENT_SKILLS_DIR"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [
    join(process.cwd(), "skills"),
    join(import.meta.dir, "..", "..", "skills"),
    join(dirname(process.execPath), "skills"),
    join(dirname(process.execPath), "..", "Resources", "skills"),
  ];
  return candidates.find((p) => existsSync(p));
}

export function resolveUiDir(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const fromEnv = env["FORGEAGENT_UI_DIR"];
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const candidates = [
    join(import.meta.dir, "..", "..", "ui", "dist"),
    join(process.cwd(), "ui", "dist"),
    join(dirname(process.execPath), "ui"),
    join(dirname(process.execPath), "..", "Resources", "ui"),
  ];
  return candidates.find((p) => existsSync(join(p, "index.html")));
}

export interface RunningServer {
  port: number;
  hostname: string;
  url: string;
  service: ForgeService;
  stop: () => void;
}

export function startServer(opts: {
  port?: number;
  hostname?: string;
  token?: string;
  /** Use an ephemeral in-memory DB + mock-free default config (tests). */
  dbPath?: string;
} = {}): RunningServer {
  const version = readVersion();
  const bus = new EventBus();
  const config = loadConfig();
  const store = new ForgeStore(opts.dbPath ?? config.dbPath);
  const service = new ForgeService({
    store,
    baseConfig: config,
    emit: bus.emit,
    notify: (req) => bus.emit("notification", req),
    appInfo: { version, platform: process.platform },
    skillsDir: resolveSkillsDir(),
  });
  const app = createApp({
    service,
    bus,
    version,
    ...(opts.token ? { token: opts.token } : {}),
    ...(resolveUiDir() ? { uiDir: resolveUiDir() as string } : {}),
    // v1.1: a fresh SSE subscriber immediately receives any pending
    // approval/question the live run is parked on.
    onClientConnect: (send) => {
      for (const p of service.pendingPushes()) send(p.channel, p.payload);
    },
  });

  const hostname = opts.hostname ?? "127.0.0.1";
  const wanted = opts.port ?? Number(process.env["FORGEAGENT_PORT"] ?? 4096);
  let server: ReturnType<typeof Bun.serve> | undefined;
  let lastErr: unknown;
  for (let p = wanted; p < wanted + 10; p++) {
    try {
      // idleTimeout 0: SSE streams and long approval waits must never be
      // cut by the server's idle timer (Bun's default is 10 seconds).
      server = Bun.serve({ port: p, hostname, fetch: app.fetch, idleTimeout: 0 });
      break;
    } catch (err) {
      lastErr = err;
    }
  }
  if (!server) throw lastErr instanceof Error ? lastErr : new Error("Could not bind a port.");
  const port = server.port ?? wanted;
  return {
    port,
    hostname,
    url: `http://${hostname}:${port}`,
    service,
    stop: () => {
      service.shutdown();
      store.close();
      server?.stop(true);
    },
  };
}

function main(): void {
  const args = process.argv.slice(2);
  const flag = (name: string): string | undefined => {
    const i = args.indexOf(name);
    return i >= 0 ? args[i + 1] : undefined;
  };
  const token = flag("--token") ?? process.env["FORGEAGENT_TOKEN"];
  const running = startServer({
    ...(flag("--port") ? { port: Number(flag("--port")) } : {}),
    ...(flag("--host") ? { hostname: flag("--host") } : {}),
    ...(token ? { token } : {}),
  });
  // The Tauri shell (and scripts) read this line to learn the real port
  // and, when a token is configured, how to authenticate.
  console.log(
    `ForgeAgent server ${readVersion()} listening at ${running.url}${token ? ` (token required)` : ""}`,
  );
  const shutdown = (): void => {
    running.stop();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (import.meta.main) main();
