import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import {
  isExcludedDir,
  isSecretPath,
  resolveInsideWorkspace,
  stripWindowsVerbatimPrefix,
} from "./paths.js";

export interface FileEntry {
  path: string;
  type: "file" | "dir";
  size?: number;
}

export interface DirEntry {
  name: string;
  /** Workspace-relative path (forward slashes). */
  path: string;
  type: "file" | "dir";
  size?: number;
}

export interface ReadResult {
  path: string;
  content: string;
  bytes: number;
  truncated: boolean;
}

export interface SearchMatch {
  path: string;
  line: number;
  text: string;
}

export interface SearchResult {
  matches: SearchMatch[];
  filesScanned: number;
  truncated: boolean;
}

export interface ManifestInfo {
  path: string;
  kind: string;
  content: string;
  truncated: boolean;
}

const MANIFESTS: Array<{ file: string; kind: string }> = [
  { file: "package.json", kind: "node" },
  { file: "composer.json", kind: "php" },
  { file: "Cargo.toml", kind: "rust" },
  { file: "go.mod", kind: "go" },
  { file: "pyproject.toml", kind: "python" },
  { file: "requirements.txt", kind: "python" },
  { file: "pom.xml", kind: "java-maven" },
  { file: "build.gradle", kind: "java-gradle" },
  { file: "build.gradle.kts", kind: "java-gradle" },
  { file: "settings.gradle", kind: "java-gradle" },
  { file: "settings.gradle.kts", kind: "java-gradle" },
  { file: "Gemfile", kind: "ruby" },
  { file: "mix.exs", kind: "elixir" },
];

/**
 * A selected workspace folder. All file operations go through this class and
 * are sandboxed to the canonical root (see paths.ts). Instances are cheap;
 * the root is canonicalised once at open time.
 */
export class Workspace {
  readonly root: string;

  private constructor(root: string) {
    this.root = root;
  }

  static async open(dir: string): Promise<Workspace> {
    let real: string;
    try {
      // Strip any Windows verbatim prefix coming in (folder picker /
      // shell side) and any the OS canonicalisation adds back, so the
      // stored root is one consistent spelling — see paths.ts for why
      // a surviving prefix breaks every containment check downstream.
      real = stripWindowsVerbatimPrefix(await realpath(stripWindowsVerbatimPrefix(dir)));
    } catch {
      throw new ForgeError("WORKSPACE_ERROR", `Workspace folder does not exist: ${dir}`);
    }
    const st = await stat(real);
    if (!st.isDirectory()) {
      throw new ForgeError("WORKSPACE_ERROR", `Workspace path is not a folder: ${dir}`);
    }
    return new Workspace(real);
  }

  /** Resolves and sandbox-checks a user-supplied path (throws ForgeError). */
  resolve(userPath: string): { abs: string; rel: string } {
    return resolveInsideWorkspace(this.root, userPath);
  }

  async listFiles(
    subPath = ".",
    maxEntries: number = LIMITS.maxListEntries,
  ): Promise<{ entries: FileEntry[]; truncated: boolean }> {
    const { abs, rel } = this.resolve(subPath);
    const st = await stat(abs).catch(() => null);
    if (!st) throw new ForgeError("NOT_FOUND", `Path not found in workspace: ${subPath}`);
    if (!st.isDirectory()) {
      throw new ForgeError("NOT_A_FILE", `Path is not a folder: ${subPath}`);
    }
    const entries: FileEntry[] = [];
    let truncated = false;
    const walk = async (dirAbs: string, dirRel: string): Promise<void> => {
      const items = await readdir(dirAbs, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const childRel = dirRel ? `${dirRel}/${item.name}` : item.name;
        if (item.isDirectory()) {
          if (isExcludedDir(item.name)) continue;
          entries.push({ path: childRel, type: "dir" });
          await walk(join(dirAbs, item.name), childRel);
        } else if (item.isFile()) {
          if (isSecretPath(childRel)) continue; // secrets are not even listed
          const s = await stat(join(dirAbs, item.name)).catch(() => null);
          entries.push({ path: childRel, type: "file", ...(s ? { size: s.size } : {}) });
        }
        // Symlinks and special files are intentionally not followed/listed.
      }
    };
    await walk(abs, rel);
    return { entries, truncated };
  }

