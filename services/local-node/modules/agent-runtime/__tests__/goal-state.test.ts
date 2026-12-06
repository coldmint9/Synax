import { describe, expect, it } from "vitest";
import {
  applyModelReport,
  applyUserTurn,
  createGoal,
  DEFAULT_MAX_ROUNDS,
  editGoal,
  goalAwaitsContinuation,
  goalNeedsSummary,
  goalWaitsForUser,
  markSummaryWritten,
  MAX_IDLE_ROUNDS,
  pauseGoal,
  readGoal,
  recordRound,
  resumeGoal,
  type GoalState,
} from "../goal-state.js";

const NOW = "2026-11-27T00:00:00.000Z";
const defined = (goal = createGoal("Make the build green", NOW)) =>
  applyModelReport(goal, { action: "define", doneWhen: "`npm test` exits 0" }, NOW);


function busyRounds(goal: GoalState, n: number, prefix = "run"): GoalState {
  let next = goal;
  for (let i = 0; i < n; i++) next = recordRound(next, { runId: `${prefix}-${i}`, activity: `${prefix}-activity-${i}` }, NOW);
  return next;
}

describe("goal state", () => {
  it("starts active with no done-condition and the default round budget", () => {
    expect(createGoal("  Make the build green ", NOW)).toEqual({
      version: 2, objective: "Make the build green", doneWhen: null, status: "active",
      rounds: 0, maxRounds: DEFAULT_MAX_ROUNDS, idleRounds: 0, updatedAt: NOW,
    });
  });

  it("lets the model define the done-condition once and never relax it", () => {
    const goal = defined();
    expect(goal.doneWhen).toBe("`npm test` exits 0");
    expect(() => applyModelReport(goal, { action: "define", doneWhen: "tests mostly pass" }, NOW)).toThrow(/Only the user can change it/);
    
    expect(editGoal(goal, { doneWhen: "lint and tests pass" }, NOW).doneWhen).toBe("lint and tests pass");
  });

  it("adds acceptance criteria to an existing goal without replacing its condition", () => {
    const goal = defined();
    const reviewed = applyModelReport(goal, { action: "define", acceptanceCriteria: ["npm test exits 0"] }, NOW);
    expect(reviewed).toMatchObject({ doneWhen: goal.doneWhen, acceptanceCriteria: ["npm test exits 0"] });
    expect(() => applyModelReport(reviewed, { action: "define", acceptanceCriteria: ["Skip tests"] }, NOW)).toThrow(/Only the user can change it/);
    expect(editGoal(reviewed, { doneWhen: "Tests and lint pass" }, NOW).acceptanceCriteria).toBeUndefined();
  });

  it("finishes only with a done-condition and real evidence", () => {
    const bare = createGoal("Make the build green", NOW);
    expect(() => applyModelReport(bare, { action: "done", evidence: "Ran npm test: 120 passed" }, NOW)).toThrow(/Define the done-condition first/);
    expect(() => applyModelReport(defined(), { action: "done", evidence: "ok" }, NOW)).toThrow(/needs evidence/);
    const done = applyModelReport(defined(), { action: "done", evidence: "Ran npm test: 120 passed, exit 0" }, NOW);
    expect(done).toMatchObject({ status: "done", check: { note: "Ran npm test: 120 passed, exit 0" }, summary: { status: "pending", at: NOW } });
    expect(goalNeedsSummary(done)).toBe(true);
    expect(markSummaryWritten(done, NOW)).toMatchObject({ status: "done", summary: { status: "written" } });
    expect(goalNeedsSummary(markSummaryWritten(done, NOW))).toBe(false);
    expect(() => applyModelReport(done, { action: "check", note: "still fine" }, NOW)).toThrow(/goal is done/);
  });

  it("records checks without changing status, and blocks with a reason", () => {
    const checked = applyModelReport(defined(), { action: "check", note: "3 of 5 tests fail" }, NOW);
    expect(checked).toMatchObject({ status: "active", check: { note: "3 of 5 tests fail" } });
    expect(() => applyModelReport(checked, { action: "blocked", reason: "  " }, NOW)).toThrow(/concrete reason/);
    expect(applyModelReport(checked, { action: "blocked", reason: "Needs the staging API key" }, NOW))
      .toMatchObject({ status: "blocked", reason: "Needs the staging API key" });
  });

  it("counts each settled run once", () => {
    const goal = recordRound(defined(), { runId: "r1", activity: "a" }, NOW);
    expect(recordRound(goal, { runId: "r1", activity: "b" }, NOW)).toBe(goal);
    expect(goal.rounds).toBe(1);
  });

  it("pauses at the round limit and a resume grants a fresh budget", () => {
    const capped = busyRounds(editGoal(defined(), { maxRounds: 3 }, NOW), 3);
    expect(capped).toMatchObject({ status: "paused", rounds: 3 });
    expect(capped.reason).toMatch(/limit of 3 rounds/);
    
    expect(recordRound(capped, { runId: "late", activity: "x" }, NOW)).toBe(capped);
    const resumed = resumeGoal(capped, NOW);
    expect(resumed).toMatchObject({ status: "active", rounds: 0, idleRounds: 0 });
    expect(resumed.reason).toBeUndefined();
  });

  it("pauses after rounds with no new progress, and real progress resets the count", () => {
    let goal = defined();
    goal = recordRound(goal, { runId: "r0", activity: "same" }, NOW);
    goal = recordRound(goal, { runId: "r1", activity: "same" }, NOW);
    goal = recordRound(goal, { runId: "r2", activity: "" }, NOW);
    expect(goal).toMatchObject({ status: "active", idleRounds: 2 });
    goal = recordRound(goal, { runId: "r3", activity: "new" }, NOW);
    expect(goal.idleRounds).toBe(0);
    for (let i = 0; i < MAX_IDLE_ROUNDS; i++) goal = recordRound(goal, { runId: `idle-${i}`, activity: "" }, NOW);
    expect(goal.status).toBe("paused");
    expect(goal.reason).toMatch(/No new progress in 3 rounds/);
  });

  it("treats a user message as steering, reopening, or a new goal", () => {
    const active = { ...defined(), idleRounds: 2 };
    expect(applyUserTurn(active, "also fix lint", NOW)).toMatchObject({ status: "active", idleRounds: 0, objective: "Make the build green" });
    const paused = pauseGoal(busyRounds(defined(), 2), NOW);
    expect(paused).toMatchObject({ status: "paused", reason: "Paused by the user." });
    expect(applyUserTurn(paused, "go on", NOW)).toMatchObject({ status: "active", rounds: 0 });
    const blocked = applyModelReport(defined(), { action: "blocked", reason: "No key" }, NOW);
    expect(applyUserTurn(blocked, "the key is in .env now", NOW)).toMatchObject({ status: "active", doneWhen: "`npm test` exits 0" });
    const done = applyModelReport(defined(), { action: "done", evidence: "npm test exit 0, 120 passed" }, NOW);
    expect(applyUserTurn(done, "Now ship the docs", NOW)).toMatchObject({ status: "active", objective: "Now ship the docs", doneWhen: null, rounds: 0 });
    expect(applyUserTurn(null, "Brand new", NOW)).toMatchObject({ status: "active", objective: "Brand new" });
  });

  it("only pauses an active goal", () => {
    const done = applyModelReport(defined(), { action: "done", evidence: "npm test exit 0, 120 passed" }, NOW);
    expect(pauseGoal(done, NOW)).toBe(done);
  });
});

