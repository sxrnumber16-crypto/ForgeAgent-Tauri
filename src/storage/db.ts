import { Database } from "bun:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { LIMITS } from "../shared/limits.js";

export type AuditKind = "tool_call" | "approval" | "session";

export interface AuditEventInput {
  sessionId?: string;
  kind: AuditKind;
  tool?: string;
  /** Short, secret-free summary. Never put file contents or keys here. */
  summary: string;
  ok?: boolean;
  detail?: unknown;
}

export interface AuditEvent extends Required<Omit<AuditEventInput, "detail">> {
  id: number;
  ts: string;
  detail: string | null;
}

export interface SessionInfo {
  id: string;
  createdAt: string;
  workspaceRoot: string | null;
  title: string | null;
  /** Parent session id for subagent (task tool) child sessions (v1.5). */
  parentSessionId: string | null;
}

function toAuditEvent(r: unknown): AuditEvent {
  const row = r as Record<string, unknown>;
  return {
    id: Number(row["id"]),
    sessionId: (row["session_id"] as string | null) ?? "",
    ts: String(row["ts"]),
    kind: row["kind"] as AuditKind,
    tool: (row["tool"] as string | null) ?? "",
    summary: String(row["summary"]),
    ok: row["ok"] === null ? false : Number(row["ok"]) === 1,
    detail: (row["detail"] as string | null) ?? null,
  };
}

function toSessionInfo(r: unknown): SessionInfo {
  const row = r as Record<string, unknown>;
  return {
    id: String(row["id"]),
    createdAt: String(row["created_at"]),
    workspaceRoot: (row["workspace_root"] as string | null) ?? null,
    title: (row["title"] as string | null) ?? null,
    parentSessionId: (row["parent_session_id"] as string | null) ?? null,
  };
}

