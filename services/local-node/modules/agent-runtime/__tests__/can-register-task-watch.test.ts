import { describe, expect, it } from "vitest";
import type { AgentRun, AgentSession } from "../contracts.js";
import { canRegisterTaskWatch, watchCanWake } from "../background-task-watch.js";

function session(over: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s1",
    projectId: "p1",
    profileId: "synax",
    status: "running",
    activeRunId: "r1",
    createdAt: "2026-11-26T00:00:00.000Z",
    updatedAt: "2026-11-26T00:00:00.000Z",
    sessionMetadata: {},
    ...over,
  } as AgentSession;
}

const watch = {
  sessionId: "s1",
  runId: "r1",
  processId: "proc-1",
  nextStep: "report the result",
  workId: null,
  planRevision: null,
  executionId: null,
};

function run(over: Partial<AgentRun> = {}): AgentRun {
  return { id: "r1", status: "completed", metadata: {} } as AgentRun;
}

describe("canRegisterTaskWatch", () => {
  it("allows a running primary session, including a Flow item session", () => {
    expect(canRegisterTaskWatch(session(), "r1")).toBe(true);
    expect(
      canRegisterTaskWatch(
        session({ sessionMetadata: { flow: { channelId: "c1", threadId: "t1" } } }),
        "r1",
      ),
    ).toBe(true);
  });

  it("rejects a child session, a control row, or a turn that is no longer running", () => {
    expect(canRegisterTaskWatch(session({ parentSessionId: "s-parent" }), "r1")).toBe(false);
    expect(
      canRegisterTaskWatch(
        session({ sessionMetadata: { runtimeControl: { kind: "repair" } } }),
        "r1",
      ),
    ).toBe(false);
    expect(canRegisterTaskWatch(session({ status: "completed", activeRunId: null }), "r1")).toBe(
      false,
    );
    expect(canRegisterTaskWatch(session({ activeRunId: "r-other" }), "r1")).toBe(false);
  });
});

describe("watchCanWake", () => {
  it("keeps a completed Flow item session auto-wakeable for a finishing task", () => {
    const item = session({
      status: "completed",
      activeRunId: null,
      sessionMetadata: { flow: { channelId: "c1", threadId: "t1" }, backgroundTaskWatch: watch },
    });
    expect(watchCanWake(item, run(), watch)).toBe(true);
  });

  it("does not wake while a new turn is already running", () => {
    const item = session({
      status: "running",
      activeRunId: "r2",
      sessionMetadata: { flow: { channelId: "c1", threadId: "t1" }, backgroundTaskWatch: watch },
    });
    expect(watchCanWake(item, run({ id: "r1" }), watch)).toBe(false);
  });
});