  /**
   * Lists ONE directory level (for tree UIs that expand lazily), applying
   * exactly the same rules as listFiles: excluded directories are omitted
   * and secret files are not listed at all. Symlinks are not followed.
   */
  async listDir(subPath = "."): Promise<{ path: string; entries: DirEntry[] }> {
    const { abs, rel } = this.resolve(subPath);
    const st = await stat(abs).catch(() => null);
    if (!st) throw new ForgeError("NOT_FOUND", `Path not found in workspace: ${subPath}`);
    if (!st.isDirectory()) {
      throw new ForgeError("NOT_A_FILE", `Path is not a folder: ${subPath}`);
    }
    const items = await readdir(abs, { withFileTypes: true });
    items.sort((a, b) => a.name.localeCompare(b.name));
    const entries: DirEntry[] = [];
    for (const item of items) {
      const childRel = rel ? `${rel}/${item.name}` : item.name;
      if (item.isDirectory()) {
        if (isExcludedDir(item.name)) continue;
        entries.push({ name: item.name, path: childRel, type: "dir" });
      } else if (item.isFile()) {
        if (isSecretPath(childRel)) continue; // secrets are not even listed
        const s = await stat(join(abs, item.name)).catch(() => null);
        entries.push({
          name: item.name,
          path: childRel,
          type: "file",
          ...(s ? { size: s.size } : {}),
        });
      }
      // Symlinks and special files are intentionally not followed/listed.
    }
    return { path: rel, entries };
  }

  async readFile(userPath: string, maxBytes: number = LIMITS.maxReadBytes): Promise<ReadResult> {
    const { abs, rel } = this.resolve(userPath);
    if (isSecretPath(rel)) {
      throw new ForgeError(
        "SECRET_FILE",
        `Refusing to read "${rel}": it matches the secret-file exclusions.`,
      );
    }
    const st = await stat(abs).catch(() => null);
    if (!st) throw new ForgeError("NOT_FOUND", `File not found in workspace: ${userPath}`);
    if (!st.isFile()) throw new ForgeError("NOT_A_FILE", `Path is not a file: ${userPath}`);
    const buf = await readFile(abs);
    if (buf.includes(0)) {
      throw new ForgeError("BINARY_FILE", `Refusing to read binary file as text: ${userPath}`);
    }
    const truncated = buf.length > maxBytes;
    const slice = truncated ? buf.subarray(0, maxBytes) : buf;
    return { path: rel, content: slice.toString("utf8"), bytes: buf.length, truncated };
  }

