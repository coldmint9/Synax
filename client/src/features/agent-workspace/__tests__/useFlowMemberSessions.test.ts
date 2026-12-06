import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { selectFlowMemberSessions } from "../useFlowMemberSessions";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "a",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: null,
    prompt: "阿澈 · 主线",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: { flow: { role: "member", channelId: "c1" } },
    ...overrides,
  };
}

const projects = new Set(["a", "b"]);

describe("selectFlowMemberSessions", () => {
  it("keeps member conversations of workspaces the rail shows, newest activity first", () => {
    const rows = selectFlowMemberSessions(
      [
        makeSession({ id: "old", lastUserMessageAt: "2026-01-01T00:00:00Z" }),
        makeSession({ id: "new", projectId: "b", lastUserMessageAt: "2026-03-01T00:00:00Z" }),
        makeSession({ id: "elsewhere", projectId: "z" }),
        makeSession({ id: "child", parentSessionId: "old" }),
        makeSession({
          id: "task",
          sessionMetadata: { flow: { role: "executor", channelId: "c1", threadId: "t1" } },
        }),
      ],
      projects,
    );

    expect(rows.map((session) => session.id)).toEqual(["new", "old"]);
  });

  it("leaves a pinned member conversation to the pinned seat", () => {
    const rows = selectFlowMemberSessions(
      [
        makeSession({ id: "kept", sessionMetadata: { pinned: true, flow: { role: "member", channelId: "c1" } } }),
        makeSession({ id: "live" }),
      ],
      projects,
    );

    expect(rows.map((session) => session.id)).toEqual(["live"]);
  });
});
