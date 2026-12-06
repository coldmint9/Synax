import { beforeEach, describe, expect, it } from "vitest";
import { SUPER_CONTINUATION_PREFIX } from "../../../../../packages/contracts/super-coding.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { toolRegistry } from "../tool-registry.js";
import { planSessionResume } from "../auto-resume/contracts.js";
import {
  buildGoalRuntimeState,
  GOAL_SUMMARY_NUDGE_PREFIX,
  goalAfterUserAction,
  goalContinuationInput,
  goalResumeInput,
  goalStopPatch,
  prepareGoalTurn,
  recordGoalRound,
  sessionGoal,
} from "../goal-runtime.js";
import { applyModelReport, createGoal, markSummaryWritten, pauseGoal, readGoal, type GoalState } from "../goal-state.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
});

const NOW = new Date().toISOString();
let runCounter = 0;

function goalSession(mode: "goal" | "chat" = "goal") {
  return agentSessionRuntime.create({
    projectId: "project-alpha", profileId: "synax", prompt: "Make the build green",
    sessionMetadata: { mode },
  });
}

function setGoal(sessionId: string, goal: GoalState | Record<string, unknown>) {
  store.updateSessionMetadata(sessionId, { goal });
}


function settledRound(sessionId: string, options: { status?: "completed" | "failed"; tool?: boolean; reply?: string } = {}) {
  const id = `goal-run-${++runCounter}`;
  const now = new Date(Date.now() + runCounter).toISOString();
  const run = store.appendRun({ id, sessionId, status: options.status ?? "completed", startedAt: now, completedAt: now,
    triggerMessageId: null, currentStep: options.tool ? 2 : 1, stopReason: "completed", model: null, metadata: {} });
  if (options.tool) {
    store.appendRunStep({ id: `${id}-step`, sessionId, runId: id, index: 1, status: "completed", startedAt: now,
      completedAt: now, model: null, finishReason: "tool-calls", metadata: {} });
    store.appendToolCall({ id: `${id}-call`, sessionId, runId: id, stepId: `${id}-step`, toolId: "file.write",
      category: "write", status: "completed", inputRef: { path: `f${runCounter}` }, outputRef: { ok: runCounter },
      argsHash: `hash-${runCounter}`, permissionDecisionId: null, startedAt: now, endedAt: now, error: null } as never);
  }
  store.updateSession(sessionId, { status: "completed", activeRunId: null, completedAt: now });
  return run;
}

const goalOf = (sessionId: string) => readGoal(store.getSession(sessionId).sessionMetadata)!;

