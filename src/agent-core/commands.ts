import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { LIMITS } from "../shared/limits.js";

/**
 * Slash commands (v1.5): user-defined prompt templates as Markdown
 * files in `<workspace>/.forgeagent/commands/*.md` and
 * `~/.forgeagent/commands/*.md`. The file name (minus .md) is the
 * command name; frontmatter carries a `description`; the body is the
 * prompt template, with `$ARGUMENTS` replaced by whatever the user
 * typed after the command name. A workspace command shadows a global
 * command of the same name. Malformed files are skipped, never fatal.
 */
export interface SlashCommand {
  name: string;
  description: string;
  /** The prompt template body (frontmatter removed). */
  body: string;
  source: "workspace" | "global";
  /** Absolute path of the defining file. */
  path: string;
}

const COMMAND_NAME = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,60}$/;

export function parseCommandMarkdown(
  name: string,
  content: string,
  source: SlashCommand["source"],
  path: string,
): SlashCommand | null {
  if (!COMMAND_NAME.test(name)) return null;
  const text = content.replace(/\r\n/g, "\n");
  let description = "";
  let body = text;
  if (text.startsWith("---\n")) {
    const end = text.indexOf("\n---", 4);
    if (end !== -1) {
      const front = text.slice(4, end);
      body = text.slice(end + 4).replace(/^\n+/, "");
      for (const line of front.split("\n")) {
        const m = /^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/.exec(line);
        if (m && (m[1] as string).toLowerCase() === "description") {
          let value = (m[2] as string).trim();
          if (
            (value.startsWith('"') && value.endsWith('"')) ||
            (value.startsWith("'") && value.endsWith("'"))
          ) {
            value = value.slice(1, -1);
          }
          description = value;
        }
      }
    }
  }
  body = body.trim();
  if (!body) return null;
  if (!description) {
    description =
      body
        .split("\n")[0]
        ?.replace(/^#+\s*/, "")
        .slice(0, 120) ?? "";
  }
  return { name, description, body: body.slice(0, LIMITS.maxSlashCommandChars), source, path };
}

async function scanCommandDir(
  dir: string,
  source: SlashCommand["source"],
): Promise<SlashCommand[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: SlashCommand[] = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".md")) continue;
    const name = entry.name.slice(0, -".md".length);
    if (!COMMAND_NAME.test(name)) continue;
    try {
      const content = await readFile(join(dir, entry.name), "utf8");
      const parsed = parseCommandMarkdown(name, content, source, join(dir, entry.name));
      if (parsed) out.push(parsed);
    } catch {
      continue;
    }
  }
  return out;
}

/**
 * Discovers all slash commands for a workspace: global
 * (`~/.forgeagent/commands`) first, then workspace
 * (`<workspace>/.forgeagent/commands`) — workspace wins name clashes.
 * Sorted by name.
 */
export async function discoverCommands(
  workspaceRoot: string,
  opts: { homeDir?: string } = {},
): Promise<SlashCommand[]> {
  const home = opts.homeDir ?? homedir();
  const byName = new Map<string, SlashCommand>();
  for (const c of await scanCommandDir(join(home, ".forgeagent", "commands"), "global")) {
    byName.set(c.name, c);
  }
  for (const c of await scanCommandDir(
    join(workspaceRoot, ".forgeagent", "commands"),
    "workspace",
  )) {
    byName.set(c.name, c);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Expands a command template with the user's arguments: every
 * `$ARGUMENTS` placeholder is replaced; when the template has no
 * placeholder and arguments were given, they are appended as a
 * trailing paragraph so nothing the user typed is silently dropped.
 */
export function expandCommand(command: SlashCommand, args: string): string {
  const trimmed = args.trim();
  if (command.body.includes("$ARGUMENTS")) {
    return command.body.replaceAll("$ARGUMENTS", trimmed);
  }
  return trimmed ? `${command.body}\n\n${trimmed}` : command.body;
}
