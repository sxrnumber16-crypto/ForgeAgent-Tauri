import type { IpcResult } from "../../src/service/api-types";

/**
 * Client for the ForgeAgent server: RPC over HTTP POST + one shared SSE
 * stream for pushes (agent events, approvals, questions, notifications).
 * A token, when the server requires one, arrives as ?token= in the URL
 * (the Tauri shell launches the UI that way) and is kept in localStorage.
 */

const TOKEN_KEY = "forgeagent.token";

function initialToken(): string | null {
  const fromUrl = new URLSearchParams(location.search).get("token");
  if (fromUrl) {
    localStorage.setItem(TOKEN_KEY, fromUrl);
    return fromUrl;
  }
  return localStorage.getItem(TOKEN_KEY);
}

let token: string | null = initialToken();

export function setToken(t: string | null): void {
  token = t;
  if (t) localStorage.setItem(TOKEN_KEY, t);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  readonly code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

export async function rpc<T>(method: string, payload: unknown = {}): Promise<T> {
  const res = await fetch(`/api/rpc/${method}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token ? { "x-forge-token": token } : {}),
    },
    body: JSON.stringify(payload),
  });
  const body = (await res.json()) as IpcResult<T>;
  if (!body.ok) throw new ApiError(body.error.code, body.error.message);
  return body.data;
}

type Handler = (payload: never) => void;
const handlers = new Map<string, Set<Handler>>();
let source: EventSource | null = null;
let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

const PUSH_CHANNELS = [
  "agent:event",
  "agent:done",
  "approval:request",
  "question:request",
  "notification",
  "ready",
] as const;

function connect(): void {
  if (source) return;
  const url = token ? `/api/events?token=${encodeURIComponent(token)}` : "/api/events";
  source = new EventSource(url);
  for (const channel of PUSH_CHANNELS) {
    source.addEventListener(channel, (ev) => {
      let payload: unknown;
      try {
        payload = JSON.parse((ev as MessageEvent).data as string);
      } catch {
        return;
      }
      for (const h of handlers.get(channel) ?? []) {
        (h as (p: unknown) => void)(payload);
      }
    });
  }
  source.onerror = () => {
    // EventSource retries on its own; if it gave up (readyState CLOSED)
    // schedule a manual reconnect so a restarted server is picked up.
    if (source && source.readyState === EventSource.CLOSED) {
      source = null;
      clearTimeout(reconnectTimer);
      reconnectTimer = setTimeout(connect, 2000);
    }
  };
}

/** Subscribes to a push channel; returns an unsubscribe function. */
export function onPush<T>(channel: (typeof PUSH_CHANNELS)[number], handler: (payload: T) => void): () => void {
  connect();
  let set = handlers.get(channel);
  if (!set) {
    set = new Set();
    handlers.set(channel, set);
  }
  set.add(handler as Handler);
  return () => {
    set.delete(handler as Handler);
  };
}
