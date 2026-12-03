import { randomUUID } from "node:crypto";
import type { ApprovalHandler, ApprovalRequest } from "../policy/policy.js";
import type { ApprovalRequestPush } from "./api-types.js";

export type ApprovalEmit = (req: ApprovalRequestPush) => void;

/**
 * Bridges the core's ApprovalHandler contract to the desktop UI. A tool
 * that needs approval calls the handler; the broker turns that into a
 * pending request pushed to the renderer and returns a promise that
 * resolves with the user's click on Approve/Reject.
 *
 * Safety invariants:
 *  - There is no timeout and no default-approve: a request stays pending
 *    until the user decides, the window goes away, or the run ends.
 *  - If no renderer is attached (no emitter), requests resolve `false`
 *    (deny) immediately — an unattended app must never approve silently.
 *  - `denyAll()` resolves every pending request `false`; it is called on
 *    window close, run cancellation, and shutdown, so a promise can
 *    never hang forever.
 *  - Unknown or already-answered approval ids are ignored.
 */
export class ApprovalBroker {
  private readonly pending = new Map<
    string,
    { resolve: (approved: boolean) => void; push: ApprovalRequestPush }
  >();
  private emitFn: ApprovalEmit | null = null;

  constructor(emit?: ApprovalEmit) {
    this.emitFn = emit ?? null;
  }

  /** Attach (or detach, with null) the renderer push target. */
  setEmitter(emit: ApprovalEmit | null): void {
    this.emitFn = emit;
  }

  /** The ApprovalHandler to wire into the core ToolContext. */
  readonly handler: ApprovalHandler = (req) => this.request(req);

  request(req: ApprovalRequest): Promise<boolean> {
    if (!this.emitFn) return Promise.resolve(false);
    const emit = this.emitFn;
    const approvalId = randomUUID();
    return new Promise<boolean>((resolve) => {
      const push: ApprovalRequestPush = {
        approvalId,
        tool: req.tool,
        summary: req.summary,
        ...(req.detail !== undefined ? { detail: req.detail } : {}),
        ...(req.kind !== undefined ? { kind: req.kind } : {}),
      };
      this.pending.set(approvalId, { resolve, push });
      try {
        emit(push);
      } catch {
        // The push channel itself failed: deny rather than hang.
        this.pending.delete(approvalId);
        resolve(false);
      }
    });
  }

  /**
   * The requests currently waiting for a decision (v1.1/Tauri). The
   * pending state is QUERYABLE, not just broadcast once: a client that
   * (re)attaches while a run is parked on an approval reads the pending
   * request from agent:status or gets it re-delivered on SSE connect,
   * so a request can never be lost because no handler was registered
   * at the moment it was first emitted.
   */
  pendingList(): ApprovalRequestPush[] {
    return [...this.pending.values()].map((e) => e.push);
  }

  /** Answers a pending request. Returns false for unknown/stale ids. */
  respond(approvalId: string, approved: boolean): boolean {
    const entry = this.pending.get(approvalId);
    if (!entry) return false;
    this.pending.delete(approvalId);
    entry.resolve(approved);
    return true;
  }

  /** Resolves every pending request as denied. Returns how many there were. */
  denyAll(): number {
    const entries = [...this.pending.values()];
    this.pending.clear();
    for (const e of entries) e.resolve(false);
    return entries.length;
  }

  get pendingCount(): number {
    return this.pending.size;
  }
}
