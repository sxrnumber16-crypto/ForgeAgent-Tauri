---
name: debugging-methodically
description: Debug systematically instead of guessing — reproduce, minimise, hypothesise, instrument, and fix the cause. Use when something is broken, flaky, or behaving differently than expected, before changing code.
---

# Debugging Methodically

## Rule zero

Do not change code until you can say, in one sentence, what is wrong and what evidence proves it. Guessing-and-patching converts one bug into two.

## 1. Reproduce it

- Get a reproduction you can run on demand: exact steps, input, environment (versions, data, flags). "Sometimes it fails" is not a reproduction.
- If it won't reproduce locally, list what differs between where it fails and where it doesn't (data volume, timing, OS, config, user role) — the difference list is the investigation plan.
- For intermittent bugs, make it fail more often first: loop it, parallelise it, shrink timeouts, seed it. A bug you can trigger 50% of the time is nearly fixed.

## 2. Minimise

- Cut the failing case down: smallest input, fewest steps, least data that still fails. Every element you remove and it still fails was never part of the bug.
- Binary-search the space: comment out half the code path, halve the input, bisect the commit history (`git bisect`). Halving beats reading.

## 3. Form one hypothesis at a time

- Write the hypothesis down: "X happens because Y; if so, Z will also be true."
- Design the cheapest observation that could prove it WRONG, and run that first. Confirming evidence is cheap and misleading; falsifying evidence is progress.
- Change one variable per experiment. Two changes at once = no information about either.

## 4. Instrument, don't stare

- Add logging/print at boundaries: what entered, what left, what state was assumed. Log values, not just "here".
- Use the debugger/breakpoints when the question is "what is this value at this moment" — faster than ten print rounds.
- Compare against a working case: same code path, one input works, one fails → diff the inputs and the state, line by line. The bug lives in the diff.
- Read the actual error. Full stack trace, first frame that is YOUR code, exact message. Then read the code at that frame before theorising.

## 5. Suspect your assumptions, in this order

1. The input is not what you think (log it — encoding, whitespace, null vs empty vs missing).
2. The code running is not the code you edited (stale build, cached bundle, wrong environment, old process still serving).
3. The state is not what you think (cache, leftover rows, a second instance, time/timezone).
4. The library/framework does not do what its name suggests (read its source or docs for the one function in question).
5. Only then: your logic is wrong.

## 6. Fix the cause, then prove it

- The fix addresses the mechanism from the proven hypothesis — not the symptom, not a retry loop, not a wider catch.
- Re-run the original reproduction: it must now pass. Then re-run the neighbouring cases you minimised away, to be sure the fix generalises.
- Ask "where else does this same mistake exist?" and search for the pattern. Bugs travel in families.
- If a test suite exists, add the regression test that fails on the old code and passes on the fix. If adding it is impossible, say why in the commit/PR.

## Anti-patterns (stop when you catch yourself)

- Shotgun changes ("let me try updating these three things").
- Re-running the same failing command hoping for a different result.
- Fixing the error message instead of the error.
- "It works now" without knowing what changed — the bug is still there, hiding.

## Checklist

- [ ] Written one-sentence problem statement backed by a reproduction.
- [ ] Minimal failing case exists and is saved (test, script, or steps).
- [ ] Hypothesis was stated before the fix and tested against falsifying evidence.
- [ ] Original reproduction passes; sibling cases checked; pattern searched elsewhere.
