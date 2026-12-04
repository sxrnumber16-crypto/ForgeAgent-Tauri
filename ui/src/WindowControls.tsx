import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Icon } from "./ui";
import { isTauri, windowControls, type WindowControlsApi } from "./tauri";

/**
 * The window buttons of the custom integrated title bar (minimize /
 * maximize-restore / close), drawn by the app because the Tauri
 * window runs with native decorations off — the OpenCode reference
 * has no separate OS title bar; its slim strip IS the title bar.
 * Rendered only under Tauri: in a plain browser the browser chrome
 * provides these and the strip simply ends after Settings.
 * Maximize/restore icon state tracks the real window (queried on
 * mount, refreshed on toggle and on resize).
 */
export function WindowControls() {
  const [maximized, setMaximized] = createSignal(false);
  let api: WindowControlsApi | null = null;

  onMount(() => {
    let unlisten: (() => void) | undefined;
    let disposed = false;
    void (async () => {
      api = await windowControls();
      if (!api || disposed) return;
      setMaximized(await api.isMaximized().catch(() => false));
      unlisten = await api.onMaximizedChange(setMaximized).catch(() => undefined);
    })();
    onCleanup(() => {
      disposed = true;
      unlisten?.();
    });
  });

  const btn =
    "w-11 h-10 flex items-center justify-center text-ink-400 hover:bg-ink-800 hover:text-ink-100 transition-colors";

  return (
    <Show when={isTauri()}>
      <div class="flex items-stretch shrink-0 ml-1">
        <button
          class={btn}
          title="Minimize"
          aria-label="Minimize window"
          onClick={() => void api?.minimize()}
        >
          <Icon name="minus" size={14} />
        </button>
        <button
          class={btn}
          title={maximized() ? "Restore" : "Maximize"}
          aria-label={maximized() ? "Restore window" : "Maximize window"}
          onClick={() => {
            void (async () => {
              if (!api) return;
              await api.toggleMaximize().catch(() => undefined);
              setMaximized(await api.isMaximized().catch(() => maximized()));
            })();
          }}
        >
          <Icon name={maximized() ? "restore" : "square"} size={12} />
        </button>
        <button
          class="w-11 h-10 flex items-center justify-center text-ink-400 hover:bg-[#e81123] hover:text-white transition-colors"
          title="Close"
          aria-label="Close window"
          onClick={() => void api?.close()}
        >
          <Icon name="x" size={14} />
        </button>
      </div>
    </Show>
  );
}
