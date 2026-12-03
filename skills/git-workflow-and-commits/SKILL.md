---
name: git-workflow-and-commits
description: Use git so history stays useful — atomic commits, honest messages, safe branching, and recovering from mistakes without destroying work. Use when committing, branching, merging, rebasing, or cleaning up a change.
---

# Git Workflow and Commits

## Commits are units of meaning

- One commit = one logical change that leaves the tree working (tests pass, app builds). "Fix bug + add feature + reformat file" is three commits.
- Stage deliberately: `git add -p` or add by path. Never `git add -A` blindly — that is how secrets, build output, and half-finished experiments get committed.
- Before committing, run `git status` and read the full `git diff --staged`. If anything in it surprises you, it does not go in.

## Messages that explain why

Format: a short imperative subject (≤ ~72 chars), a blank line, then a body when the why is not obvious.

```
Fix session expiry check comparing local time to UTC

The token expiry was stored in UTC but compared against local time,
logging users out early in positive-offset timezones. Compare both
sides in UTC and add a regression test with a +06:00 clock.
```

- Subject says what the change does; body says why it was needed and anything a future reader cannot see in the diff (alternatives rejected, links, caveats).
- Never "fix", "changes", "wip", or "update stuff" as a whole message. If you cannot summarise the commit, it is probably two commits.

## Branching

- Short-lived branches off the main branch, named by intent: `fix/session-expiry`, `feat/export-csv`. A branch older than a few days is a merge conflict being scheduled.
- Keep main always releasable. Unfinished work hides behind flags or stays on the branch — never "temporarily" broken commits on main.
- Rebase your branch onto main before merging if the project keeps linear history; merge if it doesn't. Follow the repo's existing convention, don't invent your own.

## Safety rules (non-negotiable)

- Never commit secrets: `.env`, keys, tokens, credentials files. Check `git diff --staged` for them every time; if one slips in, rotating the secret matters more than rewriting history.
- Never force-push a shared branch. `--force-with-lease` on your own feature branch only, and say so in the PR.
- Never rewrite history others have based work on (no rebase/amend of pushed shared commits).
- Destructive commands (`reset --hard`, `clean -fd`, `checkout -- .`) discard real work: before running one, state what will be lost, and prefer a stash or a backup branch (`git branch backup/before-reset`).

## Recovering from mistakes

- Committed too early / wrong content: `git reset --soft HEAD~1` keeps the changes staged for a redo.
- Wrong message on an unpushed commit: `git commit --amend`.
- Need one change from another branch: `git cherry-pick <sha>`.
- Lost a commit or a stash: `git reflog` — almost nothing in git is truly gone for 30 days. Look before panicking or redoing work.
- Merge went wrong mid-way: `git merge --abort` returns to the pre-merge state; then re-plan instead of resolving in a panic.

## Pull requests

- The PR description answers: what changed, why, how it was verified (tests run, manual checks), and what was NOT verified.
- Small PRs get reviewed; 1,000-line PRs get skimmed. Split by layer or by step when a change is big.
- The diff you request review on is the diff you read yourself first, in full.

## Checklist

- [ ] `git status` and the staged diff were read before committing.
- [ ] The commit is one logical change and the tree works at it.
- [ ] The message subject is imperative and the body explains why, when non-obvious.
- [ ] No secrets, build output, or editor files in the commit.
- [ ] Nothing shared was force-pushed or rewritten.
