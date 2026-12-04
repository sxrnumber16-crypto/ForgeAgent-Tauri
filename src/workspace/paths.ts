import { realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { ForgeError } from "../shared/errors.js";

/** Directories never walked or listed (PRD FR-01 defaults + our own state dir). */
export const EXCLUDED_DIRS = new Set([
  ".git",
  "node_modules",
  "build",
  ".gradle",
  "dist",
  ".next",
  "out",
  "vendor",
  ".forgeagent",
]);

const SECRET_BASENAMES = /^(credentials)(\..*)?$/;
const SECRET_SUFFIXES = [".key", ".pem", ".p12", ".pfx", ".secret"];

/**
 * True when a workspace-relative path names a secret file that must never be
 * listed as readable, read, searched, or sent to a model (Master Prompt
 * §2.14, PRD §11). Pattern-based and deliberately conservative.
 */
export function isSecretPath(relPath: string): boolean {
  const base = basename(relPath);
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (base.startsWith("id_rsa") || base.startsWith("id_ed25519")) return true;
  if (SECRET_BASENAMES.test(base)) return true;
  return SECRET_SUFFIXES.some((s) => base.toLowerCase().endsWith(s));
}

export function isExcludedDir(name: string): boolean {
  return EXCLUDED_DIRS.has(name);
}

function isInside(root: string, target: string): boolean {
  const rel = relative(stripWindowsVerbatimPrefix(root), stripWindowsVerbatimPrefix(target));
  return rel === "" || (!rel.startsWith(".." + sep) && rel !== ".." && !isAbsolute(rel));
}

/**
 * Removes the Windows verbatim-path prefix (`\\?\C:\…`, `\\?\UNC\…`).
 *
 * Windows canonicalisation produces this prefix in real flows that
 * reach this app: Rust-side path handling in the desktop shell (the
 * folder picker's result, `std::fs::canonicalize`) and Node's own
 * realpath for some path forms. It is poison for containment checks:
 * `path.relative()` between a prefixed and an unprefixed spelling of
 * the SAME folder returns an absolute path, so isInside() concluded
 * "outside" for every file in the selected workspace — the agent
 * could not read, create, or run anything in it (owner report against
 * v1.2.1, Windows). Stripping is unconditional: the prefix is a
 * Windows-only spelling and never begins a real POSIX path.
 */
export function stripWindowsVerbatimPrefix(p: string): string {
  if (p.startsWith("\\\\?\\UNC\\")) return "\\\\" + p.slice(8);
  if (p.startsWith("\\\\?\\")) return p.slice(4);
  return p;
}

export interface ResolvedPath {
  /** Canonical absolute path to use for I/O. */
  abs: string;
  /** Path relative to the workspace root ("" for the root itself). */
  rel: string;
}

/**
 * Lexically resolves a user-supplied path against the root WITHOUT any
 * containment check (v1.2). Used only by the outside-access flow: when
 * resolveInsideWorkspace refuses a path as an escape, the file tools use
 * this to name the exact absolute path in the outside_access approval
 * request. The null-byte refusal applies here too. Nothing may perform
 * I/O on the result before the user approves the outside access.
 */
export function lexicalAbsolutePath(root: string, userPath: string): string {
  if (userPath.includes("\0")) {
    throw new ForgeError(
      "INVALID_INPUT",
      `Path contains a null byte and was rejected: ${JSON.stringify(userPath)}`,
    );
  }
  const clean = stripWindowsVerbatimPrefix(userPath);
  return isAbsolute(clean) ? resolve(clean) : resolve(root, clean);
}

/** True for the two typed refusals that mean "this path is outside". */
export function isEscapeError(err: unknown): boolean {
  return err instanceof ForgeError && (err.code === "PATH_ESCAPE" || err.code === "SYMLINK_ESCAPE");
}

/**
 * Resolves a user/model-supplied path against the canonical workspace root
 * and proves the result stays inside it:
 *  1. Lexical check — `../` or an absolute path outside the root ⇒ PATH_ESCAPE.
 *  2. Canonical check — the realpath of the target (or of its nearest
 *     existing parent, for files not yet created) must stay inside the root;
 *     a symlink leading outside ⇒ SYMLINK_ESCAPE.
 */
export function resolveInsideWorkspace(root: string, userPath: string): ResolvedPath {
  // A null byte can never appear in a real filesystem path; Node's fs APIs
  // reject it with an untyped TypeError deep inside tool execution. Refuse
  // it here, at the choke point, with a typed error (found by the
  // Milestone 5 adversarial suite: propose_file_edit accepted such a path).
  if (userPath.includes("\0")) {
    throw new ForgeError(
      "INVALID_INPUT",
      `Path contains a null byte and was rejected: ${JSON.stringify(userPath)}`,
    );
  }
  const cleanRoot = stripWindowsVerbatimPrefix(root);
  const cleanUser = stripWindowsVerbatimPrefix(userPath);
  const candidate = isAbsolute(cleanUser) ? resolve(cleanUser) : resolve(cleanRoot, cleanUser);
  if (!isInside(cleanRoot, candidate)) {
    throw new ForgeError(
      "PATH_ESCAPE",
      `Path "${userPath}" resolves outside the workspace and was rejected.`,
    );
  }
  // Normalise to forward slashes so tool results and audit records are
  // identical on Windows and POSIX (Windows `relative()` yields backslashes).
  const rel = relative(cleanRoot, candidate).split(sep).join("/");

  let realTarget: string;
  try {
    realTarget = stripWindowsVerbatimPrefix(realpathSync(candidate));
  } catch {
    // Target does not exist yet (new file): canonicalise its parent instead.
    try {
      const realParent = stripWindowsVerbatimPrefix(realpathSync(dirname(candidate)));
      if (!isInside(cleanRoot, realParent)) {
        throw new ForgeError(
          "SYMLINK_ESCAPE",
          `Path "${userPath}" leads outside the workspace through a symlink and was rejected.`,
        );
      }
      realTarget = join(realParent, basename(candidate));
    } catch (err) {
      if (err instanceof ForgeError) throw err;
      // Parent does not exist either: the lexical check above already
      // proved containment; use the lexical candidate.
      realTarget = candidate;
    }
  }
  if (!isInside(cleanRoot, realTarget)) {
    throw new ForgeError(
      "SYMLINK_ESCAPE",
      `Path "${userPath}" leads outside the workspace through a symlink and was rejected.`,
    );
  }
  return { abs: realTarget, rel };
}
