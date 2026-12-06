import { describe, expect, it } from "vitest";
import type { AgentGoalState, AgentSession } from "../../adapters/transport/agentRuntime";
import {
  GOAL_STATUS_ICON,
  GOAL_STATUS_PHRASE,
  goalCanPause,
  goalCanResume,
  goalDurationCopy,
  goalEditErrors,
  goalLimitBelowUsed,
  goalRoundsOf,
  readGoalState,
} from "./goalBarModel";
import { goalElapsedMs } from "./goalBarClock";

const goal = (over: Partial<AgentGoalState> = {}): AgentGoalState => ({
  version: 2,
  objective: "Ship the goal bar",
  doneWhen: "The bar renders the four states",
  status: "active",
  rounds: 3,
  maxRounds: 20,
  idleRounds: 0,
  updatedAt: "2026-11-27T00:00:00.000Z",
  ...over,
});

describe("readGoalState", () => {
  it("reads the v2 record the server writes", () => {
    const value = goal({ check: { note: "npm test green", at: "2026-11-27T01:00:00.000Z" } });
    expect(readGoalState({ goal: value })).toEqual(value);
  });

  it("treats a record from the retired plan mode as no goal", () => {
    
    expect(
      readGoalState({
        goal: { objective: "Ship it", status: "executing", acceptanceEvidence: [] },
        plan: { status: "approved", acceptanceCriteria: ["tests pass"] },
      }),
    ).toBeNull();
  });

  it("treats an unreadable v2 record as no goal", () => {
    expect(readGoalState({ goal: { ...goal(), objective: "  " } })).toBeNull();
    expect(readGoalState({ goal: { ...goal(), status: "planning" } })).toBeNull();
    expect(readGoalState({ goal: { ...goal(), rounds: "3" } })).toBeNull();
    expect(readGoalState({ goal: [] })).toBeNull();
    expect(readGoalState({})).toBeNull();
    expect(readGoalState(null)).toBeNull();
  });
});

describe("status presentation", () => {
  it("gives each state its own phrase and glyph", () => {
    expect(GOAL_STATUS_PHRASE).toEqual({
      active: "goalStatusActive",
      paused: "goalStatusPaused",
      done: "goalStatusDone",
      blocked: "goalStatusBlocked",
    });
    expect(GOAL_STATUS_ICON).toEqual({
      active: "progress",
      paused: "pause",
      done: "done",
      blocked: "blocked",
    });
  });

  it("offers pause only while running, resume only while resting", () => {
    expect(goalCanPause("active")).toBe(true);
    expect(goalCanPause("paused")).toBe(false);
    expect(goalCanPause("done")).toBe(false);
    expect(goalCanResume("paused")).toBe(true);
    expect(goalCanResume("blocked")).toBe(true);
    expect(goalCanResume("done")).toBe(false);
  });
});

describe("goalDurationCopy", () => {
  it("steps through the three shapes", () => {
    expect(goalDurationCopy(0)).toEqual({ key: "goalDurationUnderMinute" });
    expect(goalDurationCopy(59_000)).toEqual({ key: "goalDurationUnderMinute" });
    expect(goalDurationCopy(12 * 60_000)).toEqual({ key: "goalDurationMinutes", vars: { n: 12 } });
    expect(goalDurationCopy((60 + 5) * 60_000)).toEqual({ key: "goalDurationHours", vars: { h: 1, m: 5 } });
    expect(goalDurationCopy(2 * 60 * 60_000)).toEqual({ key: "goalDurationHoursOnly", vars: { h: 2 } });
  });

  it("never reads backwards", () => {
    expect(goalDurationCopy(-5_000)).toEqual({ key: "goalDurationUnderMinute" });
  });
});

describe("goalRoundsOf", () => {
  it("reports rounds used against the activation budget", () => {
    expect(goalRoundsOf(goal())).toEqual({ used: 3, max: 20, overLimit: false });
  });

  it("flags a limit lowered below the rounds already spent", () => {
    expect(goalRoundsOf(goal({ rounds: 20, maxRounds: 5 }))).toEqual({
      used: 20,
      max: 5,
      overLimit: true,
    });
  });
});

describe("goalEditErrors", () => {
  const draft = { objective: "Ship", doneWhen: "", maxRounds: 20 };

  it("accepts the shape the route accepts", () => {
    expect(goalEditErrors(draft)).toEqual([]);
  });

  it("reports an empty objective, over-long text and out-of-range rounds", () => {
    expect(goalEditErrors({ ...draft, objective: "   " })).toContain("objectiveEmpty");
    expect(goalEditErrors({ ...draft, objective: "x".repeat(16_001) })).toContain(
      "objectiveTooLong",
    );
    expect(goalEditErrors({ ...draft, doneWhen: "x".repeat(16_001) })).toContain(
      "doneWhenTooLong",
    );
    expect(goalEditErrors({ ...draft, maxRounds: 0 })).toContain("maxRoundsInvalid");
    expect(goalEditErrors({ ...draft, maxRounds: 201 })).toContain("maxRoundsInvalid");
    expect(goalEditErrors({ ...draft, maxRounds: null })).toContain("maxRoundsInvalid");
    expect(goalEditErrors({ ...draft, maxRounds: 2.5 })).toContain("maxRoundsInvalid");
  });

  it("warns when the draft limit is below the rounds used", () => {
    expect(goalLimitBelowUsed({ ...draft, maxRounds: 5 }, goal({ rounds: 20 }))).toBe(true);
    expect(goalLimitBelowUsed({ ...draft, maxRounds: 20 }, goal({ rounds: 20 }))).toBe(false);
  });
});

describe("persisted goal clock", () => {
  const start = 1_000_000;
  const running = {
    status: "running", activeRunId: "run",
    sessionMetadata: { goalTiming: { elapsedMs: 90_000, runningSinceMs: start, runId: "run" } },
  } as const;

  it("continues counting from the stored total and running interval on first render", () => {
    expect(goalElapsedMs(running, goal(), start + 30_000)).toBe(120_000);
    expect(goalElapsedMs(running, goal(), start - 1)).toBe(90_000);
  });

  it.each(["paused", "blocked", "done"] as const)("keeps a %s goal frozen while a round settles", (status) => {
    expect(goalElapsedMs(running, goal({ status }), start + 600_000)).toBe(90_000);
  });

  it.each<AgentSession["status"]>(["queued", "completed", "waiting_input", "waiting_permission"])(
    "keeps the stored total when the session is %s", (status) => {
      expect(goalElapsedMs({ ...running, status }, goal(), start + 600_000)).toBe(90_000);
    },
  );

  it("starts at zero for a legacy goal without stored timing", () => {
    expect(goalElapsedMs({ ...running, sessionMetadata: {} }, goal(), start + 600_000)).toBe(0);
  });
});
