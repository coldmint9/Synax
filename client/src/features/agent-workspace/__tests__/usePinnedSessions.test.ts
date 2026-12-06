import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { selectPinnedSessions } from "../usePinnedSessions";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "a",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "completed",
    title: null,
    prompt: "test",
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
    sessionMetadata: { pinned: true },
    ...overrides,
  };
}

const projects = new Set(["a", "b"]);

describe("selectPinnedSessions", () => {
  it("keeps only pinned root sessions of workspaces the rail shows, newest activity first", () => {
    const rows = selectPinnedSessions(
      [
        makeSession({ id: "old", lastUserMessageAt: "2026-01-01T00:00:00Z" }),
        makeSession({ id: "new", lastUserMessageAt: "2026-03-01T00:00:00Z" }),
        makeSession({ id: "unpinned", sessionMetadata: { pinned: false } }),
        makeSession({ id: "child", parentSessionId: "old" }),
        makeSession({ id: "elsewhere", projectId: "z" }),
      ],
      projects,
      "sessions",
    );

    expect(rows.map((session) => session.id)).toEqual(["new", "old"]);
  });

  it("follows the open list view, so the seat never mixes workflows into sessions", () => {
    const sessions = [
      makeSession({ id: "chat" }),
      makeSession({ id: "workflow", profileId: "plan-planner" }),
    ];

    expect(
      selectPinnedSessions(sessions, projects, "sessions").map((s) => s.id),
    ).toEqual(["chat"]);
    expect(
      selectPinnedSessions(sessions, projects, "workflow").map((s) => s.id),
    ).toEqual(["workflow"]);
  });

  it("omits a pinned flow member session from the seat", () => {
    const rows = selectPinnedSessions(
      [
        makeSession({
          id: "member",
          title: "前端 · 前端",
          sessionMetadata: {
            pinned: true,
            flow: { role: "member", channelId: "d1", agentId: "a1" },
          },
        }),
        makeSession({
          id: "task",
          title: "修登录",
          lastUserMessageAt: "2026-02-01T00:00:00Z",
          sessionMetadata: {
            pinned: true,
            flow: { role: "executor", channelId: "d1", threadId: "t1" },
          },
        }),
      ],
      projects,
      "sessions",
    );

    expect(rows.map((session) => session.id)).toEqual(["task"]);
  });
});
