import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { ForgeError, toForgeError } from "../shared/errors.js";
import type { ForgeService } from "../service/service.js";

/**
 * The push channel between the service core and every connected client.
 * The service emits named events (agent events, approval/question
 * requests, notifications); the bus fans them out to SSE subscribers.
 * This is the OpenCode client–server split: the server is the brain,
 * clients are interchangeable renderers of this event stream.
 */
export class EventBus {
  private writers = new Set<(line: string) => void>();

  /** Service push entry point (matches the service's PushEmit shape). */
  emit = (channel: string, payload: unknown): void => {
    const line = `event: ${channel}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const write of this.writers) {
      try {
        write(line);
      } catch {
        // A dead writer is dropped on its own stream's cleanup.
      }
    }
  };

  subscribe(write: (line: string) => void): () => void {
    this.writers.add(write);
    return () => {
      this.writers.delete(write);
    };
  }

  get size(): number {
    return this.writers.size;
  }
}

type ServiceMethod = (raw: unknown) => unknown;

/**
 * The RPC surface: channel name → service method. Deliberately mirrors
 * the old desktop IPC surface 1:1 (same payloads, same {ok,data|error}
 * envelope) so behaviour — validation, typed errors, honest refusals —
 * is identical across transports.
 */
function rpcTable(service: ForgeService): Record<string, ServiceMethod> {
  const noArg =
    (fn: () => unknown): ServiceMethod =>
    () =>
      fn();
  return {
    "workspace:open": (raw) => service.openWorkspace(raw),
    "workspace:openPath": (raw) => service.openWorkspacePath(raw),
    "workspace:recents": noArg(() => service.listRecents()),
    "workspace:info": noArg(() => service.workspaceInfo()),
    "workspace:worktree": (raw) => service.createWorktree(raw),
    "workspace:openInVsCode": noArg(() => service.openInVsCode()),
    "files:list": (raw) => service.listFiles(raw),
    "files:listAll": noArg(() => service.listAllFiles()),
    "files:read": (raw) => service.readFile(raw),
    "git:status": noArg(() => service.gitStatus()),
    "git:diff": (raw) => service.gitDiff(raw),
    "agent:run": (raw) => service.runAgent(raw),
    "agent:cancel": (raw) => service.cancelAgent(raw),
    "agent:mode": noArg(() => service.getMode()),
    "agent:setMode": (raw) => service.setMode(raw),
    "agent:compact": noArg(() => service.compactNow()),
    "approval:respond": (raw) => service.respondApproval(raw),
    "question:respond": (raw) => service.respondQuestion(raw),
    "provider:test": noArg(() => service.testProvider()),
    "provider:listModels": noArg(() => service.listModels()),
    "provider:scanProfile": (raw) => service.scanProfile(raw),
    "provider:listPresets": noArg(() => service.listPresets()),
    "provider:setSessionApiKey": (raw) => service.setSessionApiKey(raw),
    "provider:setProfileApiKey": (raw) => service.setProfileApiKey(raw),
    "skills:list": noArg(() => service.listSkills()),
    "commands:list": noArg(() => service.listCommands()),
    "mcp:status": noArg(() => service.mcpStatus()),
    "mcp:restart": (raw) => service.restartMcpServer(raw),
    "app:info": noArg(() => service.appInfo()),
    "settings:get": noArg(() => service.getSettings()),
    "settings:set": (raw) => service.setSettings(raw),
    "sessions:list": noArg(() => service.listSessions()),
    "sessions:get": (raw) => service.getSession(raw),
    "sessions:resume": (raw) => service.resumeSession(raw),
    "agent:status": noArg(() => service.agentStatus()),
    "sessions:events": (raw) => service.sessionEvents(raw),
    "sessions:messages": (raw) => service.sessionMessages(raw),
    "sessions:status": noArg(() => service.sessionsStatus()),
    "sessions:new": noArg(() => service.newSession()),
    "sessions:delete": (raw) => service.deleteSession(raw),
    "sessions:export": (raw) => service.exportSession(raw),
    "history:clear": noArg(() => service.clearHistory()),
    "audit:list": (raw) => service.listAudit(raw),
    "checkpoint:create": noArg(() => service.createCheckpoint()),
    "checkpoint:undoState": noArg(() => service.undoState()),
    "checkpoint:undo": noArg(() => service.undoLastTurn()),
  };
}

export interface CreateAppOptions {
  service: ForgeService;
  bus: EventBus;
  version: string;
  /** When set, /api requests must carry this token (header or ?token=). */
  token?: string;
  /** Directory with the built UI (ui/dist) to serve statically, if any. */
  uiDir?: string;
  /**
   * Called for each new SSE subscription with a send function that
   * reaches ONLY that client (v1.1): the server re-delivers any
   * pending approval/question to the fresh subscriber, so a remounted
   * UI is shown the pending card even before it asks for status.
   */
  onClientConnect?: (send: (channel: string, payload: unknown) => void) => void;
}

/**
 * Builds the Hono app: health, SSE event stream, the RPC table, and —
 * when a built UI is present — static serving with SPA fallback, so the
 * Tauri shell and a plain browser both load the same client.
 */
export function createApp(opts: CreateAppOptions): Hono {
  const app = new Hono();
  const table = rpcTable(opts.service);
  const token = opts.token;

  const authorized = (header: string | undefined, query: string | undefined): boolean => {
    if (!token) return true;
    return header === token || query === token;
  };

  app.get("/api/health", (c) => c.json({ ok: true, version: opts.version, clients: opts.bus.size }));

  app.get("/api/events", (c) => {
    if (!authorized(c.req.header("x-forge-token"), c.req.query("token"))) {
      return c.json({ ok: false, error: { code: "UNAUTHORIZED", message: "Bad or missing token." } }, 401);
    }
    return streamSSE(c, async (stream) => {
      const unsubscribe = opts.bus.subscribe((line) => {
        void stream.write(line).catch(() => undefined);
      });
      await stream.writeSSE({ event: "ready", data: JSON.stringify({ version: opts.version }) });
      // Re-delivery (v1.1): anything a run is currently parked on is
      // pushed to THIS client right away — pending state is never only
      // a one-shot broadcast that a late subscriber missed forever.
      try {
        opts.onClientConnect?.((channel, payload) => {
          void stream
            .writeSSE({ event: channel, data: JSON.stringify(payload) })
            .catch(() => undefined);
        });
      } catch {
        // Re-delivery is a convenience; the status RPC is the authority.
      }
      let closed = false;
      let wake = (): void => undefined;
      const aborted = new Promise<void>((resolve) => {
        wake = resolve;
      });
      stream.onAbort(() => {
        closed = true;
        unsubscribe();
        wake();
      });
      // Heartbeat keeps proxies and the Tauri webview from timing the
      // stream out while a long run produces no events. The sleep races
      // the abort signal so a closing stream never parks the handler
      // (and, for the in-process CLI server, the process) for 25 s.
      while (!closed) {
        await Promise.race([stream.sleep(25_000), aborted]);
        if (closed) break;
        await stream.write(": ping\n\n").catch(() => {
          closed = true;
        });
      }
      unsubscribe();
    });
  });

  app.post("/api/rpc/:method", async (c) => {
    if (!authorized(c.req.header("x-forge-token"), c.req.query("token"))) {
      return c.json({ ok: false, error: { code: "UNAUTHORIZED", message: "Bad or missing token." } }, 401);
    }
    const method = c.req.param("method");
    const fn = table[method];
    if (!fn) {
      return c.json(
        { ok: false, error: { code: "NOT_FOUND", message: `Unknown method: ${method}` } },
        404,
      );
    }
    let payload: unknown = {};
    const text = await c.req.text();
    if (text.trim().length > 0) {
      try {
        payload = JSON.parse(text) as unknown;
      } catch {
        return c.json(
          { ok: false, error: { code: "INVALID_INPUT", message: "Request body must be JSON." } },
          400,
        );
      }
    }
    try {
      const data = await fn(payload);
      return c.json({ ok: true, data: data ?? null });
    } catch (err) {
      const fe = err instanceof ForgeError ? err : toForgeError(err);
      return c.json({ ok: false, error: { code: fe.code, message: fe.message } });
    }
  });

  if (opts.uiDir) {
    const uiDir = opts.uiDir;
    app.get("*", async (c) => {
      const path = new URL(c.req.url).pathname;
      if (path.startsWith("/api/")) return c.notFound();
      const rel = path === "/" ? "index.html" : path.replace(/^\/+/, "");
      const file = Bun.file(`${uiDir}/${rel}`);
      if (await file.exists()) {
        return new Response(file, {
          headers: { "content-type": file.type || "application/octet-stream" },
        });
      }
      const index = Bun.file(`${uiDir}/index.html`);
      if (await index.exists()) {
        return new Response(index, { headers: { "content-type": "text/html; charset=utf-8" } });
      }
      return c.text("ForgeAgent server is running. Build the UI (bun run build:ui) to serve it here.", 200);
    });
  }

  return app;
}
