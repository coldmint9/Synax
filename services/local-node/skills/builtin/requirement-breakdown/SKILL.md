---
name: requirement-breakdown
label: 需求拆解
description: Turn a requirement into an ordered, verifiable implementation plan after checking reuse and ambiguities; stops before writing code.
version: 1.0.0
synax:
  applies-to: [planner, executor]
  permission-hints: [none]
---

# Requirement breakdown

Produce a plan another engineer can execute without re-deriving the design.

## Workflow

1. **Restate the problem.** State the goal, the user, the observable success condition and what is explicitly out of scope.
2. **Surface ambiguity.** List at most three questions whose answers change the design. Offer a recommended default for each so work can continue.
3. **Search before designing.** Look for existing capabilities, contracts, patterns and tests that already solve part of the problem. Prefer extending a stable interface over adding a parallel one.
4. **Map the impact.** Name affected modules, public contracts, data and configuration, external dependencies, permissions and migration needs.
5. **Sequence the work.** Break it into steps with dependencies and a completion check per step. Put the riskiest unknown earliest.
6. **Define acceptance.** Write acceptance criteria that a reviewer can verify from behavior, not from the presence of files.

## Rules

- Do not edit code or create scaffolding in this phase.
- Do not invent requirements that the user did not ask for; list optional extensions separately.
- If the requirement conflicts with existing architecture, say so with evidence and propose the smallest compatible path.
- Keep the plan proportional: a small change gets a short plan.

## Output

Sections: Goal, Open questions, Reuse, Impact, Steps, Acceptance criteria, Risks and rollback.

For a migration, record the target architecture, what can safely coexist at each boundary, the checks for each unit, and when the last old caller and temporary API can be removed.
