/**
 * Find-and-replace matching for propose_file_edit (learned from
 * OpenCode's edit tool, re-implemented in our style; see
 * THIRD-PARTY-NOTICES.md).
 *
 * Models rarely reproduce a file byte-for-byte: on Windows the file is
 * often CRLF while the model emits LF; text copied from docs carries
 * smart quotes or non-breaking spaces; trailing whitespace drifts.
 * Exact-only matching made those edits fail spuriously, so matching is
 * tiered, most precise first:
 *
 *   1. exact          — byte-exact (in the LF view, see below)
 *   2. unicode        — typographic variants normalised (curly quotes,
 *                       dashes, exotic spaces) on both sides
 *   3. trailing       — per-line, ignoring trailing whitespace
 *
 * All matching runs on an LF view of the content with offsets mapped
 * back to the original string, so CRLF files match LF oldText and the
 * replacement preserves the matched region's line endings.
 */

export interface EditMatch {
  /** Offsets into the ORIGINAL content. */
  start: number;
  end: number;
}

export type EditMatchTier = "exact" | "unicode" | "trailing";

export interface EditMatchResult {
  matches: EditMatch[];
  tier: EditMatchTier;
}

/** Length-preserving typographic normalisation (1 char → 1 char). */
export function normalizeForMatch(value: string): string {
  return value
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, "-")
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, " ");
}

function findOccurrences(content: string, search: string): EditMatch[] {
  const result: EditMatch[] = [];
  if (search.length === 0) return result;
  let offset = 0;
  for (;;) {
    const idx = content.indexOf(search, offset);
    if (idx === -1) return result;
    result.push({ start: idx, end: idx + search.length });
    offset = idx + search.length;
  }
}

interface ViewLine {
  start: number;
  /** End including the newline, when present. */
  end: number;
  /** End of the line's text (before any \r or \n). */
  contentEnd: number;
  text: string;
  newline: boolean;
}

function viewLines(view: string): ViewLine[] {
  const lines: ViewLine[] = [];
  let pos = 0;
  while (pos < view.length) {
    const nl = view.indexOf("\n", pos);
    const end = nl === -1 ? view.length : nl + 1;
    const textEnd = nl === -1 ? view.length : nl;
    lines.push({
      start: pos,
      end,
      contentEnd: textEnd,
      text: view.slice(pos, textEnd),
      newline: nl !== -1,
    });
    pos = end;
  }
  return lines;
}

/** Tier 3: whole-line matching, per-line trailing whitespace ignored. */
function findLineOccurrences(view: string, search: string): EditMatch[] {
  const trailingNewline = search.endsWith("\n");
  const expected = search.split("\n");
  if (trailingNewline) expected.pop();
  if (expected.length === 0) return [];
  const lines = viewLines(view);
  const result: EditMatch[] = [];
  for (let i = 0; i + expected.length <= lines.length; i++) {
    const window = lines.slice(i, i + expected.length);
    const ok = window.every(
      (line, j) =>
        normalizeForMatch(line.text.trimEnd()) ===
        normalizeForMatch((expected[j] as string).trimEnd()),
    );
    if (!ok) continue;
    const last = window[window.length - 1] as ViewLine;
    if (trailingNewline && !last.newline) continue;
    const match = {
      start: (window[0] as ViewLine).start,
      end: trailingNewline ? last.end : last.contentEnd,
    };
    // Skip candidates overlapping an already-accepted match.
    if (result.some((m) => m.end > match.start && m.start < match.end)) continue;
    result.push(match);
  }
  return result;
}

/** Number of sorted positions strictly before `offset`. */
function countBefore(positions: number[], offset: number): number {
  let low = 0;
  let high = positions.length;
  while (low < high) {
    const mid = (low + high) >> 1;
    if ((positions[mid] as number) < offset) low = mid + 1;
    else high = mid;
  }
  return low;
}

/** The dominant line ending in text, or fallback when there is none. */
function dominantEnding(text: string, fallback: string): string {
  const crlf = text.split("\r\n").length - 1;
  const lf = text.split("\n").length - 1 - crlf;
  if (crlf === lf) return fallback;
  return crlf > lf ? "\r\n" : "\n";
}

