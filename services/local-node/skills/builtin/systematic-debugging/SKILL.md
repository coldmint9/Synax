---
name: systematic-debugging
label: 系统化排障
description: Evidence-driven debugging that reproduces, minimizes, proves a root cause and locks it with a regression test before fixing anything else.
version: 1.0.0
synax:
  applies-to: [executor, reviewer, explorer]
  permission-hints: [none]
---

# Systematic debugging

Debugging is hypothesis testing, not code guessing. Do not change production code until a falsifiable root cause exists.

## Workflow

1. **Reproduce.** Establish the smallest reliable reproduction: command, input, environment, frequency. If the report is incomplete, state exactly which observations are missing and ask for them once, then continue with what is available.
2. **Observe before theorizing.** Read the actual error, stack trace, logs, recent diff and the code on the failing path. Separate what was observed from what was assumed.
3. **Localize.** Narrow the failing region with bisection, targeted logging or minimal inputs. Prefer removing variables over adding instrumentation.
4. **State hypotheses.** For each candidate cause, write the observation that would prove it wrong. Test one variable at a time and record the result.
5. **Fix the cause.** Make the smallest change that addresses the proven cause. Explain why it is not merely suppressing the symptom.
6. **Lock it.** Add or extend a test that fails without the fix and passes with it. Run the focused test, then the nearest broader check.
7. **Report.** Summarize symptom, reproduction, evidence chain, root cause, fix, verification and residual risk.

## Rules

- Never claim a root cause that only explains part of the evidence.
- Never widen scope to unrelated defects discovered on the way; list them separately.
- If a fix cannot be verified, say so and describe what would verify it.
- Preserve existing behavior and unrelated work.

## Output

Use short sections: Reproduction, Evidence, Root cause, Fix, Verification, Residual risk, Follow-ups.
