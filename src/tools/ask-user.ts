import { z } from "zod";
import { ForgeError } from "../shared/errors.js";
import type { Tool } from "./types.js";

export interface AskUserRequest {
  question: string;
  options?: string[];
  allowFreeText: boolean;
}

/**
 * Handler supplied by the host (desktop question broker / CLI stdin).
 * Resolves with the user's answer text, or null when the user cancelled
 * (or no UI is attached) — null cancels the whole run.
 */
export type AskUserHandler = (req: AskUserRequest) => Promise<string | null>;

const schema = z
  .object({
    question: z.string().min(1).max(1000),
    options: z.array(z.string().min(1).max(200)).max(4).optional(),
    allowFreeText: z.boolean().optional(),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const askUserTool: Tool<Input, unknown> = {
  name: "ask_user",
  description:
    "Ask the user a question and pause until they answer. Use sparingly, only when a decision is genuinely theirs (ambiguous requirements, a real fork in approach). Provide up to 4 options when the answers are enumerable; set allowFreeText to also permit a typed answer. If the user cancels, the run is cancelled.",
  risk: "meta",
  schema,
  parameters: {
    type: "object",
    properties: {
      question: { type: "string" },
      options: {
        type: "array",
        items: { type: "string" },
        maxItems: 4,
        description: "Up to 4 answer options",
      },
      allowFreeText: { type: "boolean" },
    },
    required: ["question"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if (!ctx.askUser) {
      throw new ForgeError(
        "ASK_CANCELLED",
        "No user interface is attached to answer questions in this context; the run is cancelled rather than guessing the user's answer.",
      );
    }
    const answer = await ctx.askUser({
      question: input.question,
      ...(input.options ? { options: input.options } : {}),
      allowFreeText: input.allowFreeText ?? true,
    });
    if (answer === null) {
      // Cancellation semantics mirror approval cancel: the host said
      // "stop", so the agent loop ends the run as aborted.
      throw new ForgeError(
        "ASK_CANCELLED",
        "The user cancelled the question; the run is cancelled.",
      );
    }
    ctx.store.recordAudit({
      sessionId: ctx.sessionId,
      kind: "approval",
      tool: "ask_user",
      summary: `User answered ask_user: ${input.question.slice(0, 120)}`,
      ok: true,
    });
    return { answer };
  },
};
