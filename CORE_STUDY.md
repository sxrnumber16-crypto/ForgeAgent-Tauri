# Core Study — OpenCode's core vs ForgeAgent's core

Written 2026-12-04, per Salman's decision: keep our own core, learn from
OpenCode's (MIT, cloned at `~/workspace/opencode-ref`, packages/core) and
improve ours. This file is the prioritised gap list; the "Status" column
records what this pass implemented. Nothing here forks or copies
OpenCode's core wholesale — ideas were re-implemented in our code style;
closely adapted algorithms are credited in THIRD-PARTY-NOTICES.md.

## How OpenCode's core is put together (what was studied)

- `packages/core/src/session/runner/` — the run loop: one explicit
  `llm.stream` call per step, history reloaded per step, durable event
  log; retries decided by a separate policy module.
- `packages/core/src/model-retry.ts` — provider retry policy (below).
- `packages/core/src/tool/plugin/edit.ts` — the edit tool's matching.
- `packages/core/src/session/compaction.ts` — compaction triggers,
  including provider-overflow recovery.
- `packages/core/src/tool-output.ts` — generic tool-output bounding.
- `packages/core/src/permission.ts` — pattern-based permissions with
  remembered ("always") grants.

## Gap list (priority order)

### 1. Provider calls have no retry — a transient blip kills the run
- **OpenCode:** retries retryable failures with exponential backoff
  (2 s → 10 s cap, jitter, up to 10 retries); honours `Retry-After`
  (bounded at 15 min); rate-limit (429) and provider-internal errors
  (5xx, incl. 503/529 overload) are retryable; DNS/no-route failures
  get their own long budget; timed-out attempts are capped at 3 retries.
- **Us (before):** zero retries anywhere (`src/providers/`). One 429,
  one 500, one dropped connection, and the whole run ends with
  `provider_error`. For local servers (LM Studio/Ollama) a momentary
  hiccup while the model loads is common — this was our most fragile
  surface.
- **User-visible impact:** runs die on transient errors the user can see
  are temporary; the only recovery is starting over.
- **Size:** M. **Status: IMPLEMENTED** (bounded version, see below).

### 2. Edit matching is exact-only — CRLF and near-miss edits fail bare
- **OpenCode:** tiered matching — exact → typographic-normalised (smart
  quotes/dashes/non-breaking spaces) → per-line trailing-whitespace-
  insensitive; matching runs on an LF view with offsets mapped back, so
  CRLF files match `\n` oldStrings and the replacement preserves the
  file's line endings; `replaceAll` supported; on a miss the error
  carries a hint (newString already present → "may already be applied";
  otherwise the closest lines, numbered, found by whitespace-insensitive
  line voting).
- **Us (before):** `propose_file_edit` replace used exact
  `split(oldText)` counting only. On Windows — our target platform —
  files are often CRLF, so a model emitting `\n` oldText could never
  match; smart quotes pasted from docs failed; a miss returned
  `oldText was not found` with no hint, so the model had to re-read and
  guess.
- **User-visible impact:** edits on real-world Windows files failed
  spuriously; failed edits burned iterations re-reading files.
- **Size:** M. **Status: IMPLEMENTED** (tiers + CRLF preservation +
  miss hint + identical-text guard; not `replaceAll` — our proposal
  model deliberately keeps replace unique-only, see "Left out").

### 3. Compaction only at run start; no mid-run or overflow recovery
- **OpenCode:** compaction triggers on estimate **and** on provider
  context-overflow (compact, then retry the step); keeps a token-sized
  verbatim tail beside the summary; keeps ~15% (min 16 k tokens)
  headroom.
- **Us (before):** compaction ran only once, at run start, at 85%, and
  kept the last 6 messages verbatim. A long run could outgrow the
  window mid-run and die on the provider's context-length error. The
  kept tail could also begin with an orphan `tool` message (its
  assistant tool-call message summarised away) — a shape several
  providers reject outright.
- **User-visible impact:** long sessions failed late instead of
  compacting and continuing; occasional provider rejections after
  compaction.
- **Size:** M. **Status: IMPLEMENTED** (mid-run check at step
  boundaries, overflow → compact → retry once, pair-safe tail).

### 4. Tool results fed to the model are bluntly byte-sliced
- **OpenCode:** generic output bounding by lines AND bytes (2 000 lines
  / 50 KiB); oversized output is written to a retained file and the
  model gets the path plus a bounded view.
