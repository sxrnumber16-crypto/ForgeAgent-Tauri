import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LIMITS, truncateText } from "../shared/limits.js";

/**
 * Bundled skills (v1.2). A skill is a folder `<name>/SKILL.md` with YAML
 * frontmatter (`name`, `description`) and a markdown body of concrete
 * instructions — the same shape public skill collections use
 * (e.g. github.com/anthropics/skills). ForgeAgent ships its own original
 * skills for app and web development under the repo's top-level
 * `skills/` directory; electron-builder copies that folder into the
 * packaged app as an extra resource.
 *
 * The model can only ever load a skill whose frontmatter name appears
 * in the scanned set for the configured directory — the name is looked
 * up in the scan result, never used as a filesystem path, so traversal
 * out of the skills directory is impossible by construction.
 */
export interface SkillInfo {
  name: string;
  description: string;
}

export interface ScannedSkill extends SkillInfo {
  /** The markdown body (frontmatter removed). */
  body: string;
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,80}$/;

/**
 * Parses one SKILL.md document. Frontmatter is the small YAML subset the
 * skill format uses: `key: value` lines between `---` markers. Returns
 * null for anything malformed (no frontmatter, missing/invalid name or
 * description, empty body) — a broken skill file is skipped, never
 * half-loaded.
 */
export function parseSkillMarkdown(content: string): ScannedSkill | null {
  const text = content.replace(/\r\n/g, "\n");
  if (!text.startsWith("---\n")) return null;
  const end = text.indexOf("\n---", 4);
  if (end === -1) return null;
  const front = text.slice(4, end);
  const body = text.slice(end + 4).replace(/^\n+/, "");
  const fields = new Map<string, string>();
  for (const line of front.split("\n")) {
    const m = /^([a-zA-Z][a-zA-Z0-9_-]*):\s*(.*)$/.exec(line);
    if (!m) continue;
    let value = (m[2] as string).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    fields.set((m[1] as string).toLowerCase(), value);
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  if (!SKILL_NAME.test(name)) return null;
  if (!description || body.trim().length === 0) return null;
  return { name, description, body: body.trim() };
}

/**
 * Scans a skills directory: one subfolder per skill, each holding a
 * SKILL.md. A missing/unreadable directory yields an empty list (skills
 * are an enhancement, not a startup requirement). Results are sorted by
 * name; duplicate names keep the first folder in directory order.
 */
export async function scanSkills(dir: string): Promise<ScannedSkill[]> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: ScannedSkill[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    if (!entry.isDirectory() || !SKILL_NAME.test(entry.name)) continue;
    let content: string;
    try {
      content = await readFile(join(dir, entry.name, "SKILL.md"), "utf8");
    } catch {
      continue;
    }
    const parsed = parseSkillMarkdown(content);
    if (!parsed || seen.has(parsed.name)) continue;
    seen.add(parsed.name);
    out.push(parsed);
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

/** Name + description for every skill in the directory. */
export async function listSkills(dir: string): Promise<SkillInfo[]> {
  return (await scanSkills(dir)).map(({ name, description }) => ({ name, description }));
}

/**
 * Loads one skill's body by EXACT name, validated against the scanned
 * set for this directory. Returns null when the name is not a scanned
 * skill (including any traversal attempt — such a string is simply not
 * in the set). The body is capped at LIMITS.maxSkillBodyChars with a
 * truncation note appended when it had to be cut.
 */
export async function readSkillBody(
  dir: string,
  name: string,
): Promise<{ name: string; description: string; body: string; truncated: boolean } | null> {
  const skills = await scanSkills(dir);
  const found = skills.find((s) => s.name === name);
  if (!found) return null;
  const { text, truncated } = truncateText(found.body, LIMITS.maxSkillBodyChars);
  return {
    name: found.name,
    description: found.description,
    body: truncated
      ? `${text}\n[skill body truncated at ${LIMITS.maxSkillBodyChars} characters]`
      : text,
    truncated,
  };
}

/**
 * Resolves the default skills directory when the host does not inject
 * one (the CLI; tests): the FORGEAGENT_SKILLS_DIR override first, then
 * the repo layout — this module lives in src/skills (dev/test) or
 * dist/skills (built CLI), both exactly two levels below the repo root
 * that holds skills/ — then a skills/ folder under the working
 * directory. Falls back to the repo-layout path even when it does not
 * exist (scanning it simply yields no skills).
 */
export function defaultSkillsDir(): string {
  const override = process.env["FORGEAGENT_SKILLS_DIR"];
  if (override) return override;
  const repoLayout = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "skills");
  if (existsSync(repoLayout)) return repoLayout;
  const cwdLayout = join(process.cwd(), "skills");
  if (existsSync(cwdLayout)) return cwdLayout;
  return repoLayout;
}
