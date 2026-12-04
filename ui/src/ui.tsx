import { createSignal, For, Show, type JSX } from "solid-js";

/**
 * Shared UI primitives for the v1.2 interface (OpenCode-anatomy:
 * compact 13px rows, pill switches, dark-pill dropdowns, popover
 * menus). Client-only preferences (follow-up default, fonts, accent,
 * toast categories) live in localStorage — the server's settings keys
 * are a closed set and these are pure-UI behaviours.
 */

// ---------------------------------------------------------------- icons
const P = (d: string) => <path d={d} />;
const C = (cx: number, cy: number, r: number) => <circle cx={cx} cy={cy} r={r} />;
const R = (x: number, y: number, w: number, h: number, rx: number) => (
  <rect x={x} y={y} width={w} height={h} rx={rx} />
);

const ICONS: Record<string, () => JSX.Element> = {
  chevronDown: () => P("M6 9l6 6 6-6"),
  chevronRight: () => P("M9 6l6 6-6 6"),
  check: () => P("M4 12.5l5 5L20 6.5"),
  x: () => P("M6 6l12 12M18 6L6 18"),
  plus: () => P("M12 5v14M5 12h14"),
  search: () => (
    <>
      {C(11, 11, 7)}
      {P("M20.5 20.5L16.7 16.7")}
    </>
  ),
  sliders: () => (
    <>
      {P("M3 6h11M20 6h1M3 12h3M12 12h9M3 18h13M20 18h1")}
      {C(17, 6, 2.2)}
      {C(9, 12, 2.2)}
      {C(17, 18, 2.2)}
    </>
  ),
  appearance: () => (
    <>
      {C(12, 12, 9)}
      <path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor" stroke="none" />
    </>
  ),
  bell: () => (
    <>
      {P("M6 9a6 6 0 0 1 12 0c0 5 2 6 2 6H4s2-1 2-6")}
      {P("M10.3 20a2 2 0 0 0 3.4 0")}
    </>
  ),
  minus: () => P("M5 12h14"),
  square: () => R(6, 6, 12, 12, 1),
  restore: () => (
    <>
      {R(9, 9, 11, 11, 1)}
      {P("M5 15V6a1 1 0 0 1 1-1h9")}
    </>
  ),
  keyboard: () => (
    <>
      {R(2, 6, 20, 12, 2)}
      {P("M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h.01M18 14h.01M9 14h6")}
    </>
  ),
  folder: () => P("M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"),
  branch: () => (
    <>
      {C(6, 6, 2.5)}
      {C(6, 18, 2.5)}
      {C(18, 8, 2.5)}
      {P("M6 8.5v7")}
      {P("M18 10.5c0 4.5-5.5 4-9 5.5")}
    </>
  ),
  providers: () => (
    <>
      {R(6, 6, 12, 12, 2)}
      {P("M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4")}
      {R(10, 10, 4, 4, 1)}
    </>
  ),
  models: () => (
    <>
      {P("M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z")}
      {P("M18.5 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z")}
    </>
  ),
  extensions: () => (
    <>
      {P("M12 3l9 5-9 5-9-5z")}
      {P("M3 13l9 5 9-5")}
    </>
  ),
  server: () => (
    <>
      {R(3, 4, 18, 7, 2)}
      {R(3, 13, 18, 7, 2)}
      {P("M7 7.5h.01M7 16.5h.01")}
    </>
  ),
  info: () => (
    <>
      {C(12, 12, 9)}
      {P("M12 11v5M12 7.5h.01")}
    </>
  ),
  grid: () => (
    <>
      {R(3, 3, 7, 7, 1.5)}
      {R(14, 3, 7, 7, 1.5)}
      {R(3, 14, 7, 7, 1.5)}
      {R(14, 14, 7, 7, 1.5)}
    </>
  ),
  menu: () => P("M4 7h16M4 12h16M4 17h16"),
  arrowUp: () => P("M12 19V5M5 12l7-7 7 7"),
  monitor: () => (
    <>
      {R(3, 4, 18, 12, 2)}
      {P("M8 20h8M12 16v4")}
    </>
  ),
  dots: () => (
    <>
      <circle cx={5} cy={12} r={1.7} fill="currentColor" stroke="none" />
      <circle cx={12} cy={12} r={1.7} fill="currentColor" stroke="none" />
      <circle cx={19} cy={12} r={1.7} fill="currentColor" stroke="none" />
    </>
  ),
  external: () => (
    <>
      {P("M14 4h6v6")}
      {P("M20 4L11 13")}
      {P("M19 13v6a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h6")}
    </>
  ),
  refresh: () => (
    <>
      {P("M20 12a8 8 0 1 1-2.3-5.6")}
      {P("M20 3v5h-5")}
    </>
  ),
  trash: () => (
    <>
      {P("M4 7h16")}
      {P("M9 7V5a1 1 0 0 1 1-1h4a1 1 0 0 1 1 1v2")}
      {P("M6.5 7l1 12.2A1 1 0 0 0 8.5 20h7a1 1 0 0 0 1-1.2L17.5 7")}
      {P("M10 11.5v5.5M14 11.5v5.5")}
    </>
  ),
  help: () => (
    <>
      {C(12, 12, 9)}
      {P("M9.4 9.4A2.6 2.6 0 1 1 12 12.2c-.8.25-1.2.8-1.2 1.6")}
      {P("M12 17.2h.01")}
    </>
  ),
  pencil: () => (
    <>
      {P("M17 3l4 4L8.5 19.5l-5 1 1-5z")}
      {P("M15 5.5l3.5 3.5")}
    </>
  ),
  file: () => (
    <>
      {P("M6 2.5h7.5L19 8v12a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 5 20V4A1.5 1.5 0 0 1 6.5 2.5z")}
      {P("M13.5 2.5V8H19")}
    </>
  ),
  image: () => (
    <>
      {R(3, 5, 18, 14, 2)}
      {C(9, 10, 1.6)}
      {P("M3 16.5l5-5 4 4 3-3 6 6")}
    </>
  ),
  alert: () => (
    <>
      {P("M12 3.5L2.5 20h19z")}
      {P("M12 10v4.2M12 17.3h.01")}
    </>
  ),
  terminal: () => (
    <>
      {R(3, 4, 18, 16, 2)}
      {P("M7 9l3.5 3L7 15M13 15h4.5")}
    </>
  ),
  panelRight: () => (
    <>
      {R(3, 4, 18, 16, 2)}
      {P("M15 4v16")}
    </>
  ),
  stop: () => <rect x={7} y={7} width={10} height={10} rx={1.5} fill="currentColor" stroke="none" />,
  gear: () => (
    <>
      {C(12, 12, 3.2)}
      {P("M12 2.8v3M12 18.2v3M2.8 12h3M18.2 12h3M5.2 5.2l2.1 2.1M16.7 16.7l2.1 2.1M18.8 5.2l-2.1 2.1M7.3 16.7l-2.1 2.1")}
    </>
  ),
  undo: () => (
    <>
      {P("M8.5 5.5L4 10l4.5 4.5")}
      {P("M4 10h10a6 6 0 0 1 0 12h-3")}
    </>
  ),
  export_: () => (
    <>
      {P("M12 4v10.5M7 10.5l5 5 5-5")}
      {P("M4.5 19.5h15")}
    </>
  ),
  clock: () => (
    <>
      {C(12, 12, 9)}
      {P("M12 7v5l3.2 2")}
    </>
  ),
};

