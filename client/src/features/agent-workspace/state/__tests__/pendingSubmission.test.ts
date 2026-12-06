import { describe, expect, it } from "vitest";
import type { AgentRun, AgentRuntimeMessage } from "../../../../adapters/transport/agentRuntime";
import { projectPendingSubmission, type PendingSubmission } from "../pendingSubmissionStore";

const message = (id: string, requestId?: string): AgentRuntimeMessage => ({
  id, sessionId: "s1", runId: null, stepId: null, role: "user",
  content: "我上一轮说了啥", metadata: requestId ? { requestId } : {}, createdAt: "2026-09-23T08:00:00Z",
});
const pending: PendingSubmission = { requestId: "request-1", message: message("pending:request-1") };
const run = {
  id: "run-1", sessionId: "s1", triggerMessageId: null,
  metadata: { runtime: { requestId: pending.requestId } },
} as unknown as AgentRun;

describe("pending submission identity", () => {
  it.each([{ runs: [] }, { runs: [run] }])("reconciles the persisted message before its run linkage arrives (%j)", ({ runs }) => {
    const saved = message("server-1", pending.requestId);
    const projected = projectPendingSubmission(pending, runs, [saved]);
    expect(projected.confirmed).toBe(true);
    expect(projected.messages).toEqual([saved]);
  });
  it("keeps earlier identical text belonging to another request", () => {
    const older = message("older", "request-0");
    const saved = message("server-1", pending.requestId);
    expect(projectPendingSubmission(pending, [], [older, saved]).messages).toEqual([older, saved]);
    expect(projectPendingSubmission(pending, [], [older]).messages).toEqual([older, pending.message]);
  });
  it("does not match another session's request identity", () => {
    const other = { ...message("other", pending.requestId), sessionId: "s2" };
    expect(projectPendingSubmission(pending, [], [other]).confirmed).toBe(false);
  });
  it("keeps the temporary message when only a queued run has arrived", () => {
    expect(projectPendingSubmission(pending, [run], []).messages).toEqual([pending.message]);
  });
  describe("forced queue item", () => {
    const forced: PendingSubmission = {
      requestId: "input-queue:q1",
      message: { ...message("pending:input-queue:q1"), createdAt: "2026-09-23T08:00:05Z" },
    };
    const injected = (over: Partial<AgentRuntimeMessage> = {}): AgentRuntimeMessage => ({
      ...message("server-q1"),
      createdAt: "2026-09-23T08:00:06Z",
      metadata: { source: "input_queue" },
      ...over,
    });
    it("is confirmed by the host's injected message even without requestId or a bound run", () => {
      const saved = injected();
      const projected = projectPendingSubmission(forced, [], [saved]);
      expect(projected.confirmed).toBe(true);
      expect(projected.messages).toEqual([saved]);
    });
    it("keeps the bubble when the matching text predates it or comes from another source", () => {
      const earlier = injected({ createdAt: "2026-09-23T07:00:00Z" });
      const typed = injected({ metadata: {} });
      expect(projectPendingSubmission(forced, [], [earlier, typed]).confirmed).toBe(false);
    });
    it("does not loosen matching for ordinary submissions", () => {
      const saved = injected();
      expect(projectPendingSubmission(pending, [], [saved]).confirmed).toBe(false);
    });
  });
  it("retains compatibility with previously stored messages using triggerMessageId", () => {
    const saved = message("server-1");
    expect(projectPendingSubmission(pending, [{ ...run, triggerMessageId: saved.id }], [saved]).confirmed).toBe(true);
  });
});
