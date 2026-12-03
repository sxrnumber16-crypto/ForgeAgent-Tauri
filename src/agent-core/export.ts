import { ForgeError } from "../shared/errors.js";
import type { ForgeStore } from "../storage/db.js";

/**
 * Session export (v1.6): renders one stored session as a Markdown
 * document (conversation + tool summary) or as structured JSON, for
 * the user to save wherever they pick in the save dialog. Everything
 * comes from the local store — the stored conversation (v1.4) and the
 * audit trail. A session with no stored messages exports honestly:
 * the conversation section says so and the audit summary still ships.
 */

export type ExportFormat = "markdown" | "json";

export interface SessionExport {
  filename: string;
  content: string;
  format: ExportFormat;
}

interface ToolSummaryRow {
  name: string;
  calls: number;
  ok: number;
  failed: number;
}

function toolSummary(store: ForgeStore, sessionId: string): ToolSummaryRow[] {
  const byName = new Map<string, ToolSummaryRow>();
  for (const ev of store.listAudit(sessionId)) {
    if (ev.kind !== "tool_call" || !ev.tool) continue;
    const row = byName.get(ev.tool) ?? { name: ev.tool, calls: 0, ok: 0, failed: 0 };
    row.calls++;
    if (ev.ok) row.ok++;
    else row.failed++;
    byName.set(ev.tool, row);
  }
  return [...byName.values()].sort((a, b) => b.calls - a.calls || a.name.localeCompare(b.name));
}

export function buildSessionExport(
  store: ForgeStore,
  sessionId: string,
  format: ExportFormat,
): SessionExport {
  const session = store.getSession(sessionId);
  if (!session) {
    throw new ForgeError("NOT_FOUND", `No stored session with id ${sessionId}.`);
  }
  const messages = store.loadSessionMessages(sessionId) ?? [];
  const tools = toolSummary(store, sessionId);
  const exportedAt = new Date().toISOString();
  const stamp = exportedAt.slice(0, 10);
  const base = `forgeagent-session-${sessionId.slice(0, 8)}-${stamp}`;

  if (format === "json") {
    const doc = {
      app: "ForgeAgent",
      exportVersion: 1,
      exportedAt,
      session: {
        id: session.id,
        createdAt: session.createdAt,
        workspaceRoot: session.workspaceRoot,
        title: session.title,
        parentSessionId: session.parentSessionId,
      },
      messages: messages.map((m) => ({
        role: m.role,
        content: m.content,
        ...(m.name ? { name: m.name } : {}),
      })),
      toolSummary: tools,
    };
    return { filename: `${base}.json`, content: JSON.stringify(doc, null, 2), format };
  }

  const lines: string[] = [];
  lines.push(`# ForgeAgent session ${session.id.slice(0, 8)}`);
  lines.push("");
  lines.push(`- Session id: ${session.id}`);
  lines.push(`- Created: ${session.createdAt}`);
  if (session.workspaceRoot) lines.push(`- Workspace: ${session.workspaceRoot}`);
  if (session.title) lines.push(`- Title: ${session.title}`);
  if (session.parentSessionId) lines.push(`- Parent session: ${session.parentSessionId}`);
  lines.push(`- Exported: ${exportedAt}`);
  lines.push("");
  lines.push("## Tool summary");
  lines.push("");
  if (tools.length === 0) {
    lines.push("No tool calls were recorded for this session.");
  } else {
    lines.push("| Tool | Calls | OK | Failed |");
    lines.push("| --- | ---: | ---: | ---: |");
    for (const t of tools) lines.push(`| ${t.name} | ${t.calls} | ${t.ok} | ${t.failed} |`);
  }
  lines.push("");
  lines.push("## Conversation");
  lines.push("");
  const convo = messages.filter((m) => m.role === "user" || m.role === "assistant");
  if (convo.length === 0) {
    lines.push(
      "_No stored conversation for this session (it predates v1.4 message storage, or no run completed in it). The tool summary above comes from its audit trail._",
    );
  } else {
    for (const m of convo) {
      lines.push(m.role === "user" ? "### You" : "### ForgeAgent");
      lines.push("");
      lines.push(m.content);
      lines.push("");
    }
  }
  const toolMsgs = messages.filter((m) => m.role === "tool");
  if (toolMsgs.length > 0) {
    lines.push("## Tool results (as stored)");
    lines.push("");
    for (const m of toolMsgs) {
      lines.push(`### ${m.name ?? "tool"}`);
      lines.push("");
      lines.push("```");
      lines.push(m.content);
      lines.push("```");
      lines.push("");
    }
  }
  return { filename: `${base}.md`, content: lines.join("\n"), format };
}
