import { describe, expect, it } from "vitest";
import { nextChatOccurrence, resumeSchedule } from "../member-schedule-policy.js";
import type { FlowThreadWait } from "../thread-wait-policy.js";

describe("calendar schedules", () => {
  
  const first = new Date(2026, 2, 6, 9, 15).toISOString();
  const base = { key: "schedule", threadIds: [], until: first };
  const task = { firstAt: first, projectId: "work", instruction: "盘点", sourceMessageId: "m" };
  it.each([
    ["daily", 9],
    ["weekly", 13],
  ] as const)("keeps the requested wall clock after missed %s occurrences", (repeat, day) => {
    const wait: FlowThreadWait = { ...base, scheduled: { ...task, repeat } };
    expect(nextChatOccurrence(wait, new Date(2026, 2, 8, 13).getTime())).toBe(new Date(2026, 2, day, 9, 15).toISOString());
  });

  it("makes an overdue one-shot due on resume and preserves the remaining duration of a paused inspection", () => {
    const pausedAt = "2026-03-06T10:00:00Z";
    const now = "2026-03-06T16:00:00Z";
    expect(resumeSchedule({ ...base, until: pausedAt, pausedAt, scheduled: task }, now).until).toBe(now);
    const inspection = resumeSchedule({ ...base, until: "2026-03-06T10:15:00Z", deadlineAt: "2026-03-06T11:00:00Z", pausedAt }, now);
    expect(inspection.until).toBe("2026-03-06T16:15:00.000Z");
    expect(inspection.deadlineAt).toBe("2026-03-06T17:00:00.000Z");
    expect(inspection.pausedAt).toBeUndefined();
  });
});
