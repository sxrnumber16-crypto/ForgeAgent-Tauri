// Native-shell integration (v1.2.1).
//
// The same UI bundle runs in two worlds: inside the Tauri desktop
// shell (served by the sidecar over http://127.0.0.1) and in a plain
// browser (dev mode, the Playwright harnesses). Only the shell can
// show the OS folder picker, via the official dialog plugin — so
// detection is explicit and every native call is guarded by it. In a
// browser, callers fall back to the manual path input, unchanged.

import { isTauri as detectTauri } from "@tauri-apps/api/core";

/** True when this page runs inside the Tauri webview. */
export function isTauri(): boolean {
  try {
    return detectTauri();
  } catch {
    return false;
  }
}

/**
 * Opens the native "select a directory" picker and resolves with the
 * chosen path, or null when the user cancels (or when not running
 * under Tauri). Cancelling is not an error — callers simply do
 * nothing. The plugin module is imported lazily so the browser build
 * never loads it.
 */
export async function pickDirectory(title: string): Promise<string | null> {
  if (!isTauri()) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const selected = await open({
    title,
    directory: true,
    multiple: false,
    canCreateDirectories: true,
  });
  return typeof selected === "string" && selected.length > 0 ? selected : null;
}

/**
 * Window controls for the custom integrated title bar (the Tauri
 * window runs with decorations off, OpenCode-style). Null in a plain
 * browser — the browser's own chrome provides these there, and the
 * title strip renders without the buttons.
 */
export interface WindowControlsApi {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<void>;
  close(): Promise<void>;
  isMaximized(): Promise<boolean>;
  /** Subscribe to maximize changes (resize events); resolves with
   * an unsubscribe function. */
  onMaximizedChange(cb: (maximized: boolean) => void): Promise<() => void>;
}

export async function windowControls(): Promise<WindowControlsApi | null> {
  if (!isTauri()) return null;
  const { getCurrentWindow } = await import("@tauri-apps/api/window");
  const win = getCurrentWindow();
  return {
    minimize: () => win.minimize(),
    toggleMaximize: () => win.toggleMaximize(),
    close: () => win.close(),
    isMaximized: () => win.isMaximized(),
    onMaximizedChange: (cb) =>
      win.onResized(() => {
        void win.isMaximized().then(cb).catch(() => undefined);
      }),
  };
}