export function Icon(props: { name: keyof typeof ICONS; size?: number; class?: string }) {
  // The ICONS map holds render functions: a JSX node can only live in
  // one place, so every Icon instance must create its own artwork —
  // sharing nodes makes the second use steal the first one's.
  const artwork = ICONS[props.name]();
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="1.8"
      stroke-linecap="round"
      stroke-linejoin="round"
      class={props.class}
      aria-hidden="true"
    >
      {artwork}
    </svg>
  );
}

// ---------------------------------------------------------------- avatar
const AVATAR_VARIANTS = ["orange", "yellow", "cyan", "green", "red", "pink", "blue", "purple", "gray"] as const;

export function avatarVariant(name: string): string {
  let h = 0;
  for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) >>> 0;
  return AVATAR_VARIANTS[h % AVATAR_VARIANTS.length] as string;
}

/** Project/provider letter chip (adapted from OpenCode's project-avatar). */
export function Avatar(props: { name: string; size?: number }) {
  const size = props.size ?? 16;
  return (
    <span
      class="fa-avatar"
      data-variant={avatarVariant(props.name)}
      style={{ width: `${size}px`, height: `${size}px`, "font-size": size <= 16 ? "11px" : "12px" }}
      aria-hidden="true"
    >
      {props.name.slice(0, 1).toUpperCase()}
    </span>
  );
}

// ---------------------------------------------------------------- toggle
/** Pill switch (adapted from OpenCode's switch component styling). */
export function Toggle(props: {
  checked: boolean;
  onChange: (value: boolean) => void;
  disabled?: boolean;
  label?: string;
}) {
  return (
    <button
      type="button"
      class="fa-switch"
      role="switch"
      aria-checked={props.checked}
      aria-label={props.label}
      data-checked={props.checked ? "true" : "false"}
      disabled={props.disabled}
      onClick={() => props.onChange(!props.checked)}
    >
      <span class="fa-switch-control">
        <span class="fa-switch-thumb" />
      </span>
    </button>
  );
}

// ---------------------------------------------------------------- menus
/**
 * A trigger + popover menu. The menu closes on outside click, Escape,
 * or when a child calls the provided close function.
 */
