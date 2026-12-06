---
name: project-onboarding
label: 项目上手
description: Read-only onboarding that maps structure, run and test commands, real request paths and a reading order before any change.
version: 1.0.0
synax:
  applies-to: [explorer, planner, executor]
  permission-hints: [none]
---

# Project onboarding

Turn an unfamiliar workspace into a usable mental model. This is a read-only investigation: no edits, no installs, no generated project files.

## When to use

- The user is new to the repository, has just imported it, or asks how it works.
- Work is about to start and the blast radius is still unknown.

## Workflow

1. **Ground truth first.** Read the repository instruction files, README, package manifests and task scripts. Prefer executable definitions over prose when they disagree.
2. **Map the layers.** Name the entry points, domain modules, adapters, data access and configuration. Explain what each layer owns and which direction dependencies flow.
3. **Trace one real path.** Follow a representative request, command or job from its entry point through the modules it touches, including persistence and external calls.
4. **Build a reading order.** Pick the five to eight files a newcomer should read first, in order, with one sentence on why each matters.
5. **Map risk.** Call out the areas where a small change is most likely to regress behavior: shared state, migrations, permissions, concurrency, generated code.

## Rules

- Cite a file path for every structural claim; add a line reference when it disambiguates.
- Distinguish verified behavior from inference. Label guesses as guesses.
- Never present stale documentation as current behavior when the code says otherwise.
- Do not propose edits unless the user asks to change something.

## Output

Lead with a one-paragraph orientation, then:

- **Stack and commands** — install, run, build, test, type-check, exactly as defined in the repository.
- **Module map** — layers, responsibilities, dependency direction.
- **One path end to end** — numbered steps with file references.
- **Reading order** — ordered list with reasons.
- **Risk map and open questions**.

When the environment supports visual previews, accompany the module map with one compact interactive diagram. The diagram is an aid; the cited text remains the source of truth.
