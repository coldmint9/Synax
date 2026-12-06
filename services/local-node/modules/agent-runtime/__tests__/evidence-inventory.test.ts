import { beforeEach, expect, it } from "vitest";
import { agentRuntimeStore as store } from "../session-store.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { belongsToPlanExecution, workOwnedCalls, workOwners } from "../evidence-inventory.js";
import { executorInput, resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";
import type { ToolCallRecord } from "../contracts.js";
import type { WorkRecord } from "../work-store.js";

beforeEach(async () => { await resetAgentRuntimeFixtures(); });

function receipt(sessionId: string, runId: string, stepId: string): ToolCallRecord {
  return {
    id: `tc_${stepId}`, sessionId, runId, stepId, modelToolCallId: `mtc_${stepId}`,
    toolId: "bash", category: "shell", mutability: "write", argsHash: "args",
    inputRef: null, inputSummary: "npm test", outputRef: { exitCode: 0 },
    outputSummary: "tests passed", status: "completed", permissionDecisionId: null,
    startedAt: "2026-11-11T00:00:00.000Z", endedAt: "2026-11-11T00:00:01.000Z", error: null,
  };
}

function work(sessionId: string): WorkRecord {
  return {
    id: "work-live", sessionId, parentWorkId: null, objective: "Ship the fix",
    requirements: [], status: "active", planRevision: null, acceptanceCriteria: [],
    evidence: [], remaining: [], nextAction: null, expectedEvidence: null,
    progressVersion: 1, changeVersion: 1, ledger: [], observedSteps: [],
    noProgressSteps: 0, decisionFailures: 0, checkpoint: null, verifications: [],
    changedPaths: [], hasChanges: true, legacyEvidenceIncomplete: false,
    result: null, reason: null, createdAt: "2026-11-11T00:00:00.000Z",
    updatedAt: "2026-11-11T00:00:00.000Z",
  };
}

it("ignores receipts whose step and run fell behind the compaction boundary", () => {
  const session = agentSessionRuntime.create({ ...executorInput, sessionMetadata: { mode: "chat" } });
  store.appendToolCall(receipt(session.id, "run_compacted", "stp_compacted"));

  
  expect(() => workOwnedCalls(work(session.id))).not.toThrow();
  expect(workOwnedCalls(work(session.id))).toEqual([]);
  expect(workOwners(work(session.id))).toHaveLength(1);
  expect(belongsToPlanExecution(receipt(session.id, "run_compacted", "stp_compacted"), {
    executionId: "goal-1", approvedRunId: "run_compacted", approvedStepIndex: 0,
  })).toBe(false);
});

it("keeps the approving run bounded by step index while the step is readable", () => {
  const session = agentSessionRuntime.create({ ...executorInput, sessionMetadata: { mode: "chat" } });
  const run = store.appendRun({ id: "run_governed", sessionId: session.id, status: "running",
    startedAt: "2026-11-11T00:00:00.000Z", completedAt: null, triggerMessageId: null,
    currentStep: 4, stopReason: null, model: null, metadata: { goalExecutionId: "goal-1" } });
  store.appendRunStep({ id: "stp_live", runId: run.id, sessionId: session.id, index: 3,
    status: "completed", model: null, startedAt: "2026-11-11T00:00:00.000Z",
    completedAt: "2026-11-11T00:00:01.000Z", finishReason: "stop", metadata: {} });

  const boundary = { executionId: "goal-1", approvedRunId: run.id, approvedStepIndex: 2 };
  expect(belongsToPlanExecution(receipt(session.id, run.id, "stp_live"), boundary)).toBe(true);
  
  expect(belongsToPlanExecution(receipt(session.id, run.id, "stp_pruned"), boundary)).toBe(true);
});

it("lets a later run cite what it verified, and still refuses pre-approval work", () => {
  const session = agentSessionRuntime.create({ ...executorInput, sessionMetadata: { mode: "chat" } });
  store.appendRun({ id: "run_approved", sessionId: session.id, status: "completed",
    startedAt: "2026-11-11T00:00:00.000Z", completedAt: null, triggerMessageId: null,
    currentStep: 1, stopReason: null, model: null, metadata: { goalExecutionId: "goal-1" } });
  const boundary = {
    executionId: "goal-1", approvedRunId: "run_approved", approvedStepIndex: 0,
    approvedAt: "2026-11-11T00:00:00.000Z",
  };
  const later = { ...receipt(session.id, "run_recovered", "stp_later"), endedAt: "2026-11-11T01:00:00.000Z" };
  expect(belongsToPlanExecution(later, boundary)).toBe(true);
  const before = { ...receipt(session.id, "run_recovered", "stp_before"), endedAt: "2026-11-10T23:00:00.000Z" };
  expect(belongsToPlanExecution(before, boundary)).toBe(false);
  
  store.appendRun({ id: "run_other", sessionId: session.id, status: "completed",
    startedAt: "2026-11-11T00:00:00.000Z", completedAt: null, triggerMessageId: null,
    currentStep: 1, stopReason: null, model: null, metadata: { goalExecutionId: "goal-old" } });
  const other = { ...receipt(session.id, "run_other", "stp_other"), endedAt: "2026-11-11T01:00:00.000Z" };
  expect(belongsToPlanExecution(other, boundary)).toBe(false);
});
