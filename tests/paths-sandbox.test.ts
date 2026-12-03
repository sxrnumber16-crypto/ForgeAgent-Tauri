import { describe, expect, test } from "bun:test";
import { symlink } from "node:fs/promises";
import { join } from "node:path";
import { ForgeError } from "../src/shared/errors.js";
import {
  isSecretPath,
  lexicalAbsolutePath,
  resolveInsideWorkspace,
} from "../src/workspace/paths.js";
import { makeTempWorkspace } from "./helpers.js";

describe("workspace path sandbox", () => {
  test("resolves a plain relative path inside the workspace", async () => {
    const ws = await makeTempWorkspace({ "src/a.ts": "export {};\n" });
    try {
      const r = resolveInsideWorkspace(ws.root, "src/a.ts");
      expect(r.rel).toBe("src/a.ts");
      expect(r.abs.endsWith(join("src", "a.ts"))).toBe(true);
    } finally {
      await ws.cleanup();
    }
  });

  test("resolves the workspace root itself", async () => {
    const ws = await makeTempWorkspace();
    try {
      const r = resolveInsideWorkspace(ws.root, ".");
      expect(r.rel).toBe("");
    } finally {
      await ws.cleanup();
    }
  });

  test("refuses .. escapes with PATH_ESCAPE", async () => {
    const ws = await makeTempWorkspace();
    try {
      expect(() => resolveInsideWorkspace(ws.root, "../outside.txt")).toThrow(ForgeError);
      try {
        resolveInsideWorkspace(ws.root, "../outside.txt");
      } catch (err) {
        expect((err as ForgeError).code).toBe("PATH_ESCAPE");
      }
    } finally {
      await ws.cleanup();
    }
  });

  test("refuses absolute paths outside the workspace", async () => {
    const ws = await makeTempWorkspace();
    try {
      expect(() => resolveInsideWorkspace(ws.root, "/etc/passwd")).toThrow(ForgeError);
    } finally {
      await ws.cleanup();
    }
  });

  test("refuses null bytes with INVALID_INPUT", async () => {
    const ws = await makeTempWorkspace();
    try {
      try {
        resolveInsideWorkspace(ws.root, "a\0b");
        throw new Error("should have thrown");
      } catch (err) {
        expect((err as ForgeError).code).toBe("INVALID_INPUT");
      }
    } finally {
      await ws.cleanup();
    }
  });

  test("refuses symlink escapes with SYMLINK_ESCAPE", async () => {
    const ws = await makeTempWorkspace({ "real.txt": "x" });
    const outside = await makeTempWorkspace({ "secret.txt": "y" });
    try {
      await symlink(outside.root, join(ws.root, "linkdir"), "dir");
      try {
        resolveInsideWorkspace(ws.root, "linkdir/secret.txt");
        throw new Error("should have thrown");
      } catch (err) {
        expect((err as ForgeError).code).toBe("SYMLINK_ESCAPE");
      }
    } finally {
      await ws.cleanup();
      await outside.cleanup();
    }
  });

  test("lexicalAbsolutePath names an outside path without I/O (approval flow)", async () => {
    const ws = await makeTempWorkspace();
    try {
      const abs = lexicalAbsolutePath(ws.root, "../sibling.txt");
      expect(abs.endsWith("sibling.txt")).toBe(true);
      expect(abs.startsWith(ws.root)).toBe(false);
    } finally {
      await ws.cleanup();
    }
  });
});

describe("secret path classification", () => {
  test("flags env files, keys, and credential stores", () => {
    for (const p of [
      ".env",
      ".env.local",
      "config/.env.production",
      "id_rsa",
      "id_ed25519.pub",
      "certs/server.pem",
      "certs/server.key",
      "credentials",
      "credentials.json",
      "app.secret",
      "bundle.p12",
    ]) {
      expect(isSecretPath(p)).toBe(true);
    }
  });

  test("does not flag ordinary source files", () => {
    for (const p of ["src/index.ts", "README.md", "env.ts", "keyboard.ts", "package.json"]) {
      expect(isSecretPath(p)).toBe(false);
    }
  });
});
