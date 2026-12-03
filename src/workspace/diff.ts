import { createPatch } from "diff";
import { truncateText } from "../shared/limits.js";
import { LIMITS } from "../shared/limits.js";

/** Real unified diff between two file contents, bounded for display/model use. */
export function unifiedDiff(
  path: string,
  before: string,
  after: string,
): { diff: string; truncated: boolean } {
  if (before === after) return { diff: "", truncated: false };
  const patch = createPatch(path, before, after, "before", "after");
  const t = truncateText(patch, LIMITS.maxDiffChars);
  return { diff: t.text, truncated: t.truncated };
}
