import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { isSecretPath } from "../workspace/paths.js";
import type { Workspace } from "../workspace/workspace.js";

/**
 * Run attachments (v1.3): files inlined into the run context (composer
 * @mentions / text-file attachments) and images sent to the provider as
 * image parts. Secret-file rules apply with full force: a secret file
 * can never be attached — Workspace.readFile refuses it and that typed
 * refusal propagates, so nothing about the file reaches the model.
 */
export type RunAttachment =
  | { kind: "file"; path: string }
  | { kind: "text"; name: string; content: string }
  | { kind: "image"; name: string; dataUrl: string };

export interface ResolvedAttachments {
  /** Text blocks to append to the user message. */
  blocks: string[];
  /** Image data URLs for the user message's image parts. */
  images: string[];
  /** Workspace-relative paths actually inlined (for UI/audit display). */
  files: string[];
  imageNames: string[];
}

const MENTION_RE = /(?:^|\s)@([^\s@]+)/g;

/** Extracts @path tokens from a task string, in order, de-duplicated. */
export function extractMentions(task: string): string[] {
  const out: string[] = [];
  for (const m of task.matchAll(MENTION_RE)) {
    const p = (m[1] as string).replace(/[),.;:]+$/, "");
    if (p && !out.includes(p)) out.push(p);
  }
  return out;
}

export async function resolveAttachments(
  workspace: Workspace,
  task: string,
  attachments: RunAttachment[] = [],
): Promise<ResolvedAttachments> {
  const blocks: string[] = [];
  const images: string[] = [];
  const files: string[] = [];
  const imageNames: string[] = [];

  const inlineFile = async (path: string): Promise<void> => {
    if (files.includes(path)) return;
    if (isSecretPath(path)) {
      throw new ForgeError(
        "SECRET_FILE",
        `Refusing to attach "${path}": it matches the secret-file exclusions. Secret files can never be attached or sent to a model.`,
      );
    }
    // readFile re-checks the secret rule + sandbox and truncates at the
    // read cap; its typed errors (SECRET_FILE / NOT_FOUND / …) propagate.
    const r = await workspace.readFile(path, LIMITS.maxAttachmentBytes);
    files.push(r.path);
    blocks.push(
      `--- Attached file: ${r.path}${r.truncated ? " (truncated)" : ""} ---\n${r.content}`,
    );
  };

  // Explicit attachments first (composer chips / attach button), then
  // @mentions found in the task text. A mention naming a missing file is
  // plain text, not an error — only an EXISTING file is inlined, and a
  // secret path always refuses loudly.
  for (const a of attachments) {
    if (a.kind === "file") {
      await inlineFile(a.path);
    } else if (a.kind === "text") {
      const content = a.content.slice(0, LIMITS.maxAttachmentBytes);
      blocks.push(`--- Attached file: ${a.name} ---\n${content}`);
      files.push(a.name);
    } else {
      if (!a.dataUrl.startsWith("data:image/")) {
        throw new ForgeError(
          "INVALID_INPUT",
          `Image attachment "${a.name}" is not an image data URL and was refused.`,
        );
      }
      if (a.dataUrl.length > LIMITS.maxImageDataUrlChars) {
        throw new ForgeError(
          "INVALID_INPUT",
          `Image attachment "${a.name}" exceeds the size limit and was refused.`,
        );
      }
      images.push(a.dataUrl);
      imageNames.push(a.name);
    }
  }
  for (const mention of extractMentions(task)) {
    if (files.includes(mention)) continue;
    if (isSecretPath(mention)) {
      throw new ForgeError(
        "SECRET_FILE",
        `Refusing to attach "${mention}": it matches the secret-file exclusions. Secret files can never be attached or sent to a model.`,
      );
    }
    try {
      await inlineFile(mention);
    } catch (err) {
      // Missing / non-file mentions stay ordinary task text.
      if (err instanceof ForgeError && (err.code === "NOT_FOUND" || err.code === "NOT_A_FILE")) {
        continue;
      }
      throw err;
    }
  }
  return { blocks, images, files, imageNames };
}
