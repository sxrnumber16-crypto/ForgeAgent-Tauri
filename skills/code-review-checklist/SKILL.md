---
name: code-review-checklist
description: Review a change (yours or someone else's) for correctness, security, and maintainability before it merges — what to check, in what order, and how to tell blocking issues from nits. Use when reviewing a diff or doing a final self-review pass.
---

# Code Review Checklist

## How to run the review

1. Read the stated intent first (PR description, commit messages, the task). Review against the intent — code can be perfect and still be the wrong change.
2. Read the diff top to bottom once without commenting; understand the whole shape before judging parts.
3. Then go category by category below. Separate **blocking** (wrong, unsafe, data-losing) from **non-blocking** (style, naming, taste) and label them as such.

## Correctness

- Does the code do what the intent says, for the main path AND the edges: empty input, maximum input, missing optional data, duplicate calls, concurrent calls?
- Error handling: failures are detected, typed/shaped consistently, and surfaced — not swallowed by empty catches, not converted into silent defaults.
- Off-by-ones, inverted conditions, wrong comparison operators, timezone/unit mismatches — read every changed condition literally once.
- State and ordering: does anything depend on execution order that is not guaranteed? Are retries idempotent where they can repeat?
- The tests in the change actually test the new behaviour (read them, don't just note they exist). Would they fail if the fix were reverted?

## Security

- Input from outside (requests, files, model/user content) is validated before use; nothing is concatenated into SQL, shell commands, HTML, or file paths unsanitised.
- Auth: every new endpoint/operation checks identity AND ownership of the specific resource.
- Secrets: none in code, config samples, tests, or logs. Logs never carry tokens, passwords, full request bodies with credentials, or personal data beyond need.
- File/path handling cannot escape its intended directory (traversal, symlink, absolute-path injection).
- New dependencies are necessary, maintained, and pinned; a new dependency for a 10-line helper is a finding.

## Data and compatibility

- Schema/data changes migrate existing data; the migration is reversible or the irreversibility is called out.
- API changes are backward compatible, or the versioning/deprecation is explicit. Renamed fields and changed defaults are compatibility breaks even when "internal".
- Stored formats (files, DB rows, cache entries) written by the old version are still readable, or a migration handles them.

## Maintainability

- Names say what things are; a reader who has never seen this code can follow the main path without opening five other files.
- No duplication of a rule that already exists elsewhere (validation, formatting, permission checks) — two copies will drift.
- Complexity is where the problem is complex, not where it was convenient: no premature abstraction, no dead code, no commented-out blocks, no leftover debug output.
- Comments explain why, not what. A comment that restates the code is noise; a missing comment on a non-obvious why is a finding.

## Performance sanity

- No queries/fetches inside loops that a single batched call replaces (N+1).
- No unbounded reads (whole table, whole file, whole list) introduced on a path that can grow.
- Nothing synchronous and slow (network, disk scans) added to a hot path or a render loop without caching/batching.

## The verdict

- Summarise: what you reviewed, blocking issues (with file/line and the failure scenario for each), non-blocking suggestions, and what you did NOT verify (e.g. "did not run the app", "migration not tested against production-shaped data").
- "Looks fine" without evidence of having checked the categories is not a review.

## Checklist

- [ ] Intent read; diff read fully before judging.
- [ ] Edge cases and error paths traced, not assumed.
- [ ] Security pass done: validation, auth/ownership, secrets, paths, dependencies.
- [ ] Compatibility of API and stored data considered.
- [ ] Blocking vs non-blocking clearly separated; unverified areas named.