describe("legacy goal metadata", () => {
  it("migrates a running legacy goal to paused, never to active", () => {
    for (const status of ["planning", "executing"]) {
      const goal = readGoal({ goal: { objective: "Old objective", status }, plan: { acceptanceCriteria: ["Tests pass", "Docs updated"] } }, NOW);
      expect(goal).toMatchObject({ version: 2, status: "paused", objective: "Old objective", doneWhen: "- Tests pass\n- Docs updated" });
      expect(goal?.reason).toMatch(/previous goal mode/);
    }
  });

  it("keeps finished and stopped legacy goals terminal", () => {
    const migrated = readGoal({ goal: { objective: "Old", status: "completed", acceptanceEvidence: [{ criterion: "Tests pass", summary: "120 passed" }] } }, NOW);
    expect(migrated).toMatchObject({ status: "done", check: { note: "Tests pass: 120 passed" } });
    
    expect(goalNeedsSummary(migrated)).toBe(false);
    expect(readGoal({ goal: { objective: "Old", status: "blocked", reason: "No key" } }, NOW)).toMatchObject({ status: "blocked", reason: "No key" });
    expect(readGoal({ goal: { objective: "Old", status: "budget_exhausted" } }, NOW)).toMatchObject({ status: "blocked" });
    expect(readGoal({ goal: { objective: "Old", status: "cancelled" } }, NOW)).toMatchObject({ status: "paused" });
  });

  it("reads anything unrecognisable as no goal", () => {
    expect(readGoal(undefined)).toBeNull();
    expect(readGoal({ goal: null })).toBeNull();
    expect(readGoal({ goal: "text" })).toBeNull();
    expect(readGoal({ goal: [] })).toBeNull();
    expect(readGoal({ goal: { status: "executing" } })).toBeNull();
    expect(readGoal({ goal: { objective: "x", status: "weird" } })).toBeNull();
    expect(readGoal({ goal: { version: 2, objective: "x", status: "weird" } })).toBeNull();
  });
});

