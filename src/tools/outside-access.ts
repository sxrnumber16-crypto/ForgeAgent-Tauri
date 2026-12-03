import { realpath } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { ForgeError } from "../shared/errors.js";
import { isSecretPath, lexicalAbsolutePath } from "../workspace/paths.js";
import type { ToolContext } from "./types.js";

/**
 * Resolves the path the OS will actually touch: symlinks in any segment
 * (including a symlinked directory in the middle of an otherwise
 * in-workspace-looking path) are followed, so the approval shows — and
 * the secret check judges — the REAL target, never a lexical alias of
 * it. For a not-yet-existing file the parent's real path is used. When
 * nothing resolves (broken chain), the lexical path is returned and the
 * caller's own fs operation fails with its typed error.
 */
export async function realTargetPath(abs: string): Promise<string> {
  try {
    return await realpath(abs);
  } catch {
    try {
      return join(await realpath(dirname(abs)), basename(abs));
    } catch {
      return abs;
    }
  }
}

/**
 * The outside-access gate for the file tools (v1.2 smart approval
 * policy). When a file tool is given a path that resolves outside the
 * open workspace, the sandbox no longer refuses outright: the exact
 * absolute path is put in front of the user as an "outside_access"
 * approval (path + read/write + requesting tool). Approval covers that
 * single call only; denial returns APPROVAL_DENIED and nothing is read
 * or written.
 *
 * The one absolute invariant: secret files (.env, *.key, *.pem,
 * id_rsa*, credentials*) are refused with SECRET_FILE before any
 * approval is requested — approval can never override that refusal.
 *
 * Returns the approved absolute path on success; throws otherwise.
 */
export async function requestOutsideAccess(
  ctx: ToolContext,
  input: { userPath: string; access: "read" | "write"; tool: string; reason: string },
): Promise<string> {
  const lexical = lexicalAbsolutePath(ctx.workspace.root, input.userPath);
  const abs = await realTargetPath(lexical);
  // The secret check judges BOTH the name as given and the real target:
  // a innocently-named symlink pointing at a .env is still a secret file.
  if (isSecretPath(lexical) || isSecretPath(abs)) {
    throw new ForgeError(
      "SECRET_FILE",
      `Refusing ${input.access} access to "${abs}": it matches the secret-file exclusions. Secret files are refused everywhere, inside or outside the workspace, and approval cannot override this.`,
    );
  }
  const approved = await ctx.approvals({
    tool: "outside_access",
    kind: "outside_access",
    summary: `${input.access === "read" ? "Read" : "Write"} outside the workspace: ${abs}`,
    detail: [
      `Path: ${abs}`,
      ...(abs !== lexical ? [`Path as given: ${lexical} (a symlink or alias resolves here)`] : []),
      `Access: ${input.access}`,
      `Requested by: ${input.tool}`,
      `Reason: ${input.reason}`,
    ].join("\n"),
  });
  ctx.store.recordAudit({
    sessionId: ctx.sessionId,
    kind: "approval",
    tool: "outside_access",
    summary: approved
      ? `Approved outside-${input.access} access: ${abs}`
      : `Denied outside-${input.access} access: ${abs}`,
    ok: approved,
    detail: {
      decision: "user",
      granted: approved,
      access: input.access,
      path: abs,
      requestedBy: input.tool,
    },
  });
  if (!approved) {
    throw new ForgeError(
      "APPROVAL_DENIED",
      `The user did not approve ${input.access} access outside the workspace: ${abs}. Nothing was ${
        input.access === "read" ? "read" : "written"
      }.`,
    );
  }
  return abs;
}
