import { describe, expect, test } from "bun:test";
import {
  applyEditMatch,
  editMissHint,
  findEditMatches,
  normalizeForMatch,
} from "../src/tools/edit-match.js";

describe("edit matching tiers", () => {
  test("exact match returns original offsets", () => {
    const content = "hello world\nfoo bar\n";
    const r = findEditMatches(content, "foo bar");
    expect(r.tier).toBe("exact");
    expect(r.matches).toEqual([{ start: 12, end: 19 }]);
  });

  test("LF oldText matches a CRLF file and the edit keeps CRLF endings", () => {
    const content = "line one\r\nline two\r\nline three\r\n";
    const r = findEditMatches(content, "line two");
    expect(r.matches.length).toBe(1);
    const after = applyEditMatch(content, r.matches[0]!, "line 2\nsecond row");
    expect(after).toBe("line one\r\nline 2\r\nsecond row\r\nline three\r\n");
  });

  test("smart quotes and dashes match their ASCII oldText (unicode tier)", () => {
    const content = "const s = “hello — world”;\n";
    const r = findEditMatches(content, 'const s = "hello - world";');
    expect(r.tier).toBe("unicode");
    expect(r.matches.length).toBe(1);
    const after = applyEditMatch(content, r.matches[0]!, "const s = 'bye';");
    expect(after).toBe("const s = 'bye';\n");
  });

  test("trailing-whitespace drift matches per line (trailing tier)", () => {
    const content = "if (x) {   \n  go();\t\n}\n";
    const r = findEditMatches(content, "if (x) {\n  go();\n}");
    expect(r.tier).toBe("trailing");
    expect(r.matches.length).toBe(1);
    const after = applyEditMatch(content, r.matches[0]!, "if (y) {\n  stop();\n}");
    expect(after).toBe("if (y) {\n  stop();\n}\n");
  });

  test("multiple occurrences are all reported (caller enforces uniqueness)", () => {
    const r = findEditMatches("a = 1\na = 1\n", "a = 1");
    expect(r.matches.length).toBe(2);
  });

  test("normalizeForMatch is length-preserving", () => {
    const s = "a‘b’ “c” — d e";
    expect(normalizeForMatch(s).length).toBe(s.length);
    expect(normalizeForMatch("“x”")).toBe('"x"');
  });
});

describe("edit miss hints", () => {
  test("reports when newText is already in the file", () => {
    const content = "function main() {\n  return computeValue(42);\n}\n";
    const hint = editMissHint(content, "return computeValue(41);", "return computeValue(42);");
    expect(hint).toContain("already in the file");
  });

  test("shows the closest lines, numbered, for a near miss", () => {
    const content = [
      "import os",
      "def build(name):",
      "      return make(name)",
      "def main():",
      "    pass",
    ].join("\n");
    const hint = editMissHint(content, "def build(name):\n    return make(name)", "x");
    expect(hint).toContain("The closest lines in the file:");
    expect(hint).toContain("2: def build(name):");
  });

  test("no hint for a total miss", () => {
    expect(editMissHint("alpha\nbeta\n", "completely different text here", "y")).toBeUndefined();
  });
});
