import { describe, expect, it } from "vitest";
import type { FlowThreadResult } from "../../../../../packages/contracts/flow.js";
import { namedCriteria, pendingAcceptance, withCurrentAcceptance } from "../thread-acceptance.js";

const record = { acceptance: namedCriteria(["条目甲", "条目乙"]) };

function result(reported: FlowThreadResult["checks"]): FlowThreadResult {
  return {
    threadId: "t1", runId: "r1", sessionId: "s1", at: "2026-12-04T00:00:00.000Z",
    outcome: "done", conclusion: "做完了", changes: [], checks: reported,
    risks: [], questions: [], requiredChecks: [],
  };
}

describe("acceptance stays the machine contract after role profiles are gone", () => {
  it("keeps a reported, failed item pending and downgrades done", () => {
    const [first, second] = record.acceptance;
    const reported = result([
      { id: first!.id, command: "npm test", status: "passed", outputTail: "42 passed" },
      { id: second!.id, command: "npm test", status: "failed", outputTail: "1 failed" },
    ]);
    expect(pendingAcceptance(record, reported)).toEqual([second!.id]);
    const wrapped = withCurrentAcceptance(record, reported);
    expect(wrapped.outcome).toBe("partial");
    expect(wrapped.unpassedChecks).toEqual([second!.id]);
  });

  it("treats the list as guidance, not a gate: an unreported item does not downgrade", () => {
    const [first] = record.acceptance;
    const reported = result([{ id: first!.id, command: "npm test", status: "passed", outputTail: "42 passed" }]);
    expect(pendingAcceptance(record, reported)).toEqual([]);
    expect(withCurrentAcceptance(record, reported).outcome).toBe("done");
  });

  it("keeps a waived item out of the pending set", () => {
    const [first, second] = record.acceptance;
    const waived = { acceptance: [first!, { ...second!, waivedByMessageId: "m_1" }] };
    const reported = result([{ id: second!.id, command: "npm test", status: "failed", outputTail: "1 failed" }]);
    expect(pendingAcceptance(waived, reported)).toEqual([]);
    expect(withCurrentAcceptance(waived, reported).outcome).toBe("done");
  });

  it("wants evidence for a plain pass, and accepts one that carries the command and its output", () => {
    const [first, second] = record.acceptance;
    const reported = result([
      { id: first!.id, command: "npm test", status: "passed" },
      { id: second!.id, command: "npm test", status: "passed", outputTail: "42 passed" },
    ]);
    expect(pendingAcceptance(record, reported)).toEqual([first!.id]);
    expect(withCurrentAcceptance(record, reported)).toMatchObject({ outcome: "partial", unpassedChecks: [first!.id] });
  });
});