- **Us (before):** the agent loop did `JSON.stringify(result).slice(0,
  8000)` — a mid-string cut with no marker: the model could not tell the
  result was truncated, and the tail (where errors usually live) was
  silently lost.
- **User-visible impact:** model reasoned over silently-incomplete tool
  output; failing command output lost exactly its most useful part.
- **Size:** S. **Status: IMPLEMENTED** (structured truncation: envelope
  preserved, long strings head+tail with an explicit marker and the
  original size). The retained-file part was **not** adopted — see
  "Left out".

### 5. Approvals are never remembered per pattern
- **OpenCode:** permission rules with patterns and remembered grants
  ("always allow" for a resource pattern, saved per project).
- **Us:** smart policy auto-approves in-workspace work; risky commands
  ask every time, with no "always for this command" memory.
- **Impact:** repeated identical approval prompts in strict/risky flows.
- **Size:** L (touches policy, storage, UI prompts). **Status: LEFT
  OUT** — policy surface is Salman's explicit design (smart approval
  policy, 2026-12); changing what gets remembered is a product
  decision, not a robustness fix.

### 6. `read_file` returns unnumbered content, no offset/limit paging
- **OpenCode:** Read shows numbered lines; the edit tool's errors and
  hints reference those numbers, which measurably improves edit
  accuracy.
- **Us:** raw content only, whole-file (byte-capped).
- **Impact:** model must count lines itself; edit hints can't point.
- **Size:** M (changes a tool result shape the UI renders). **Status:
  LEFT OUT** for this pass — our new edit miss-hint includes the actual
  closest lines verbatim, which covers most of the benefit without
  changing the read contract.

### 7. One-shot calls (compaction summary, title-gen style calls)
- **OpenCode:** one-shot generations retry only failures the provider
  clearly never ran (rate limit, 503/529, not-sent transport), max 3 —
  because a retried one-shot can double-bill.
- **Us:** compaction summary goes through `provider.complete`, so it
  inherits gap 1's fix. Our retry policy is deliberately more
  conservative than OpenCode's streaming policy for the same
  double-billing reason (bounded attempts, no retry after any streamed
  delta was emitted).
- **Status: COVERED** by gap 1's design.

## What this pass implemented

1. **Provider retry/backoff** — `src/providers/retry.ts` (new) +
   wiring in `src/providers/openai-compatible.ts`: retryable HTTP
   statuses (408, 425, 429, 500, 502, 503, 504, 529) and unreachable /
   transport failures are retried up to 4 times with exponential
   backoff (1 s → 8 s cap, jitter), honouring `Retry-After` (capped at
   30 s). Non-retryable statuses (400/401/403/404/…) fail immediately,
   as before. User cancellation is never retried. Streaming requests
   are retried only if the failure happened before the first text
   delta was emitted — a partially streamed answer is never restarted.
   ForgeError gained optional `status` / `retryAfterMs` fields so the
   classification survives to the retry layer.
2. **Edit matching tiers + miss hint** — `src/tools/edit-match.ts`
   (new), used by `propose_file_edit`: exact → typographic-normalised
   → trailing-whitespace-insensitive matching over an LF view with
   offsets mapped back to the original bytes; replacements preserve
   the matched region's dominant line ending, so CRLF files stay CRLF.
   A miss now returns the closest lines (or "newText may already be
   applied") in the error. `oldText === newText` is refused up front.
3. **Compaction hardening** — `src/agent-core/context.ts` +
   `src/agent-core/agent.ts`: the kept tail never starts with an
   orphan tool message (the split point moves back to include its
   assistant message); `shouldCompact` is re-checked at every step
   boundary so long runs compact mid-run; a provider context-overflow
   error triggers compact-and-retry-once for that step.
4. **Structured tool-result bounding** — `src/agent-core/agent.ts`:
   results over the model budget keep their JSON envelope; oversized
   string fields are head+tail truncated with an explicit
   `…[truncated N chars]…` marker.

## Deliberately left out

- **Forking/adopting OpenCode's core** — Salman's explicit decision.
- **Approval memory (gap 5)** — product/policy decision, see above.
- **Retained-file tool output (part of gap 4)** — writing model-bound
  overflow to files inside the workspace would mix agent plumbing into
  the user's project; head+tail bounding covers the failure mode.
- **`replaceAll` in propose_file_edit** — our proposal/apply split is
  built around a single reviewed diff; multi-site replaces stay
  possible via full-content proposals.
- **OpenCode's hour-long unreachable retry budget** — right for a
  background daemon, wrong for an interactive desktop run; ours is
  bounded to seconds.
