---
name: test-augmentation
label: 测试补齐
description: Find untested behavior in a change and add focused tests that fail without the change, using the repository's existing framework.
version: 1.0.0
synax:
  applies-to: [executor, reviewer]
  permission-hints: [write]
---

# Test augmentation

Add tests because behavior is unprotected, not because a file exists.

## Workflow

1. **Find the contract.** Read the change and its callers. List the behaviors, boundaries and failure modes that the change introduces or alters.
2. **Reuse the harness.** Locate nearby tests, fixtures and helpers. Follow the existing file layout, naming and runner configuration; do not add a new test framework.
3. **Choose the smallest valuable set.** Cover the highest-risk behavior first: error handling, permissions, empty or invalid input, concurrency, migrations, serialization.
4. **Write failing-first tests.** Each new test must fail for the intended reason before the fix or implementation is complete, then pass. State the behavior it guards in its name.
5. **Avoid mirror tests.** Do not assert private implementation details, duplicate the implementation in the assertion, or add tests that can never fail.
6. **Run and report.** Run the focused test file first, then the nearest broader suite. Record the exact commands and results.

## Rules

- Never weaken assertions or delete existing coverage to make a suite green.
- If a test exposes a product defect, report the defect instead of encoding the wrong behavior.
- If a scenario cannot be tested with the current harness, describe the missing seam rather than mocking everything.
- Do not modify unrelated tests or shared fixtures without explaining why.

## Output

- **Added or changed tests** with paths and the behavior each guards.
- **Commands and results**, including failures that remain.
- **Not covered**, with the reason and the smallest seam that would make it testable.
