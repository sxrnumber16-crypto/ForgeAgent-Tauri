/**
 * Desktop notification logic (v1.6), kept free of Electron so it is
 * unit-testable: the main process injects the real Notification
 * constructor + window-focus state; tests inject mocks.
 *
 * Rule: notify only when notifications are enabled (Settings →
 * General, default on) AND the app window is NOT focused — a user who
 * is looking at the app already sees the approval card / finished run,
 * so a system notification would only be noise. Clicking a shown
 * notification focuses the window.
 */

export type NotificationKind = "run_complete" | "approval_requested" | "question_requested";

export interface NotificationRequest {
  kind: NotificationKind;
  title: string;
  body: string;
}

/** The pure trigger rule: enabled and window unfocused. */
export function shouldNotify(enabled: boolean, windowFocused: boolean): boolean {
  return enabled && !windowFocused;
}

export interface NotificationGateDeps {
  /** Live read of the user's toggle (Settings → General). */
  isEnabled: () => boolean;
  /** Live read of the window focus state. */
  isFocused: () => boolean;
  /** Shows one system notification; onClick fires when the user clicks it. */
  show: (req: NotificationRequest, onClick: () => void) => void;
  /** Brings the app window to the front (notification click target). */
  focusWindow: () => void;
}

export class NotificationGate {
  private readonly deps: NotificationGateDeps;

  constructor(deps: NotificationGateDeps) {
    this.deps = deps;
  }

  /**
   * Attempts one notification. Returns true when one was shown (the
   * trigger rule passed), false when it was suppressed (disabled or
   * the window is focused).
   */
  notify(req: NotificationRequest): boolean {
    if (!shouldNotify(this.deps.isEnabled(), this.deps.isFocused())) return false;
    this.deps.show(req, () => this.deps.focusWindow());
    return true;
  }
}
