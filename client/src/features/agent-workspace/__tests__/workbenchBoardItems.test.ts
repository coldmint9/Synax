import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import { emptyChannelState } from "../../flow/data/flow-reducers";
import type { FlowChannelSummary, FlowThread } from "../../flow/data/flow-types";
import { selectWorkbenchBoardItems } from "../workbenchBoardItems";

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "s1",
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "running",
    title: "性能瓶颈定位分析",
    prompt: "hello",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-03-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    sessionMetadata: {},
    ...overrides,
  };
}

function makeSummary(
  overrides: Partial<FlowChannelSummary> & Pick<FlowChannelSummary, "channelId" | "kind" | "name">,
): FlowChannelSummary {
  return {
    projectId: "p1",
    headSeq: 1,
    lastPreview: "",
    unread: 0,
    activeThreads: 0,
    ...overrides,
  };
}

function makeThread(overrides: Partial<FlowThread> = {}): FlowThread {
  return {
    id: "t1",
    channelId: "g1",
    projectId: "p1",
    ownerAgentId: "bot-test",
    rootSessionId: "flow-session",
    title: "看处理结果",
    brief: "",
    status: "waiting",
    revision: 1,
    createdAt: "2026-02-01T00:00:00Z",
    updatedAt: "2026-03-02T00:00:00Z",
    ...overrides,
  };
}

describe("selectWorkbenchBoardItems", () => {
  it("sorts sessions and flow items into working, waiting and done, with chat hrefs", () => {
    const channel = emptyChannelState("g1");
    channel.channel = {
      id: "g1",
      projectId: "p1",
      kind: "group",
      name: "synax迭代",
      memberCap: 5,
      headSeq: 1,
      createdAt: "",
    };
    channel.threads = {
      t1: makeThread(),
      t2: makeThread({
        id: "t2",
        title: "已完成事项",
        status: "completed",
        rootSessionId: "flow-done",
        updatedAt: "2026-03-03T00:00:00Z",
      }),
    };

    const cards = selectWorkbenchBoardItems({
      sessions: [
        makeSession({ id: "run", status: "running", title: "性能瓶颈定位分析" }),
        makeSession({
          id: "wait",
          status: "waiting_input",
          title: "等你确认的会话",
          updatedAt: "2026-03-04T00:00:00Z",
        }),
        makeSession({
          id: "child",
          parentSessionId: "run",
          status: "running",
          title: "子会话",
        }),
        makeSession({
          id: "flow-session",
          status: "running",
          title: "线程背后的会话",
        }),
      ],
      projectIds: new Set(["p1"]),
      summaries: [
        makeSummary({
          channelId: "g1",
          kind: "group",
          name: "synax迭代",
          waitingThreads: 1,
          activeThreads: 1,
        }),
        makeSummary({
          channelId: "d1",
          kind: "direct",
          name: "调研",
          activeThreads: 2,
          lastAt: "2026-03-05T00:00:00Z",
        }),
      ],
      channels: { g1: channel },
      membersById: new Map([
        ["bot-test", { agentId: "bot-test", name: "测试", hue: 42 }],
      ]),
      membersByChannel: new Map([
        ["d1", [{ agentId: "bot-research", name: "调研", hue: 200 }]],
      ]),
    });

    const byId = Object.fromEntries(cards.map((card) => [card.id, card]));
    expect(byId["session:run"]).toMatchObject({
      column: "working",
      title: "性能瓶颈定位分析",
      href: "/projects/p1/sessions?session=run",
    });
    expect(byId["session:wait"]).toMatchObject({
      column: "waiting",
      href: "/projects/p1/sessions?session=wait",
    });
    expect(byId["thread:t1"]).toMatchObject({
      column: "waiting",
      title: "看处理结果",
      note: "测试 · #synax迭代",
      href: "/flow?channel=g1",
      threadId: "t1",
      ownerAgentId: "bot-test",
      ownerHue: 42,
    });
    expect(byId["thread:t2"]).toMatchObject({
      column: "done",
      href: "/flow?channel=g1",
    });
    expect(byId["channel:d1"]).toMatchObject({
      column: "working",
      kind: "bot",
      href: "/flow?channel=d1",
      ownerAgentId: "bot-research",
      ownerHue: 200,
    });
    expect(byId["session:child"]).toBeUndefined();
    expect(byId["session:flow-session"]).toBeUndefined();
    expect(byId["channel:g1"]).toBeUndefined();
    expect(cards.every((card) => !card.href.includes("/kanban"))).toBe(true);
  });
});