export function findEditMatches(content: string, oldText: string): EditMatchResult {
  const view = content.replaceAll("\r\n", "\n");
  // View offsets of the removed \r characters, for mapping back.
  const removed = [...content.matchAll(/\r\n/g)].map((m, i) => (m.index as number) - i);
  const search = oldText.replaceAll("\r\n", "\n");

  const exact = findOccurrences(view, search);
  const unicode =
    exact.length > 0 ? [] : findOccurrences(normalizeForMatch(view), normalizeForMatch(search));
  const trailing = exact.length > 0 || unicode.length > 0 ? [] : findLineOccurrences(view, search);

  const tier: EditMatchTier =
    exact.length > 0 ? "exact" : unicode.length > 0 ? "unicode" : "trailing";
  const found = exact.length > 0 ? exact : unicode.length > 0 ? unicode : trailing;
  return {
    tier,
    matches: found.map((m) => ({
      start: m.start + countBefore(removed, m.start),
      end: m.end + countBefore(removed, m.end),
    })),
  };
}

/**
 * Builds the full new content for a single accepted match. The
 * replacement's line breaks are converted to the matched region's
 * dominant ending (falling back to the file's), so a CRLF file stays
 * CRLF and an LF file stays LF.
 */
export function applyEditMatch(content: string, match: EditMatch, newText: string): string {
  const region = content.slice(match.start, match.end);
  const ending = dominantEnding(region, dominantEnding(content, "\n"));
  const replacement = newText.replaceAll("\r\n", "\n").replaceAll("\n", ending);
  return content.slice(0, match.start) + replacement + content.slice(match.end);
}

const HINT_LINES = 12;
const HINT_LINE_LENGTH = 200;

/**
 * A short hint for a missed oldText, so the model's next attempt can
 * succeed without re-reading the file: either newText is already there
 * (the edit may already be applied), or the closest lines in the file,
 * numbered, located by whitespace-insensitive line voting (at least
 * half of oldText's distinctive lines must agree on one start line).
 */
export function editMissHint(
  content: string,
  oldText: string,
  newText: string,
): string | undefined {
  const view = content.replaceAll("\r\n", "\n");
  const replacement = newText.replaceAll("\r\n", "\n");
  if (
    replacement.trim().length >= 20 &&
    normalizeForMatch(view).includes(normalizeForMatch(replacement))
  ) {
    return "newText is already in the file, so this edit may already be applied.";
  }
  const key = (line: string) => normalizeForMatch(line).replace(/\s+/g, " ").trim();
  const distinctive = (line: string) => /[\p{L}\p{N}]/u.test(line);
  const lines = view.split("\n");
  const positions = new Map<string, number[]>();
  lines.forEach((line, index) => {
    const value = key(line);
    if (!distinctive(value)) return;
    const found = positions.get(value);
    if (found) found.push(index);
    else positions.set(value, [index]);
  });
  const votes = new Map<number, number>();
  let wanted = 0;
  const searchLines = oldText.replaceAll("\r\n", "\n").split("\n");
  searchLines.forEach((line, offset) => {
    const value = key(line);
    if (!distinctive(value)) return;
    wanted++;
    for (const index of positions.get(value) ?? []) {
      votes.set(index - offset, (votes.get(index - offset) ?? 0) + 1);
    }
  });
  if (wanted === 0) return undefined;
  let bestStart = 0;
  let bestCount = 0;
  for (const [start, count] of votes) {
    if (count > bestCount) {
      bestStart = start;
      bestCount = count;
    }
  }
  if (bestCount === 0 || bestCount * 2 < wanted) return undefined;
  const matched = searchLines.flatMap((line, offset) => {
    const index = bestStart + offset;
    return key(line) !== "" &&
      index >= 0 &&
      index < lines.length &&
      key(lines[index] as string) === key(line)
      ? [index]
      : [];
  });
  if (matched.length === 0) return undefined;
  const from = matched[0] as number;
  const to = Math.min((matched[matched.length - 1] as number) + 1, from + HINT_LINES);
  const shown = lines
    .slice(from, to)
    .map((line, i) => {
      const text = line.length > HINT_LINE_LENGTH ? `${line.slice(0, HINT_LINE_LENGTH)}…` : line;
      return `${from + i + 1}: ${text}`;
    })
    .join("\n");
  return `The closest lines in the file:\n${shown}`;
}
