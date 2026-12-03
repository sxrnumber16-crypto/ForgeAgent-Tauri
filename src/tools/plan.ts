import { z } from "zod";
import { LIMITS } from "../shared/limits.js";
import type { Tool } from "./types.js";

export type PlanItemStatus = "pending" | "in_progress" | "done";

export interface PlanItem {
  text: string;
  status: PlanItemStatus;
}

/**
 * Per-session plan state for the update_plan tool (v1.3). One store per
 * session (owned by the CLI/desktop wiring, like ProposalStore); the
 * tool replaces the whole list on each call, so the model always sends
 * the full current plan.
 */
export class PlanStore {
  private items: PlanItem[] = [];

  set(items: PlanItem[]): PlanItem[] {
    this.items = items.map((i) => ({ text: i.text, status: i.status }));
    return this.list();
  }

  list(): PlanItem[] {
    return this.items.map((i) => ({ ...i }));
  }

  clear(): void {
    this.items = [];
  }
}

const schema = z
  .object({
    items: z
      .array(
        z
          .object({
            text: z.string().min(1).max(300),
            status: z.enum(["pending", "in_progress", "done"]),
          })
          .strict(),
      )
      .max(LIMITS.maxPlanItems),
  })
  .strict();

type Input = z.infer<typeof schema>;

export const updatePlanTool: Tool<Input, unknown> = {
  name: "update_plan",
  description:
    "Replace the session's visible plan checklist. Use it for multi-step tasks: set the plan before starting, keep exactly one item in_progress, and mark items done as you finish them. The user sees this checklist live.",
  risk: "meta",
  schema,
  parameters: {
    type: "object",
    properties: {
      items: {
        type: "array",
        maxItems: LIMITS.maxPlanItems,
        items: {
          type: "object",
          properties: {
            text: { type: "string" },
            status: { type: "string", enum: ["pending", "in_progress", "done"] },
          },
          required: ["text", "status"],
          additionalProperties: false,
        },
      },
    },
    required: ["items"],
    additionalProperties: false,
  },
  async execute(ctx, input) {
    if (!ctx.plan) {
      // No plan store wired (bare tool contexts): keep an ephemeral one
      // on the context so the tool still round-trips honestly.
      ctx.plan = new PlanStore();
    }
    const items = ctx.plan.set(input.items);
    return { items };
  },
};
