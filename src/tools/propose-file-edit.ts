import { readFile, stat } from "node:fs/promises";
import { sep } from "node:path";
import { z } from "zod";
import { ForgeError } from "../shared/errors.js";
import { LIMITS } from "../shared/limits.js";
import { unifiedDiff } from "../workspace/diff.js";
import { isEscapeError, isSecretPath } from "../workspace/paths.js";
import { requestOutsideAccess } from "./outside-access.js";
import { hashContent } from "./proposals.js";
import type { Tool } from "./types.js";

const schema = z
  .object({
    path: z.string().min(1).max(500),
    newContent: z.string().max(LIMITS.maxEditContentChars).optional(),
    replace: z
      .object({
        oldText: z.string().min(1).max(LIMITS.maxEditContentChars),
        newText: z.string().max(LIMITS.maxEditContentChars),
      })
      .strict()
      .optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

/**
 * Computes a proposed edit and its unified diff WITHOUT writing anything.
 * The proposal is stored and identified by id; apply_file_edit is the
 * only way to turn a proposal into a write. For a path outside the
 * workspace, an outside_access (write) approval is obtained BEFORE the
 * diff is computed, and the grant is recorded on the proposal — applying
 * it does not ask a second time (strict mode excepted; see
 * src/agent/approval-policy.ts).
 */
export const proposeFileEditTool: Tool<Input, unknown> = {
  name: "propose_file_edit",
  description:
    "Propose an edit to a file (full new content, or one unique find-and-replace). Returns a proposal id and the unified diff. Writes nothing. A path outside the workspace asks the user for an outside-access approval first.",
  risk: "read",
  schema,
  parameters: {
    type: "object",
    properties: {
      path: { type: "string" },
      newContent: { type: "string", description: "Full replacement content" },
      replace: {
        type: "object",
        properties: { oldText: { type: "string" }, newText: { type: "string" } },
        required: ["oldText", "newText"],
        additionalProperties: false,
      },
    },
    required: ["path"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if ((input.newContent === undefined) === (input.replace === undefined)) {
      throw new ForgeError("INVALID_INPUT", "Provide exactly one of newContent or replace.");
    }
    let abs: string;
    let rel: string;
    let outside = false;
    try {
      const r = ctx.workspace.resolve(input.path);
      abs = r.abs;
      rel = r.rel;
    } catch (err) {
      if (!isEscapeError(err)) throw err;
      abs = await requestOutsideAccess(ctx, {
        userPath: input.path,
        access: "write",
        tool: "propose_file_edit",
        reason: "propose_file_edit was given a path outside the open workspace.",
      });
      rel = abs.split(sep).join("/");
      outside = true;
    }
    if (isSecretPath(rel)) {
      throw new ForgeError("SECRET_FILE", `Refusing to edit secret file: ${rel}`);
    }
    let before = "";
    let isNewFile = false;
    const st = await stat(abs).catch(() => null);
    if (!st) {
      isNewFile = true;
    } else {
      if (!st.isFile()) throw new ForgeError("NOT_A_FILE", `Path is not a file: ${rel}`);
      if (st.size > LIMITS.maxEditContentChars) {
        throw new ForgeError(
          "FILE_TOO_LARGE",
          `File is ${st.size} bytes; the edit limit is ${LIMITS.maxEditContentChars}.`,
        );
      }
      const buf = await readFile(abs);
      if (buf.includes(0)) {
        throw new ForgeError("BINARY_FILE", `Refusing to edit binary file: ${rel}`);
      }
      before = buf.toString("utf8");
    }

    let after: string;
    if (input.newContent !== undefined) {
      after = input.newContent;
    } else {
      const rep = input.replace as { oldText: string; newText: string };
      if (isNewFile) {
        throw new ForgeError(
          "NOT_FOUND",
          `Cannot use replace on a file that does not exist: ${rel}`,
        );
      }
      const occurrences = before.split(rep.oldText).length - 1;
      if (occurrences === 0) {
        throw new ForgeError("NOT_FOUND", `oldText was not found in ${rel}.`);
      }
      if (occurrences > 1) {
        throw new ForgeError(
          "INVALID_INPUT",
          `oldText occurs ${occurrences} times in ${rel}; it must be unique for a safe replace.`,
        );
      }
      after = before.replace(rep.oldText, rep.newText);
    }

    const d = unifiedDiff(rel, before, after);
    const proposal = ctx.proposals.add({
      path: rel,
      ...(outside ? { absPath: abs } : {}),
      isNewFile,
      beforeHash: isNewFile ? "" : hashContent(before),
      before,
      after,
      diff: d.diff,
      diffTruncated: d.truncated,
    });
    return {
      proposalId: proposal.id,
      path: rel,
      isNewFile,
      diff: proposal.diff,
      diffTruncated: proposal.diffTruncated,
    };
  },
};
