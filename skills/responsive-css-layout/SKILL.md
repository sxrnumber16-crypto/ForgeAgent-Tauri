---
name: responsive-css-layout
description: Build layouts that hold up on every screen — fluid grids, breakpoints with intent, spacing systems, and the overflow/clipping bugs that only appear on real devices. Use when writing CSS, fixing layout breakage, or making a page responsive.
---

# Responsive CSS Layout

## Think in constraints, not devices

- Design for the smallest screen first, then enhance: base styles are the mobile layout; `min-width` media queries add room. Desktop-first CSS guarantees a broken phone layout somewhere.
- Breakpoints belong where the *content* breaks, not at device names. If a card row gets cramped at 700px, that is the breakpoint — whether or not a famous phone is 700px wide.
- Keep breakpoints few (typically 3–4) and shared through CSS variables or a theme file. A breakpoint invented inside one component is a future inconsistency.

## Layout tools, used for what they're good at

- **Flexbox** for one-dimensional arrangements: nav bars, button rows, card internals, centering.
- **Grid** for two-dimensional page and gallery layouts: `grid-template-columns: repeat(auto-fit, minmax(240px, 1fr))` is the workhorse responsive pattern — no media queries needed.
- Avoid floats and absolute positioning for structure; reserve absolute for badges, overlays, and decoration anchored to a positioned parent.

## The fluid toolkit

- Size text and spacing in `rem`; layout widths in `%`, `fr`, `minmax()`, and `clamp()`. Fixed pixel widths on containers are the #1 cause of horizontal scrolling.
- `clamp(min, preferred, max)` for headings and hero spacing gives fluid type without extra breakpoints.
- Images and media: `max-width: 100%; height: auto;` always; use `aspect-ratio` to reserve space and prevent layout shift.
- Containers: a max content width (e.g. 72rem) with side padding via `padding-inline`, or the newer `margin-inline: auto` + width `min(100% - 2rem, 72rem)` pattern.

## Spacing and rhythm

- One spacing scale (4/8-based) used everywhere; ad-hoc margins per component destroy rhythm.
- Use `gap` on flex/grid parents instead of margins on children — no collapsing-margin surprises, no last-child hacks.
- Long text lines stay readable: cap prose at ~65–75 characters (`max-width: 70ch`).

## The usual breakage, and its fix

- **Horizontal scrollbar**: find the offender with `* { outline: 1px solid red }` debugging or by checking fixed widths, `100vw` (includes the scrollbar — prefer `100%`), and un-wrappable content (`min-width: 0` on flex/grid children, `overflow-wrap: anywhere` on long strings/URLs).
- **Flex/grid children refusing to shrink**: they default to `min-width: auto`; set `min-width: 0` (or `overflow: hidden`) on the child.
- **Sticky header covering anchors**: `scroll-margin-top` on sections.
- **100vh on mobile**: browser chrome makes `100vh` jumpy — use `100dvh`/`100svh` where full-height matters.
- **Text overflow in buttons/chips**: allow wrapping or truncation with ellipsis *plus* a way to see the full text (title/expansion), never silent clipping.

## Touch and interaction reality

- Tap targets at least ~40–44px in the smallest dimension; hover-only reveals must also work on focus and tap.
- Don't rely on hover for essential content. `:hover` styles are decoration, not disclosure.
- Respect `prefers-reduced-motion` for non-essential animation, and `prefers-color-scheme` if the design has both themes.

## Checklist

- [ ] Page works at 320px wide with no horizontal scroll.
- [ ] Breakpoints come from content behaviour and are shared, not per-component inventions.
- [ ] Flex/grid children that hold text can shrink (`min-width: 0`).
- [ ] Images reserve space (`aspect-ratio`) and never overflow.
- [ ] Tap targets ≥ 40px; nothing essential is hover-only.
