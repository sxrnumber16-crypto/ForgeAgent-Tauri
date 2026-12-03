---
name: react-and-frontend-craft
description: Build React components and front-end interactions well — component boundaries, state placement, effects discipline, forms, accessibility, and rendering performance. Use when writing or reviewing React/TSX code or any component-based UI.
---

# React and Frontend Craft

## Component boundaries

- One component, one job. If a component fetches data, formats it, and renders three unrelated sections, split it: a container that fetches, small presentational pieces that render.
- Props are the API: keep them few, typed, and semantic (`onSave`, `user`) — never pass whole stores or "god objects" down.
- Lift state only as high as the nearest common consumer. State that one component uses lives in that component.

## State placement rules

- **Local state** (`useState`): form fields, toggles, hover, selection — anything only this subtree cares about.
- **Server state**: data from the API belongs in a query/cache layer (React Query, SWR, or the framework's loader), not hand-rolled `useEffect` + `useState` fetch spaghetti.
- **Global state**: only truly app-wide facts (current user, theme, locale). If you reach for a store for form data, stop.
- Derive, don't duplicate: if a value can be computed from props/state during render, compute it there. A `useEffect` that copies props into state is a bug waiting for a race.

## Effects discipline

- Effects are for synchronising with things outside React: subscriptions, timers, DOM APIs, analytics. Not for data transformation, not for "when X changes, set Y".
- Every subscription/timer/listener gets a cleanup. Every async effect guards against setting state after unmount or after a newer run started.
- Dependency arrays are honest: include everything the effect reads, or restructure so it reads less. Never silence the lint rule to make a stale closure go away.

## Forms

- Controlled inputs for anything validated or submitted together; uncontrolled only for trivial one-off fields.
- Validate on submit, show errors next to the field they belong to, and keep the user's input intact after a failed submit.
- Disable the submit button while submitting, and make double-submit impossible, not just unlikely.
- Labels are real `<label>` elements tied by `htmlFor`/`id`. Placeholder text is not a label.

## Accessibility baseline

- Interactive elements are real buttons/inputs/links — never a clickable `div`.
- Every control reachable and operable by keyboard; focus is visible; dialogs trap focus and return it on close.
- Images get meaningful `alt` (or `alt=""` when decorative); icon buttons get an `aria-label`.
- Colour is never the only signal: errors and statuses also have text or icons.

## Rendering performance

- Don't optimise before measuring: profile first, then reach for `memo`, `useMemo`, `useCallback` where a real re-render cost shows.
- Lists get stable keys from data ids — never array indexes for reorderable lists.
- Split heavy routes (charts, editors) with lazy loading so the first paint stays small.

## Checklist

- [ ] No `useEffect` copies props into state or fetches without cleanup/cancellation.
- [ ] Forms keep input on error, label every field, and block double submits.
- [ ] Every clickable thing is a real button/link and keyboard-operable.
- [ ] List keys are stable data ids.
- [ ] No component imports a global store for data only it uses.
