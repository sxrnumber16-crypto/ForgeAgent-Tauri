---
name: testing-and-qa
description: Write tests that catch real bugs and verify work honestly — test pyramid, what to test at each level, naming, fixtures, and how to prove a fix. Use when adding tests, reviewing test quality, or verifying a change before calling it done.
---

# Testing and QA

## The pyramid, honoured

- **Many unit tests**: pure logic, parsers, validators, pricing, state machines. Milliseconds each, no IO, no network, no database.
- **Some integration tests**: the seams — API handler + real database, repository queries, file handling, auth middleware. These catch the wiring bugs units cannot.
- **Few end-to-end tests**: the critical user journeys only (sign up, pay, the one core workflow). Each e2e test is a maintenance cost; spend them where a break is a disaster.

If a bug could have been caught by a lower level, write the regression test there, not in e2e.

## What deserves a test

- Business rules and their edges: boundaries (0, 1, max, max+1), empty inputs, duplicates, ordering, time edges (month ends, DST, leap years).
- Error paths: invalid input rejected, downstream failure handled, permission denied. Happy-path-only suites lie.
- Security invariants: users cannot see each other's data, secret files/fields never leak into output, unauthenticated calls fail.
- Every fixed bug gets a regression test that fails without the fix. No exceptions claimed without checking.

## Writing tests that stay green for the right reasons

- Name tests as behaviour statements: "rejects a checkout with an expired card", not "test3" or "works".
- Arrange / Act / Assert, visibly separated. One behaviour per test; a test that needs "and also" in its name is two tests.
- Tests must not depend on each other, on order, on the current time (inject a clock), on randomness (seed it), or on the network (stub at the boundary).
- Fixtures and builders beat copy-pasted setup: a `makeUser()` helper with overrides keeps 50 tests from breaking when a field is added.
- Assertions check outcomes and observable behaviour, not implementation details (which internal function was called) — unless the seam itself is the contract.

## Doubles, used honestly

- Stub: canned answers. Mock: verifies interactions — use sparingly, only when the interaction IS the requirement (e.g. "an email was sent").
- Never mock the thing under test. Never mock so much that the test only proves the mocks agree with each other.
- A fake (in-memory repository) beats a mock for data-layer seams: it can be reused across tests and cannot silently drift from the real interface's behaviour.

## Verifying a change (QA pass)

1. Run the full suite, not just the new tests. A green new test beside a red old one is a red suite.
2. Run the typechecker and linter the project uses; a type error is a failed test you didn't have to write.
3. Exercise the changed flow manually once, including one failure path (bad input, server down), not only the happy path.
4. Check the diff for what tests cannot see: debug output left in, commented-out code, config changes, unrelated edits.
5. Report honestly: what was run, what passed, what was NOT verified (no real device, no real payment, no production data). "Not run" is information; a silent gap is a lie.

## Flaky tests

- A flaky test is a bug in the test or the code — quarantine and fix it; never "just re-run CI" as a habit, and never delete a flaky test to make the suite green.
- Usual causes: real time, real randomness, shared state between tests, ordering assumptions, async work not awaited.

## Checklist

- [ ] New logic has unit tests at its boundaries and error paths.
- [ ] Bug fixes ship with a regression test proven to fail on the old code.
- [ ] Full suite + typecheck + lint were actually run and their results reported.
- [ ] No test depends on network, wall-clock time, or another test.
- [ ] Unverified areas are named explicitly in the final report.