  async searchFiles(
    query: string,
    maxResults: number = LIMITS.maxSearchResults,
  ): Promise<SearchResult> {
    const needle = query.toLowerCase();
    const { entries } = await this.listFiles(".", LIMITS.maxListEntries);
    const matches: SearchMatch[] = [];
    let filesScanned = 0;
    let truncated = false;
    for (const entry of entries) {
      if (entry.type !== "file") continue;
      if (entry.size !== undefined && entry.size > LIMITS.maxSearchFileBytes) continue;
      let content: string;
      try {
        const r = await this.readFile(entry.path, LIMITS.maxSearchFileBytes);
        content = r.content;
      } catch {
        continue; // binary or unreadable files are skipped, never fatal
      }
      filesScanned++;
      const lines = content.split("\n");
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i] ?? "";
        if (line.toLowerCase().includes(needle)) {
          if (matches.length >= maxResults) {
            truncated = true;
            break;
          }
          matches.push({
            path: entry.path,
            line: i + 1,
            text: line.slice(0, LIMITS.maxSearchLineChars),
          });
        }
      }
      if (truncated) break;
    }
    return { matches, filesScanned, truncated };
  }

  async readManifests(): Promise<{ manifests: ManifestInfo[]; projectTypes: string[] }> {
    const manifests: ManifestInfo[] = [];
    const types = new Set<string>();
    for (const m of MANIFESTS) {
      try {
        const r = await this.readFile(m.file, 32 * 1024);
        manifests.push({ path: m.file, kind: m.kind, content: r.content, truncated: r.truncated });
        types.add(m.kind);
      } catch {
        // Manifest simply not present — that is normal, not an error.
      }
    }
    return { manifests, projectTypes: [...types] };
  }

  /** Workspace-relative path for an absolute path already proven inside. */
  relative(abs: string): string {
    return relative(this.root, stripWindowsVerbatimPrefix(abs)).split(sep).join("/");
  }

  /**
   * Reads a file at an ALREADY-APPROVED absolute path outside the
   * workspace (v1.2 outside-access flow). The caller (a file tool) must
   * have obtained the user's outside_access approval before calling
   * this. The secret-file refusal is re-checked here by basename as
   * defence in depth: it holds even for approved outside paths.
   */
  async readFileAt(abs: string, maxBytes: number = LIMITS.maxReadBytes): Promise<ReadResult> {
    if (isSecretPath(abs)) {
      throw new ForgeError(
        "SECRET_FILE",
        `Refusing to read "${abs}": it matches the secret-file exclusions. Secret files are refused everywhere; approval cannot override this.`,
      );
    }
    const st = await stat(abs).catch(() => null);
    if (!st) throw new ForgeError("NOT_FOUND", `File not found: ${abs}`);
    if (!st.isFile()) throw new ForgeError("NOT_A_FILE", `Path is not a file: ${abs}`);
    const buf = await readFile(abs);
    if (buf.includes(0)) {
      throw new ForgeError("BINARY_FILE", `Refusing to read binary file as text: ${abs}`);
    }
    const truncated = buf.length > maxBytes;
    const slice = truncated ? buf.subarray(0, maxBytes) : buf;
    return {
      path: abs.split(sep).join("/"),
      content: slice.toString("utf8"),
      bytes: buf.length,
      truncated,
    };
  }

  /**
   * Recursively lists an ALREADY-APPROVED absolute directory outside the
   * workspace (v1.2 outside-access flow), with the same listing hygiene
   * as the in-workspace lister: secret files are never listed, excluded
   * directory names are not walked, symlinks are not followed, and the
   * entry cap applies. Entry paths are absolute (forward slashes).
   */
  async listFilesAt(
    absDir: string,
    maxEntries: number = LIMITS.maxListEntries,
  ): Promise<{ entries: FileEntry[]; truncated: boolean }> {
    const st = await stat(absDir).catch(() => null);
    if (!st) throw new ForgeError("NOT_FOUND", `Path not found: ${absDir}`);
    if (!st.isDirectory()) {
      throw new ForgeError("NOT_A_FILE", `Path is not a folder: ${absDir}`);
    }
    const entries: FileEntry[] = [];
    let truncated = false;
    const walk = async (dirAbs: string): Promise<void> => {
      const items = await readdir(dirAbs, { withFileTypes: true });
      items.sort((a, b) => a.name.localeCompare(b.name));
      for (const item of items) {
        if (entries.length >= maxEntries) {
          truncated = true;
          return;
        }
        const childAbs = join(dirAbs, item.name);
        const childPath = childAbs.split(sep).join("/");
        if (item.isDirectory()) {
          if (isExcludedDir(item.name)) continue;
          entries.push({ path: childPath, type: "dir" });
          await walk(childAbs);
        } else if (item.isFile()) {
          if (isSecretPath(childPath)) continue; // secrets are not even listed
          const s = await stat(childAbs).catch(() => null);
          entries.push({ path: childPath, type: "file", ...(s ? { size: s.size } : {}) });
        }
      }
    };
    await walk(absDir);
    return { entries, truncated };
  }
}
