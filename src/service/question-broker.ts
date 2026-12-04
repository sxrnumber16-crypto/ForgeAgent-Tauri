import { randomUUID } from "node:crypto";
import type { AskUserHandler, AskUserRequest } from "../tools/ask-user.js";
import type { QuestionRequestPush } from "./api-types.js";

export type QuestionEmit = (req: QuestionRequestPush) => void;

/**
 * Bridges the core's AskUserHandler contract to the desktop UI — the
 * same pattern as ApprovalBroker. A pending question resolves with the
 * user's answer text, or null (cancel) when: the user cancels, no
 * renderer is attached, the window closes, or the run ends. There is
 * no timeout and no default answer: an unattended app never invents
 * an answer for the user.
 */
export class QuestionBroker {
  private readonly pending = new Map<
    string,
    { resolve: (answer: string | null) => void; push: QuestionRequestPush }
  >();
  private emitFn: QuestionEmit | null = null;

  constructor(emit?: QuestionEmit) {
    this.emitFn = emit ?? null;
  }

  setEmitter(emit: QuestionEmit | null): void {
    this.emitFn = emit;
  }

  /** The AskUserHandler to wire into the core ToolContext. */
  readonly handler: AskUserHandler = (req) => this.request(req);

  request(req: AskUserRequest): Promise<string | null> {
    return this.ask(req).answer;
  }

  /**
   * request() with the question id exposed: a host that raises its OWN
   * question (the service's Plan→Build handover) needs the id to
   * identify or cancel exactly that question later — e.g. when the
   * user switches modes manually and the question goes stale.
   */
  ask(req: AskUserRequest): { questionId: string; answer: Promise<string | null> } {
    const questionId = randomUUID();
    if (!this.emitFn) return { questionId, answer: Promise.resolve(null) };
    const emit = this.emitFn;
    const answer = new Promise<string | null>((resolve) => {
      const push: QuestionRequestPush = {
        questionId,
        question: req.question,
        ...(req.options ? { options: req.options } : {}),
        allowFreeText: req.allowFreeText,
      };
      this.pending.set(questionId, { resolve, push });
      try {
        emit(push);
      } catch {
        this.pending.delete(questionId);
        resolve(null);
      }
    });
    return { questionId, answer };
  }

  /** The questions currently waiting for an answer (v1.1/Tauri) —
   * queryable pending state, mirroring ApprovalBroker.pendingList. */
  pendingList(): QuestionRequestPush[] {
    return [...this.pending.values()].map((e) => e.push);
  }

  /** Answers a pending question (answer null = cancel). False for stale ids. */
  respond(questionId: string, answer: string | null): boolean {
    const entry = this.pending.get(questionId);
    if (!entry) return false;
    this.pending.delete(questionId);
    entry.resolve(answer);
    return true;
  }

  /** Cancels every pending question. Returns how many there were. */
  cancelAll(): number {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const e of entries) e.resolve(null);
    return entries.length;
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