describe("goal sessions", () => {
  it("start with an active goal built from the request", () => {
    const session = goalSession();
    expect(sessionGoal(store.getSession(session.id))).toMatchObject({ objective: "Make the build green", status: "active", rounds: 0 });
    expect(sessionGoal(store.getSession(goalSession("chat").id))).toBeNull();
  });

  it("mounts goal.update only for root goal sessions", () => {
    const ids = (id: string) => toolRegistry.listForSession(id, { includeGated: true }).map(tool => tool.id);
    expect(ids(goalSession().id)).toContain("goal.update");
    expect(ids(goalSession("chat").id)).not.toContain("goal.update");
  });

  it("puts the goal and a define-first instruction in the runtime state", () => {
    const session = goalSession();
    const state = buildGoalRuntimeState(store.getSession(session.id).sessionMetadata)!;
    expect(state).toContain("Objective: Make the build green");
    expect(state).toMatch(/goal\.update\(action="define"/);
    setGoal(session.id, pauseGoal(goalOf(session.id), NOW));
    expect(buildGoalRuntimeState(store.getSession(session.id).sessionMetadata)).toMatch(/Do not continue it on your own/);
  });
});

describe("goal continuation", () => {
  it("keeps the goal round budget when a background Super turn settles", () => {
    const session = goalSession();
    const run = settledRound(session.id);
    store.updateRun(run.id, { metadata: { runtime: { input: {
      message: `${SUPER_CONTINUATION_PREFIX}\nReview the graph settlement.`,
      messageSource: "system_injection",
    } } } });

    expect(goalContinuationInput(session.id, run.id)?.message).toMatch(/^Continue the goal \(round 1 of 20\)/);
    expect(goalOf(session.id)).toMatchObject({ status: "active", rounds: 0 });
  });

  it("continues an active goal after a settled round, counting it once", () => {
    const session = goalSession();
    const run = settledRound(session.id, { tool: true });
    const next = goalContinuationInput(session.id, run.id);
    expect(next?.messageSource).toBe("system_injection");
    expect(next?.message).toMatch(/^Continue the goal \(round 2 of 20\)/);
    expect(next?.message).toContain("Objective: Make the build green");
    expect(goalOf(session.id)).toMatchObject({ rounds: 1, idleRounds: 0, lastRunId: run.id });
    
    goalContinuationInput(session.id, run.id);
    recordGoalRound(session.id, run.id);
    expect(goalOf(session.id).rounds).toBe(1);
  });

  it("stops when the model reported blocked, and does not start a summary", () => {
    const blocked = goalSession();
    setGoal(blocked.id, applyModelReport(goalOf(blocked.id), { action: "blocked", reason: "Needs the staging key" }, NOW));
    expect(goalContinuationInput(blocked.id, settledRound(blocked.id, { status: "failed" }).id)).toBeNull();
  });

  it("starts exactly one closing summary after done, without counting it as a work round", () => {
    const session = goalSession();
    setGoal(session.id, { ...goalOf(session.id), rounds: 4, maxRounds: 5 });
    setGoal(session.id, applyModelReport({ ...goalOf(session.id), doneWhen: "tests pass" }, { action: "done", evidence: "npm test: 12 passed, exit 0" }, NOW));
    const declared = settledRound(session.id, { tool: true });
    const summary = goalContinuationInput(session.id, declared.id);
    expect(summary?.messageSource).toBe("system_injection");
    expect(summary?.message?.startsWith(GOAL_SUMMARY_NUDGE_PREFIX)).toBe(true);
    expect(summary?.message).toContain("Do not start new work");
    expect(goalOf(session.id)).toMatchObject({ status: "done", rounds: 4, summary: { status: "pending" } });

    const later = new Date(Date.parse(NOW) + 1_000).toISOString();
    const summaryRun = store.appendRun({
      id: `goal-summary-${declared.id}`, sessionId: session.id, status: "completed",
      startedAt: later, completedAt: later, triggerMessageId: null, currentStep: 1, stopReason: "completed",
      model: null, metadata: { runtime: { input: summary } },
    });
    store.updateSession(session.id, { status: "completed", activeRunId: null, completedAt: NOW });
    expect(goalContinuationInput(session.id, summaryRun.id)).toBeNull();
    expect(goalOf(session.id)).toMatchObject({ status: "done", rounds: 4, summary: { status: "written" } });
  });

  it("does not start a summary for a goal that was already done before this existed", () => {
    const session = goalSession();
    
    const finished = applyModelReport({ ...goalOf(session.id), doneWhen: "ok" }, { action: "done", evidence: "verified: all good" }, NOW);
    const { summary, ...rest } = finished;
    setGoal(session.id, rest);
    void summary;
    expect(goalOf(session.id).summary).toBeUndefined();
    expect(goalContinuationInput(session.id, settledRound(session.id, { tool: true }).id)).toBeNull();
    expect(goalResumeInput(session.id, { byUser: true })).toBeNull();
    expect(goalResumeInput(session.id, { byUser: false })).toBeNull();
  });

  it("closes the pending summary in the same run when the model already wrote it", () => {
    const session = goalSession();
    setGoal(session.id, applyModelReport({ ...goalOf(session.id), doneWhen: "tests pass" }, { action: "done", evidence: "npm test: 12 passed, exit 0" }, NOW));
    const run = settledRound(session.id, { tool: true });
    const doneAt = run.startedAt;
    const later = new Date(Date.parse(doneAt) + 1_000).toISOString();
    store.appendToolCall({
      id: `${run.id}-done`, sessionId: session.id, runId: run.id, stepId: `${run.id}-step`,
      toolId: "goal.update", category: "read", status: "completed",
      inputRef: { action: "done", evidence: "npm test: 12 passed, exit 0" }, outputRef: { status: "done" },
      argsHash: "done-hash", permissionDecisionId: null, startedAt: doneAt, endedAt: doneAt, error: null,
    } as never);
    store.appendMessage({
      id: `${run.id}-pre`, sessionId: session.id, runId: run.id, stepId: `${run.id}-step`,
      role: "assistant", content: "I will mark this done now.", metadata: {}, createdAt: new Date(Date.parse(doneAt) - 1_000).toISOString(),
    });
    expect(goalContinuationInput(session.id, run.id)?.message?.startsWith(GOAL_SUMMARY_NUDGE_PREFIX)).toBe(true);
    expect(goalOf(session.id).summary).toMatchObject({ status: "pending" });
    store.appendRunStep({
      id: `${run.id}-step-2`, sessionId: session.id, runId: run.id, index: 2, status: "completed",
      startedAt: later, completedAt: later, model: null, finishReason: "stop", metadata: {},
    });
    store.appendMessage({
      id: `${run.id}-summary`, sessionId: session.id, runId: run.id, stepId: `${run.id}-step-2`,
      role: "assistant", content: "All 12 tests passed. The fixture is green; nothing left.", metadata: {}, createdAt: later,
    });
    expect(goalContinuationInput(session.id, run.id)).toBeNull();
    expect(goalOf(session.id)).toMatchObject({ status: "done", rounds: 0, summary: { status: "written" } });
  });

  it("recognizes a sidecar-spelled done tool even when argument refs are missing", () => {
    const session = goalSession();
    setGoal(session.id, applyModelReport({ ...goalOf(session.id), doneWhen: "tests pass" }, { action: "done", evidence: "npm test: 12 passed, exit 0" }, NOW));
    const run = settledRound(session.id, { tool: true });
    store.appendToolCall({
      id: `${run.id}-done`, sessionId: session.id, runId: run.id, stepId: `${run.id}-step`,
      toolId: "goal_update", category: "read", status: "completed",
      inputRef: null, outputRef: null,
      argsHash: "done-hash", permissionDecisionId: null, startedAt: run.startedAt, endedAt: run.startedAt, error: null,
    } as never);
    expect(goalContinuationInput(session.id, run.id)).toBeNull();
    expect(goalOf(session.id)).toMatchObject({ status: "done", summary: { status: "written" } });
  });

  it("stops after a user pause or stop", () => {
    const paused = goalSession();
    setGoal(paused.id, goalAfterUserAction(store.getSession(paused.id), { action: "pause" }));
    expect(goalContinuationInput(paused.id, settledRound(paused.id, { tool: true }).id)).toBeNull();

    const stopped = goalSession();
    const run = settledRound(stopped.id, { tool: true });
    store.updateSessionMetadata(stopped.id, { manualStop: { at: NOW, reason: "Stopped by user." }, ...goalStopPatch(store.getSession(stopped.id)) });
    expect(goalOf(stopped.id)).toMatchObject({ status: "paused", reason: "Stopped by the user." });
    expect(goalContinuationInput(stopped.id, run.id)).toBeNull();

    const pending = goalSession();
    setGoal(pending.id, applyModelReport({ ...goalOf(pending.id), doneWhen: "ok" }, { action: "done", evidence: "verified: all good" }, NOW));
    const pendingRun = settledRound(pending.id, { tool: true });
    store.updateSessionMetadata(pending.id, { manualStop: { at: NOW, reason: "Stopped by user." }, ...goalStopPatch(store.getSession(pending.id)) });
    expect(goalOf(pending.id)).toMatchObject({ status: "done", summary: { status: "written" } });
    expect(goalContinuationInput(pending.id, pendingRun.id)).toBeNull();
    expect(goalResumeInput(pending.id, { byUser: true })).toBeNull();
  });

  it("does not continue while the session is held by something else", () => {
    const session = goalSession();
    const older = settledRound(session.id, { tool: true });
    settledRound(session.id, { tool: true });
    
    expect(goalContinuationInput(session.id, older.id)).toBeNull();
    const latest = settledRound(session.id, { tool: true });
    store.updateSession(session.id, { activeRunId: "someone-else" });
    expect(goalContinuationInput(session.id, latest.id)).toBeNull();
  });

  it("pauses at the round limit", () => {
    const session = goalSession();
    setGoal(session.id, { ...goalOf(session.id), maxRounds: 2 });
    expect(goalContinuationInput(session.id, settledRound(session.id, { tool: true }).id)).not.toBeNull();
    expect(goalContinuationInput(session.id, settledRound(session.id, { tool: true }).id)).toBeNull();
    expect(goalOf(session.id)).toMatchObject({ status: "paused", rounds: 2 });
    expect(goalOf(session.id).reason).toMatch(/limit of 2 rounds/);
  });

  it("pauses after rounds that only talk", () => {
    const session = goalSession();
    expect(goalContinuationInput(session.id, settledRound(session.id).id)).not.toBeNull();
    expect(goalContinuationInput(session.id, settledRound(session.id).id)).not.toBeNull();
    expect(goalContinuationInput(session.id, settledRound(session.id).id)).toBeNull();
    expect(goalOf(session.id)).toMatchObject({ status: "paused", idleRounds: 3 });
  });

  it("never continues a chat session or a subagent", () => {
    const chat = goalSession("chat");
    setGoal(chat.id, createGoal("Leftover", NOW));
    expect(goalContinuationInput(chat.id, settledRound(chat.id, { tool: true }).id)).toBeNull();
  });
});

describe("user turns and resume", () => {
  it("lets a user message steer, reopen or replace the goal; runtime nudges do not", () => {
    const session = goalSession();
    setGoal(session.id, pauseGoal({ ...goalOf(session.id), rounds: 5 }, NOW));
    expect(prepareGoalTurn(session.id, { message: "Continue", messageSource: "system_injection" })).toBeNull();
    expect(goalOf(session.id).status).toBe("paused");
    expect(prepareGoalTurn(session.id, { message: "try the other API" })).toMatchObject({ status: "active", rounds: 0 });
    setGoal(session.id, applyModelReport({ ...goalOf(session.id), doneWhen: "x works" }, { action: "done", evidence: "x works: verified by test" }, NOW));
    expect(goalOf(session.id).summary).toMatchObject({ status: "pending" });
    expect(prepareGoalTurn(session.id, { message: "Next: write docs" })).toMatchObject({ objective: "Next: write docs", status: "active", doneWhen: null });
    expect(goalContinuationInput(session.id, settledRound(session.id, { tool: true }).id)?.message).toMatch(/^Continue the goal/);
  });

  it("only a user resume reopens a parked goal", () => {
    const session = goalSession();
    settledRound(session.id, { tool: true });
    setGoal(session.id, applyModelReport(goalOf(session.id), { action: "blocked", reason: "Needs a key" }, NOW));
    expect(goalResumeInput(session.id, { byUser: false })).toBeNull();
    expect(goalOf(session.id).status).toBe("blocked");
    expect(goalResumeInput(session.id, { byUser: true })?.message).toMatch(/^Continue the goal \(round 1 of 20\)/);
    expect(goalOf(session.id)).toMatchObject({ status: "active", rounds: 0 });
    
    setGoal(session.id, applyModelReport({ ...goalOf(session.id), doneWhen: "ok" }, { action: "done", evidence: "verified: all good" }, NOW));
    expect(goalResumeInput(session.id, { byUser: false })?.message).toMatch(/^The goal is complete/);
    expect(goalOf(session.id).summary).toMatchObject({ status: "pending" });
    setGoal(session.id, markSummaryWritten(goalOf(session.id), NOW));
    expect(goalResumeInput(session.id, { byUser: true })).toBeNull();
  });

  it("edits the done-condition and budget only through the user", () => {
    const session = goalSession();
    const edited = goalAfterUserAction(store.getSession(session.id), { action: "edit", doneWhen: "lint passes", maxRounds: 5 });
    expect(edited).toMatchObject({ doneWhen: "lint passes", maxRounds: 5 });
    expect(() => goalAfterUserAction(store.getSession(goalSession("chat").id), { action: "pause" })).toThrow(/not in goal mode/);
  });
});

describe("restart", () => {
  it("resumes an active goal whose next round never started, never a parked one", () => {
    const session = goalSession();
    settledRound(session.id, { tool: true });
    expect(planSessionResume(store.getSession(session.id))).toEqual({ resume: true, cause: "restart" });
    setGoal(session.id, pauseGoal(goalOf(session.id), NOW));
    expect(planSessionResume(store.getSession(session.id))).toEqual({ resume: false });
    
    setGoal(session.id, { objective: "Old", status: "executing" });
    expect(planSessionResume(store.getSession(session.id))).toEqual({ resume: false });
    const chat = goalSession("chat");
    settledRound(chat.id);
    expect(planSessionResume(store.getSession(chat.id))).toEqual({ resume: false });
  });

  it("continues a restarted round within the budget already spent", () => {
    const session = goalSession();
    setGoal(session.id, { ...goalOf(session.id), rounds: 7 });
    settledRound(session.id, { tool: true });
    expect(goalResumeInput(session.id, { byUser: false })?.message).toMatch(/round 8 of 20/);
    expect(goalOf(session.id).rounds).toBe(7);
  });
});
