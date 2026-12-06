import { expect, it } from "vitest";
import { COMPACTION_HEAL_SUMMARY, healsCompactionBoundaryMiss } from "../context-compaction-recovery.js";
import {
  AgentNotFoundError,
  AgentRuntimeError,
  AgentValidationError,
} from "../runtime-errors.js";
import { isUserStopReason, resumeDecisionForPatch } from "../auto-resume/contracts.js";

it("continues a run that only lost a record behind its own compaction boundary", () => {
  expect(healsCompactionBoundaryMiss(new AgentNotFoundError("stp_behind_boundary"), true)).toBe(true);
  
  expect(healsCompactionBoundaryMiss(new AgentNotFoundError("stp_behind_boundary"), false)).toBe(false);
});

it("keeps every other failure loud", () => {
  expect(healsCompactionBoundaryMiss(new AgentValidationError("bad tool arguments"), true)).toBe(false);
  expect(healsCompactionBoundaryMiss(new AgentRuntimeError("history is broken", "HISTORY_ERROR", 500), true)).toBe(false);
  expect(healsCompactionBoundaryMiss("network down", true)).toBe(false);
});

it("records a resumable pause the auto-resume supervisor continues on its own", () => {
  expect(isUserStopReason(COMPACTION_HEAL_SUMMARY)).toBe(false);
  expect(resumeDecisionForPatch("paused", null)).toBe("restart");
});