export function MenuButton(props: {
  trigger: (open: boolean) => JSX.Element;
  children: (close: () => void) => JSX.Element;
  align?: "left" | "right";
  menuClass?: string;
  disabled?: boolean;
  dropUp?: boolean;
}) {
  const [open, setOpen] = createSignal(false);
  const close = () => setOpen(false);
  return (
    <div
      class="relative inline-flex"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          close();
        }
      }}
    >
      <button
        type="button"
        class="inline-flex"
        disabled={props.disabled}
        aria-haspopup="menu"
        aria-expanded={open()}
        onClick={(e) => {
          e.stopPropagation();
          setOpen(!open());
        }}
      >
        {props.trigger(open())}
      </button>
      <Show when={open()}>
        <div class="fixed inset-0 z-40" onClick={close} />
        <div
          class={`fa-menu absolute z-50 ${props.dropUp ? "bottom-full mb-1.5" : "top-full mt-1.5"} ${props.align === "right" ? "right-0" : "left-0"} ${props.menuClass ?? ""}`}
          role="menu"
        >
          {props.children(close)}
        </div>
      </Show>
    </div>
  );
}

/** Dark-pill dropdown used for settings rows and compact selects. */
export function Dropdown(props: {
  value: string;
  options: { value: string; label: string }[];
  onChange: (value: string) => void;
  disabled?: boolean;
  class?: string;
}) {
  const current = () => props.options.find((o) => o.value === props.value);
  return (
    <MenuButton
      disabled={props.disabled}
      align="right"
      menuClass="min-w-[180px]"
      trigger={() => (
        <span
          class={`flex h-7 items-center gap-2 rounded-md bg-ink-800 px-2.5 text-[13px] text-ink-100 transition-colors hover:bg-ink-750 ${props.class ?? ""}`}
        >
          <span class="max-w-[220px] truncate">{current()?.label ?? props.value}</span>
          <span class="text-ink-600">
            <Icon name="chevronDown" size={14} />
          </span>
        </span>
      )}
    >
      {(close) => (
        <div class="flex flex-col">
          <For each={props.options}>
            {(o) => (
              <button
                type="button"
                class="fa-menu-item"
                data-active={o.value === props.value ? "true" : undefined}
                onClick={() => {
                  props.onChange(o.value);
                  close();
                }}
              >
                <span class="w-4 shrink-0 text-ink-300">
                  <Show when={o.value === props.value}>
                    <Icon name="check" size={13} />
                  </Show>
                </span>
                <span class="truncate">{o.label}</span>
              </button>
            )}
          </For>
        </div>
      )}
    </MenuButton>
  );
}

// ------------------------------------------------------- client prefs
export const PREF_KEYS = {
  followUp: "forgeagent.followUp",
  uiFont: "forgeagent.uiFont",
  codeFont: "forgeagent.codeFont",
  accent: "forgeagent.accent",
  notifDone: "forgeagent.notif.done",
  notifApprovals: "forgeagent.notif.approvals",
  notifErrors: "forgeagent.notif.errors",
} as const;

export function getPref(key: string, fallback: string): string {
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

export function setPref(key: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Private mode etc. — prefs are best-effort.
  }
}

export function followUpDefault(): "steer" | "queue" {
  return getPref(PREF_KEYS.followUp, "steer") === "queue" ? "queue" : "steer";
}

export const ACCENTS: Record<string, { label: string; vars: Record<string, string> }> = {
  blue: { label: "Blue", vars: {} },
  orange: {
    label: "Orange",
    vars: {
      "--color-ember-300": "#ffb37a",
      "--color-ember-400": "#ff9a4d",
      "--color-ember-500": "#f97e1e",
      "--color-ember-600": "#e06c0b",
      "--color-sky-400": "#ff9a4d",
    },
  },
  violet: {
    label: "Violet",
    vars: {
      "--color-ember-300": "#d8b4fe",
      "--color-ember-400": "#c084fc",
      "--color-ember-500": "#9333ea",
      "--color-ember-600": "#7e22ce",
      "--color-sky-400": "#c084fc",
    },
  },
  green: {
    label: "Green",
    vars: {
      "--color-ember-300": "#86efac",
      "--color-ember-400": "#4ade80",
      "--color-ember-500": "#22c55e",
      "--color-ember-600": "#16a34a",
      "--color-sky-400": "#4ade80",
    },
  },
};

const ACCENT_VAR_NAMES = [
  "--color-ember-300",
  "--color-ember-400",
  "--color-ember-500",
  "--color-ember-600",
  "--color-sky-400",
];

/** Applies the localStorage-backed client prefs (accent + fonts). */
export function applyClientPrefs(): void {
  const root = document.documentElement;
  const accent = ACCENTS[getPref(PREF_KEYS.accent, "blue")] ?? ACCENTS["blue"]!;
  for (const name of ACCENT_VAR_NAMES) {
    const v = accent.vars[name];
    if (v) root.style.setProperty(name, v);
    else root.style.removeProperty(name);
  }
  const uiFont = getPref(PREF_KEYS.uiFont, "");
  if (uiFont) {
    root.style.setProperty("--font-sans", `"${uiFont}", "Inter Variable", ui-sans-system, system-ui, sans-serif`);
  } else root.style.removeProperty("--font-sans");
  const codeFont = getPref(PREF_KEYS.codeFont, "");
  if (codeFont) {
    root.style.setProperty("--font-mono", `"${codeFont}", "JetBrains Mono Variable", ui-monospace, monospace`);
  } else root.style.removeProperty("--font-mono");
}
