---
name: change-digest
label: 变更说明
description: Turn the real working-tree diff and executed checks into commit or pull-request notes, without inventing evidence.
version: 1.0.0
synax:
  applies-to: [executor, planner]
  permission-hints: [none]
---

# Change digest

Describe what actually changed, why, and how it was checked. The diff and command output are the only evidence.

## Workflow

1. **Collect facts.** Read `git status` and the relevant diff. Note untracked files, deletions, generated output and accidental leftovers.
2. **Reconstruct intent.** Infer the goal from the change and the conversation. Separate intent from incidental edits; flag anything that does not belong.
3. **Record verification.** List only commands that were actually run, with their result. Mark unrun or stale checks explicitly.
4. **Assess risk.** Name user-visible behavior changes, migration or configuration needs, and rollback considerations.
5. **Draft the notes.** Keep them short enough to review and specific enough to reproduce.

## Structure

- **Purpose** — the problem and the outcome.
- **User-visible behavior** — what changes for the user or caller.
- **Implementation notes** — key decisions and trade-offs, not a file-by-file retelling.
- **Verification** — command, scope and result for each check.
- **Risk and follow-ups** — remaining gaps, flagged as verified or unverified.
- **Commit message** — one Conventional Commits subject plus a short body when needed.

## Rules

- Never claim a check passed if it was not run or if its result is unknown.
- Never mention files or behavior that the diff does not contain.
- Do not commit, push, tag, publish or open a pull request unless the user explicitly asks.