const MIGRATIONS: string[] = [
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY,
     created_at TEXT NOT NULL,
     workspace_root TEXT,
     title TEXT
   );
   CREATE TABLE IF NOT EXISTS audit_events (
     id INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id TEXT,
     ts TEXT NOT NULL,
     kind TEXT NOT NULL,
     tool TEXT,
     summary TEXT NOT NULL,
     ok INTEGER,
     detail TEXT
   );
   CREATE TABLE IF NOT EXISTS settings (
     key TEXT PRIMARY KEY,
     value TEXT
   );`,
  // v1.4: full session messages, so a session can be RESUMED with its
  // conversation intact. One row per session (the whole transcript as
  // bounded JSON), replaced wholesale after each run. Sessions created
  // before v1.4 simply have no row — resume reports that honestly.
  `CREATE TABLE IF NOT EXISTS session_messages (
     session_id TEXT PRIMARY KEY,
     messages TEXT NOT NULL,
     updated_at TEXT NOT NULL
   );`,
  // v1.5: subagent child sessions link to their parent session. SQLite
  // has no ADD COLUMN IF NOT EXISTS, so this migration is applied
  // best-effort (see the constructor): a duplicate-column error on an
  // already-migrated database is expected and ignored.
  `ALTER TABLE sessions ADD COLUMN parent_session_id TEXT;`,
  // v1.6: checkpoint records. Manual checkpoints (the agent-initiated
  // create_checkpoint tool) and per-turn AUTO checkpoints both land
  // here; auto rows carry the label auto/<sessionId>/<turn> and are
  // pruned to the newest 20 per workspace. The snapshot itself lives
  // in git (a ref) or under .forgeagent/checkpoints/ (a backup) — this
  // table is only the index the Undo button and pruning read.
  `CREATE TABLE IF NOT EXISTS checkpoints (
     id TEXT PRIMARY KEY,
     session_id TEXT,
     workspace_root TEXT NOT NULL,
     label TEXT NOT NULL,
     kind TEXT NOT NULL,
     ref TEXT,
     location TEXT,
     auto INTEGER NOT NULL DEFAULT 0,
     created_at TEXT NOT NULL
   );`,
  // v1.7 (Tauri): the sequence number of the newest session event whose
  // effects are reflected in the stored transcript. Lets a re-attaching
  // client load messages, then replay only the events after this point
  // — no gaps, no double-apply. Best-effort ALTER like the v1.5 one.
  `ALTER TABLE session_messages ADD COLUMN last_event_seq INTEGER NOT NULL DEFAULT 0;`,
  // v1.7 (Tauri): the persisted per-session EVENT LOG. Every agent
  // event, approval ask/answer, question ask/answer and run completion
  // is appended AS IT HAPPENS with a global monotonic sequence number,
  // so any client (a remounted UI, a reconnected SSE stream, the CLI)
  // can replay exactly what it missed. This is the durability layer
  // that makes navigation away from a running session lossless.
  `CREATE TABLE IF NOT EXISTS session_events (
     seq INTEGER PRIMARY KEY AUTOINCREMENT,
     session_id TEXT NOT NULL,
     run_id TEXT,
     channel TEXT NOT NULL,
     payload TEXT NOT NULL,
     ts TEXT NOT NULL
   );
   CREATE INDEX IF NOT EXISTS idx_session_events_session_seq
     ON session_events(session_id, seq);`,
];

/** One row of the persisted session event log (v1.7/Tauri). */
export interface SessionEventRecord {
  seq: number;
  sessionId: string;
  runId: string | null;
  /** Push channel the event was emitted on (agent:event, agent:done, …). */
  channel: string;
  /** The push payload, parsed back from JSON. */
  payload: unknown;
  ts: string;
}

/** Newest events kept per session in the log; older ones are pruned. */
const MAX_SESSION_EVENTS = 10_000;

/** One recorded checkpoint (v1.6): the index row for a git ref or backup. */
export interface CheckpointRecord {
  id: string;
  sessionId: string | null;
  workspaceRoot: string;
  /** "manual" for tool-created checkpoints; auto/<sessionId>/<turn> for per-turn ones. */
  label: string;
  kind: "git" | "backup";
  /** Git checkpoints: the refs/forgeagent/checkpoints/<id> ref. */
  ref: string | null;
  /** Backup checkpoints: the workspace-relative .forgeagent/checkpoints/<id> path. */
  location: string | null;
  auto: boolean;
  createdAt: string;
}

function toCheckpointRecord(r: unknown): CheckpointRecord {
  const row = r as Record<string, unknown>;
  return {
    id: String(row["id"]),
    sessionId: (row["session_id"] as string | null) ?? null,
    workspaceRoot: String(row["workspace_root"]),
    label: String(row["label"]),
    kind: row["kind"] === "backup" ? "backup" : "git",
    ref: (row["ref"] as string | null) ?? null,
    location: (row["location"] as string | null) ?? null,
    auto: Number(row["auto"] ?? 0) === 1,
    createdAt: String(row["created_at"]),
  };
}

/** One persisted conversation message (v1.4). Mirrors ChatMessage. */
export interface StoredMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  images?: string[];
  toolCallId?: string;
  name?: string;
}

/**
 * SQLite persistence via Bun's built-in bun:sqlite (no native dependency).
 * Stores sessions, audit events, settings, and — since v1.4 — the session
 * conversation transcripts that make resume possible (bounded per message
 * and per session; tool results were already truncated by the agent loop
 * before they ever reach this layer). API keys are never written here.
 */
export class ForgeStore {
  private readonly db: Database;
  /** The path this store was opened with (":memory:" for ephemeral stores). */
  readonly path: string;

  constructor(dbPath: string) {
    this.path = dbPath;
    if (dbPath !== ":memory:") {
      mkdirSync(dirname(dbPath), { recursive: true });
    }
    this.db = new Database(dbPath);
    for (const m of MIGRATIONS) {
      try {
        this.db.exec(m);
      } catch (err) {
        // Only the v1.5 ALTER is re-runnable-unsafe; anything else is real.
        if (!/duplicate column/i.test(err instanceof Error ? err.message : String(err))) throw err;
      }
    }
  }

  createSession(
    workspaceRoot: string,
    title?: string,
    opts: { parentSessionId?: string } = {},
  ): string {
    const id = randomUUID();
    this.db
      .prepare(
        "INSERT INTO sessions (id, created_at, workspace_root, title, parent_session_id) VALUES (?, ?, ?, ?, ?)",
      )
      .run(
        id,
        new Date().toISOString(),
        workspaceRoot,
        title ?? null,
        opts.parentSessionId ?? null,
      );
    this.recordAudit({
      sessionId: id,
      kind: "session",
      summary: opts.parentSessionId
        ? `Subagent session started for ${workspaceRoot} (parent session ${opts.parentSessionId})`
        : `Session started for ${workspaceRoot}`,
      ok: true,
    });
    return id;
  }

  recordAudit(ev: AuditEventInput): number {
    let detail: string | null = null;
    if (ev.detail !== undefined) {
      detail = JSON.stringify(ev.detail).slice(0, LIMITS.maxAuditDetailChars);
    }
    const info = this.db
      .prepare(
        "INSERT INTO audit_events (session_id, ts, kind, tool, summary, ok, detail) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        ev.sessionId ?? null,
        new Date().toISOString(),
        ev.kind,
        ev.tool ?? null,
        ev.summary.slice(0, 500),
        ev.ok === undefined ? null : ev.ok ? 1 : 0,
        detail,
      );
    return Number(info.lastInsertRowid);
  }

  listAudit(sessionId?: string): AuditEvent[] {
    const rows = sessionId
      ? this.db
          .prepare("SELECT * FROM audit_events WHERE session_id = ? ORDER BY id ASC")
          .all(sessionId)
      : this.db.prepare("SELECT * FROM audit_events ORDER BY id ASC").all();
    return rows.map(toAuditEvent);
  }

  /** Most recent audit events first, bounded (for activity/history UIs). */
  listAuditRecent(limit: number): AuditEvent[] {
    const lim = Math.max(1, Math.min(Math.floor(limit) || 1, 1000));
    const rows = this.db.prepare("SELECT * FROM audit_events ORDER BY id DESC LIMIT ?").all(lim);
    return rows.map(toAuditEvent);
  }

  /** All recorded sessions, newest first. */
  listSessions(): SessionInfo[] {
    const rows = this.db
      .prepare("SELECT * FROM sessions ORDER BY created_at DESC, rowid DESC")
      .all();
    return rows.map(toSessionInfo);
  }

  getSession(id: string): SessionInfo | null {
    const row = this.db.prepare("SELECT * FROM sessions WHERE id = ?").get(id);
    return row ? toSessionInfo(row) : null;
  }

  /**
   * Permanently deletes a session: its row, stored transcript, event
   * log, and checkpoint index rows. Audit events are NOT deleted —
   * they are the app-level trail (history:clear wipes those) and a
   * deletion is itself audited by the caller. Returns false when no
   * such session exists.
   */
  deleteSession(id: string): boolean {
    const tx = this.db.transaction(() => {
      this.db.prepare("DELETE FROM session_messages WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM session_events WHERE session_id = ?").run(id);
      this.db.prepare("DELETE FROM checkpoints WHERE session_id = ?").run(id);
      const res = this.db.prepare("DELETE FROM sessions WHERE id = ?").run(id);
      return res.changes > 0;
    });
    return tx();
  }

  /**
   * Persists a session's conversation (v1.4), replacing any previous
   * copy. Bounded: at most LIMITS.maxStoredSessionMessages messages,
   * each content capped at LIMITS.maxStoredMessageChars; system
   * messages are dropped (the system prompt is rebuilt per run).
   * Returns how many messages were stored.
   */
  saveSessionMessages(
    sessionId: string,
    messages: StoredMessage[],
    lastEventSeq = 0,
  ): number {
    const kept = messages
      .filter((m) => m.role !== "system")
      .slice(-LIMITS.maxStoredSessionMessages)
      .map((m) => ({
        role: m.role,
        content: m.content.slice(0, LIMITS.maxStoredMessageChars),
        ...(m.images && m.images.length > 0 ? { images: m.images.slice(0, 4) } : {}),
        ...(m.toolCallId ? { toolCallId: m.toolCallId } : {}),
        ...(m.name ? { name: m.name } : {}),
      }));
    this.db
      .prepare(
        "INSERT INTO session_messages (session_id, messages, updated_at, last_event_seq) VALUES (?, ?, ?, ?) " +
          "ON CONFLICT(session_id) DO UPDATE SET messages = excluded.messages, updated_at = excluded.updated_at, last_event_seq = excluded.last_event_seq",
      )
      .run(sessionId, JSON.stringify(kept), new Date().toISOString(), lastEventSeq);
    return kept.length;
  }

  /**
   * The event-log sequence the stored transcript is current through
   * (v1.7/Tauri): a re-attaching client replays events AFTER this seq.
   * 0 when no transcript row exists.
   */
  sessionMessagesSeq(sessionId: string): number {
    const row = this.db
      .prepare("SELECT last_event_seq FROM session_messages WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    return row ? Number(row["last_event_seq"] ?? 0) : 0;
  }

  // ---- session event log (v1.7/Tauri) ----------------------------------

  /**
   * Appends one event to the session's persisted log and returns its
   * sequence number. Called as events happen (never batched to run
   * end), so a crash or a vanished client loses nothing. Payloads are
   * bounded by construction upstream (tool details are capped in the
   * agent loop; approval diffs are capped by the diff bound).
   */
  appendSessionEvent(
    sessionId: string,
    runId: string | null,
    channel: string,
    payload: unknown,
  ): number {
    const info = this.db
      .prepare(
        "INSERT INTO session_events (session_id, run_id, channel, payload, ts) VALUES (?, ?, ?, ?, ?)",
      )
      .run(sessionId, runId, channel, JSON.stringify(payload), new Date().toISOString());
    const seq = Number(info.lastInsertRowid);
    if (seq % 500 === 0) this.pruneSessionEvents(sessionId);
    return seq;
  }

  /** Events for one session after `sinceSeq`, oldest first, bounded. */
  listSessionEvents(sessionId: string, sinceSeq = 0, limit = 1000): SessionEventRecord[] {
    const lim = Math.max(1, Math.min(Math.floor(limit) || 1, 5000));
    const rows = this.db
      .prepare(
        "SELECT * FROM session_events WHERE session_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?",
      )
      .all(sessionId, Math.max(0, Math.floor(sinceSeq) || 0), lim);
    return rows.map((r) => {
      const row = r as Record<string, unknown>;
      let payload: unknown = null;
      try {
        payload = JSON.parse(String(row["payload"]));
      } catch {
        payload = null;
      }
      return {
        seq: Number(row["seq"]),
        sessionId: String(row["session_id"]),
        runId: (row["run_id"] as string | null) ?? null,
        channel: String(row["channel"]),
        payload,
        ts: String(row["ts"]),
      };
    });
  }

  /** The newest sequence number logged for a session (0 when none). */
  latestSessionEventSeq(sessionId: string): number {
    const row = this.db
      .prepare("SELECT MAX(seq) AS max_seq FROM session_events WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    const v = row?.["max_seq"];
    return typeof v === "number" ? v : 0;
  }

  /** Keeps only the newest MAX_SESSION_EVENTS rows for a session. */
  private pruneSessionEvents(sessionId: string): void {
    this.db
      .prepare(
        "DELETE FROM session_events WHERE session_id = ? AND seq <= " +
          "(SELECT seq FROM session_events WHERE session_id = ? ORDER BY seq DESC LIMIT 1 OFFSET ?)",
      )
      .run(sessionId, sessionId, MAX_SESSION_EVENTS);
  }

  /**
   * The stored conversation for a session (v1.4), or null when none was
   * ever stored (sessions from before v1.4, or sessions with no runs).
   * Corrupt rows read as null — resume then reports the audit-only case.
   */
  loadSessionMessages(sessionId: string): StoredMessage[] | null {
    const row = this.db
      .prepare("SELECT messages FROM session_messages WHERE session_id = ?")
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row || typeof row["messages"] !== "string") return null;
    try {
      const parsed = JSON.parse(row["messages"]) as unknown;
      if (!Array.isArray(parsed)) return null;
      const out: StoredMessage[] = [];
      for (const entry of parsed) {
        if (typeof entry !== "object" || entry === null) continue;
        const rec = entry as Record<string, unknown>;
        const role = rec["role"];
        if (role !== "user" && role !== "assistant" && role !== "tool") continue;
        if (typeof rec["content"] !== "string") continue;
        out.push({
          role,
          content: rec["content"],
          ...(Array.isArray(rec["images"])
            ? { images: rec["images"].filter((x): x is string => typeof x === "string") }
            : {}),
          ...(typeof rec["toolCallId"] === "string" ? { toolCallId: rec["toolCallId"] } : {}),
          ...(typeof rec["name"] === "string" ? { name: rec["name"] } : {}),
        });
      }
      return out;
    } catch {
      return null;
    }
  }

  /** True when a session has a stored conversation to resume (v1.4). */
  hasSessionMessages(sessionId: string): boolean {
    const row = this.db
      .prepare("SELECT session_id FROM session_messages WHERE session_id = ?")
      .get(sessionId);
    return row != null;
  }

  // ---- checkpoints (v1.6) ---------------------------------------------

  recordCheckpoint(rec: Omit<CheckpointRecord, "createdAt"> & { createdAt?: string }): void {
    this.db
      .prepare(
        "INSERT INTO checkpoints (id, session_id, workspace_root, label, kind, ref, location, auto, created_at) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET label = excluded.label",
      )
      .run(
        rec.id,
        rec.sessionId,
        rec.workspaceRoot,
        rec.label,
        rec.kind,
        rec.ref,
        rec.location,
        rec.auto ? 1 : 0,
        rec.createdAt ?? new Date().toISOString(),
      );
  }

  getCheckpoint(id: string): CheckpointRecord | null {
    const row = this.db.prepare("SELECT * FROM checkpoints WHERE id = ?").get(id);
    return row ? toCheckpointRecord(row) : null;
  }

  /**
   * Checkpoint records, newest first. Filters combine: by workspace,
   * by session, and auto-only (the per-turn safety net).
   */
  listCheckpoints(opts: {
    workspaceRoot?: string;
    sessionId?: string;
    autoOnly?: boolean;
  }): CheckpointRecord[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (opts.workspaceRoot !== undefined) {
      clauses.push("workspace_root = ?");
      params.push(opts.workspaceRoot);
    }
    if (opts.sessionId !== undefined) {
      clauses.push("session_id = ?");
      params.push(opts.sessionId);
    }
    if (opts.autoOnly) clauses.push("auto = 1");
    const where = clauses.length > 0 ? ` WHERE ${clauses.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`SELECT * FROM checkpoints${where} ORDER BY created_at DESC, rowid DESC`)
      .all(...params);
    return rows.map(toCheckpointRecord);
  }

  deleteCheckpointRecord(id: string): boolean {
    const info = this.db.prepare("DELETE FROM checkpoints WHERE id = ?").run(id);
    return Number(info.changes) > 0;
  }

  /**
   * Deletes ALL stored history (sessions, audit events, and stored
   * session messages). Settings are kept — they are configuration, not
   * history. Returns what was removed.
   */
  clearHistory(): { sessions: number; auditEvents: number } {
    const audit = this.db.prepare("DELETE FROM audit_events").run();
    this.db.prepare("DELETE FROM session_messages").run();
    this.db.prepare("DELETE FROM session_events").run();
    const sessions = this.db.prepare("DELETE FROM sessions").run();
    return { sessions: Number(sessions.changes), auditEvents: Number(audit.changes) };
  }

  setSetting(key: string, value: string): void {
    this.db
      .prepare(
        "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
      )
      .run(key, value);
  }

  getSetting(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM settings WHERE key = ?").get(key) as
      Record<string, unknown> | undefined;
    if (!row) return null;
    const v = row["value"];
    return typeof v === "string" ? v : null;
  }

  close(): void {
    this.db.close();
  }
}
