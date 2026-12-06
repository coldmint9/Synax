import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import {
  classifySession,
  isAgentWorkspaceSession,
  isFlowMemberSession,
  isWorkbenchRailSession,
  isWorkflowSession,
  listRootSessions,
  sessionRowTitle,
} from "../sessionBuckets";

function makeSession(overrides: Partial<AgentSession>): AgentSession {
  return {
    id: "s1",
    projectId: "p1",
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
    sessionMetadata: null,
    ...overrides,
  };
}

describe("sessionBuckets", () => {
  it.each(["agent-dock", "goal-dock"])(
    "restores the %s session source",
    (source) => {
      expect(
        isAgentWorkspaceSession(
          makeSession({ profileId: "synax", sessionMetadata: { source } }),
        ),
      ).toBe(true);
    },
  );

  it("detects managed workspace sessions and legacy goal profiles", () => {
    expect(isAgentWorkspaceSession(makeSession({ profileId: "goal" }))).toBe(
      true,
    );
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "synax",
          sessionMetadata: { mode: "goal", source: "goal-dock" },
        }),
      ),
    ).toBe(true);
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "synax",
          sessionMetadata: { mode: "plan_node", source: "plan-execution" },
        }),
      ),
    ).toBe(true);
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "synax",
          sessionMetadata: { mode: "goal", source: "session-page" },
        }),
      ),
    ).toBe(true);
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "goal",
          sessionMetadata: { source: "goal-dock" },
        }),
      ),
    ).toBe(true);
  });

  it("does not classify unbound chat sessions as managed workspace sessions", () => {
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "synax",
          sessionMetadata: { mode: "chat" },
        }),
      ),
    ).toBe(false);
  });

  it("lists flow-spawned conversations in the work session list", () => {
    const flowSession = makeSession({
      profileId: "synax",
      sessionMetadata: {
        flow: { channelId: "c1", threadId: "t1", agentId: "a1" },
      },
    });
    expect(isAgentWorkspaceSession(flowSession)).toBe(true);
    expect(classifySession(flowSession)).toBe("sessions");
  });

  it("lists flow-spawned conversations of a member profile too", () => {
    expect(
      isAgentWorkspaceSession(
        makeSession({
          profileId: "reviewer-agent",
          sessionMetadata: { flow: { channelId: "c1", threadId: "t1" } },
        }),
      ),
    ).toBe(true);
  });

  it("tells a flow member's channel conversation from the tasks the flow runs", () => {
    const flow = (marker: Record<string, unknown>) =>
      makeSession({ profileId: "synax", sessionMetadata: { flow: marker } });

    expect(isFlowMemberSession(flow({ role: "member", channelId: "c1" }))).toBe(true);
    expect(isFlowMemberSession(flow({ role: "executor", channelId: "c1", threadId: "t1" }))).toBe(false);
    
    expect(isFlowMemberSession(flow({ channelId: "c1", threadId: "t1" }))).toBe(false);
    expect(isFlowMemberSession(makeSession({ sessionMetadata: { role: "member" } }))).toBe(false);
  });

  it("keeps flow member conversations out of the workbench rail, leaving executor tasks", () => {
    const member = makeSession({
      profileId: "synax",
      sessionMetadata: { flow: { role: "member", channelId: "c1", agentId: "a1" } },
    });
    const executor = makeSession({
      profileId: "synax",
      sessionMetadata: { flow: { role: "executor", channelId: "c1", threadId: "t1" } },
    });

    expect(isFlowMemberSession(member)).toBe(true);
    expect(isAgentWorkspaceSession(member)).toBe(true);
    expect(isWorkbenchRailSession(member)).toBe(false);
    expect(isWorkbenchRailSession(executor)).toBe(true);
  });

  it("classifies interactive sessions as sessions view bucket but not managed workspace sessions", () => {
    expect(
      isAgentWorkspaceSession(makeSession({ profileId: "explorer" })),
    ).toBe(false);
    expect(classifySession(makeSession({ profileId: "explorer" }))).toBe(
      "sessions",
    );
    expect(isAgentWorkspaceSession(makeSession({ profileId: "goal" }))).toBe(
      true,
    );
  });

  it("classifies automation sessions as workflow view", () => {
    expect(classifySession(makeSession({ profileId: "plan-planner" }))).toBe(
      "workflow",
    );
  });

  it("drops subagent child sessions and preserves root sessions in order", () => {
    const parent = makeSession({ id: "parent", profileId: "goal" });
    const child = makeSession({
      id: "child",
      parentSessionId: "parent",
      profileId: "explorer",
      sessionMetadata: { mode: "plan" },
    });
    const other = makeSession({ id: "other", profileId: "goal" });

    expect(listRootSessions([parent, child, other]).map((s) => s.id)).toEqual([
      "parent",
      "other",
    ]);
  });

  it("hides a subagent child session even when it matches the sessions view", () => {
    const child = makeSession({
      id: "child",
      parentSessionId: "parent",
      profileId: "explorer",
      sessionMetadata: { mode: "plan" },
    });

    expect(isAgentWorkspaceSession(child)).toBe(true);
    expect(listRootSessions([child])).toEqual([]);
  });

  it("keeps list counts aligned with the root-only filter", () => {
    const rootGoal = makeSession({ id: "root-goal", profileId: "goal" });
    const rootChat = makeSession({
      id: "root-chat",
      profileId: "synax",
      sessionMetadata: { mode: "chat" },
    });
    const child = makeSession({
      id: "child",
      parentSessionId: "root-goal",
      profileId: "explorer",
      sessionMetadata: { mode: "plan" },
    });

    const roots = listRootSessions([rootGoal, rootChat, child]);

    expect(roots.map((s) => s.id)).toEqual(["root-goal", "root-chat"]);
    expect(roots.filter(isAgentWorkspaceSession).map((s) => s.id)).toEqual([
      "root-goal",
    ]);
    expect(roots.filter(isWorkflowSession)).toEqual([]);
  });
});

describe("sessionRowTitle", () => {
  it("prefers the title, then the first prompt line, then the id", () => {
    expect(sessionRowTitle(makeSession({ title: "  性能瓶颈  " }))).toBe("性能瓶颈");
    expect(
      sessionRowTitle(makeSession({ title: "  ", prompt: "第一行\n第二行" })),
    ).toBe("第一行");
    expect(sessionRowTitle(makeSession({ id: "s9", title: "", prompt: "" }))).toBe(
      "s9",
    );
  });

  it("cuts a long prompt so one row stays one line", () => {
    const title = sessionRowTitle(
      makeSession({ title: null, prompt: "字".repeat(100) }),
    );
    expect(title).toHaveLength(80);
    expect(title.endsWith("…")).toBe(true);
  });
});