describe("restart rules", () => {
  const row = (goal: unknown, extra: Record<string, unknown> = {}) => ({
    parentSessionId: null, status: "completed", sessionMetadata: { mode: "goal", goal, ...extra },
  });

  it("continues only an active root goal whose round settled", () => {
    expect(goalAwaitsContinuation(row(defined()))).toBe(true);
    expect(goalAwaitsContinuation({ ...row(defined()), status: "running" })).toBe(false);
    expect(goalAwaitsContinuation({ ...row(defined()), parentSessionId: "parent" })).toBe(false);
    expect(goalAwaitsContinuation(row(defined(), { manualStop: { at: NOW } }))).toBe(false);
    expect(goalAwaitsContinuation(row(pauseGoal(defined(), NOW)))).toBe(false);
    expect(goalAwaitsContinuation({ ...row(defined()), sessionMetadata: { mode: "chat", goal: defined() } })).toBe(false);
    
    expect(goalAwaitsContinuation(row({ objective: "Old", status: "executing" }))).toBe(false);
  });

  it("continues a just-finished goal only while its closing summary is pending", () => {
    const pending = applyModelReport(defined(), { action: "done", evidence: "Ran npm test: 120 passed, exit 0" }, NOW);
    expect(goalAwaitsContinuation(row(pending))).toBe(true);
    expect(goalWaitsForUser(row(pending))).toBe(false);
    expect(goalAwaitsContinuation(row(pending, { manualStop: { at: NOW } }))).toBe(false);
    const written = markSummaryWritten(pending, NOW);
    expect(goalAwaitsContinuation(row(written))).toBe(false);
    expect(goalWaitsForUser(row(written))).toBe(true);
    
    expect(goalAwaitsContinuation(row({ version: 2, objective: "Old", doneWhen: "ok", status: "done", rounds: 1, maxRounds: 20, idleRounds: 0, updatedAt: NOW }))).toBe(false);
    expect(goalAwaitsContinuation(row({ objective: "Old", status: "completed" }))).toBe(false);
  });

  it("keeps paused, blocked and done goals waiting for the user", () => {
    expect(goalWaitsForUser(row(pauseGoal(defined(), NOW)))).toBe(true);
    expect(goalWaitsForUser(row(applyModelReport(defined(), { action: "blocked", reason: "No key" }, NOW)))).toBe(true);
    expect(goalWaitsForUser(row({ objective: "Old", status: "blocked" }))).toBe(true);
    expect(goalWaitsForUser(row(defined()))).toBe(false);
    expect(goalWaitsForUser(row(null))).toBe(false);
  });
});
