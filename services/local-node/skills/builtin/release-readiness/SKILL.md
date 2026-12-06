---
name: release-readiness
label: 发布门禁
description: Gate a change before shipping with a PASS or BLOCK verdict backed by diff review, test evidence and an explicit unverified list.
version: 1.0.0
synax:
  applies-to: [reviewer, executor]
  permission-hints: [none]
---

# Release readiness

A release gate produces a decision and its evidence. It is not a code walkthrough.

## Checklist

1. **Scope** — the diff matches the stated intent; no debug leftovers, secrets, generated noise or unrelated edits.
2. **Correctness** — review the change against its callers, error paths, boundaries and concurrency assumptions.
3. **Tests** — existing coverage for the touched behavior; add focused tests only where a real gap blocks confidence.
4. **Execution** — run the build, type-check and relevant tests that the repository defines. Capture command, exit code and the decisive output.
5. **Operability** — configuration, migrations, feature flags, permissions and rollback path are understood.
6. **Communication** — change notes are accurate and ready to paste into a pull request.

## Verdict rules

- Return **BLOCK** when any item is a confirmed correctness, security or data-integrity issue, or when a required check failed.
- Return **PASS** only when every required check was executed and passed. Unrun checks are never treated as passing.
- List each blocker with file reference, failure mode and the smallest fix.
- Keep residual risks even in a PASS; state what was not covered.

## Output

- **Verdict** — PASS or BLOCK in the first line.
- **Evidence table** — check, command, result, artifact or file reference.
- **Blockers** — ordered by severity.
- **Unverified** — what could not be checked and why.
- **Rollback** — how to reverse the change.

Do not deploy, publish or merge. The gate recommends; the user decides.
