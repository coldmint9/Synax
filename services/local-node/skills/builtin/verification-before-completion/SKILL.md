---
name: verification-before-completion
label: 完成前验证
description: Run the checks that prove the work, separate verified from unverified claims, and never report completion on assumption.
version: 1.0.0
synax:
  applies-to: [executor, reviewer, planner]
  permission-hints: [none]
---

# Verification before completion

Completion is a claim that needs evidence. Run the check before saying it is done.

## Checklist

1. Name the behavior that changed and the check that would fail if it regressed.
2. Run the smallest relevant check first, then the nearest broader check that covers the change.
3. Read the actual output. Do not infer success from the absence of a crash or from an earlier run.
4. Re-run after any subsequent edit that could affect the result. Earlier passes are stale once relevant code changes.
5. Report each check with its scope and result.

## Reporting

- **Verified** — command and result that directly prove the behavior.
- **Not run** — checks that were skipped, with the reason.
- **Stale** — results produced before a relevant change.
- **Blocked** — checks that could not run, with the concrete blocker.

## Rules

- Never describe a feature as working when only a subset was exercised.
- Never present a build, test or command as passing without its real output.
- Do not repeat a completed check without cause; reuse evidence that is still valid.
