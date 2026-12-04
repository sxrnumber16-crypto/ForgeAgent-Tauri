import { describe, expect, test } from "bun:test";
import { win32 } from "node:path";
import { stripWindowsVerbatimPrefix } from "../src/workspace/paths.js";

/**
 * The v1.2.1 Windows break, at the string level: when one side of the
 * sandbox containment check carries the verbatim prefix `\\?\` (which
 * Rust-side canonicalisation in the desktop shell / folder picker can
 * produce) and the other side does not, path.relative() cannot find a
 * common root and returns an ABSOLUTE path — so the old isInside()
 * judged every file in the selected workspace "outside" and every
 * tool call was refused. These tests pin the mechanism and the fix's
 * normalisation, using win32 path semantics explicitly so they run
 * identically on every platform.
 */
describe("Windows verbatim-prefix paths", () => {
  test("stripWindowsVerbatimPrefix removes drive and UNC prefixes only", () => {
    expect(stripWindowsVerbatimPrefix("\\\\?\\C:\\Users\\Salman\\project")).toBe(
      "C:\\Users\\Salman\\project",
    );
    expect(stripWindowsVerbatimPrefix("\\\\?\\UNC\\server\\share\\proj")).toBe(
      "\\\\server\\share\\proj",
    );
    expect(stripWindowsVerbatimPrefix("C:\\Users\\Salman\\project")).toBe(
      "C:\\Users\\Salman\\project",
    );
    expect(stripWindowsVerbatimPrefix("/home/salman/project")).toBe("/home/salman/project");
  });

  test("win32 relative() across a prefix mismatch returns an absolute path (the bug)", () => {
    const rel = win32.relative(
      "\\\\?\\C:\\Users\\Salman\\project",
      "C:\\Users\\Salman\\project\\hello.txt",
    );
    expect(win32.isAbsolute(rel)).toBe(true);
  });

  test("after stripping, the same pair resolves inside the workspace", () => {
    const root = stripWindowsVerbatimPrefix("\\\\?\\C:\\Users\\Salman\\project");
    const target = stripWindowsVerbatimPrefix("C:\\Users\\Salman\\project\\hello.txt");
    const rel = win32.relative(root, target);
    expect(rel).toBe("hello.txt");
    expect(win32.isAbsolute(rel)).toBe(false);
  });
});
