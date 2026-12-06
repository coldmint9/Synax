---
name: session-handoff
label: 会话交接
description: Summarize progress and pending decisions since the last update, or prepare a durable handoff for the next session.
version: 1.0.0
synax:
  applies-to: [executor, planner, reviewer, explorer]
  permission-hints: [write]
---

# Session handoff

For an in-chat status request, use Progress updates below. A durable handoff is written for someone who was not in this session and cannot ask questions.

## Content

1. **Objective and status** — what was being achieved, what is done, what is not.
2. **Decisions** — choices made, the reason, and alternatives that were rejected.
3. **Change map** — touched files and modules with one line on each role.
4. **Verification** — checks that were run with results; explicitly unverified items.
5. **Next actions** — ordered, each with a clear completion condition.
6. **Hazards** — fragile areas, pending approvals, external dependencies.

## Durable handoff workflow

1. Reconstruct the state from the conversation, the working tree and actual command results. Do not rely on memory alone.
2. Prefer durable facts over narration: paths, commands, identifiers, decisions.
3. Write the record to `.synax/handoff/<YYYY-MM-DD>-<slug>.md` inside the workspace when writes are permitted. Otherwise return the full record in the reply.
4. Reply with the path and a five-line summary; keep the body in the file.

## Rules

- Never claim work is complete without evidence.
- Do not include secrets, tokens or personal data.
- Keep it short enough to read in two minutes; link to files instead of pasting them.

## Progress updates
When the user asks to catch up, reply in the conversation. Start from their last message, summarize verified changes and blockers, and list any decisions they need to make. Create a durable handoff file only for an actual handoff.
