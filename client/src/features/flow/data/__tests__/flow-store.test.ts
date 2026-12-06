import { beforeEach, describe, expect, it } from "vitest";
import { emptyChannelState } from "../flow-reducers";
import { flowWorkspaceScopeKey, rehangGroupWorkspaceMemory, unmigratableWorkspaceScopes, useFlowStore } from "../flow-store";
import { isUserVisibleFlowEvent } from "../../../../../../packages/contracts/flow";
import type { FlowChannelSummary } from "../flow-types";

function summary(channelId: string, kind: FlowChannelSummary["kind"] = "direct"): FlowChannelSummary {
  return {
    channelId,
    projectId: "p1",
    name: kind === "group" ? `容器 ${channelId}` : `成员 ${channelId}`,
    kind,
    headSeq: 3,
    lastPreview: "",
    unread: 2,
    activeThreads: 0,
  };
}

function outbox(channelId: string, clientMessageId: string) {
  return { clientMessageId, channelId, text: "还没发出去", createdAt: 1, attempts: 0, status: "sending" as const };
}

beforeEach(() => {
  useFlowStore.getState().reset();
});

describe("removeChannel", () => {
  it("drops a dissolved channel with its pending sends and closes it", () => {
    const store = useFlowStore.getState();
    store.setSummaries([summary("c1"), summary("c2")]);
    store.setActiveChannel("c1");
    store.putOutbox(outbox("c1", "m1"));
    store.putOutbox(outbox("c2", "m2"));
    store.setDrawer({ open: true, tab: "settings" });

    useFlowStore.getState().removeChannel("c1");

    const next = useFlowStore.getState();
    expect(Object.keys(next.summaries)).toEqual(["c2"]);
    expect(next.activeChannelId).toBeNull();
    
    expect(next.drawer.open).toBe(false);
    expect(Object.keys(next.outbox)).toEqual(["m2"]);
  });

  it("keeps another open channel and its sends", () => {
    const store = useFlowStore.getState();
    store.setSummaries([summary("c1"), summary("c2")]);
    store.setActiveChannel("c2");
    store.putOutbox(outbox("c2", "m2"));

    useFlowStore.getState().removeChannel("c1");

    const next = useFlowStore.getState();
    expect(next.activeChannelId).toBe("c2");
    expect(Object.keys(next.outbox)).toEqual(["m2"]);
  });
});

describe("user-visible rooms and workspace memory", () => {
  it("drops group summaries from the user-facing list", () => {
    const store = useFlowStore.getState();
    store.setSummaries([summary("g1", "group"), { ...summary("d1"), name: "阿澈" }]);
    expect(Object.keys(useFlowStore.getState().summaries)).toEqual(["d1"]);
  });

  it("hangs workspace memory on a direct chat or a thread, not a hidden container", () => {
    expect(flowWorkspaceScopeKey({ channelId: "g1", channelKind: "group" })).toBeNull();
    
    expect(flowWorkspaceScopeKey({ channelId: "c2", channelKind: "container" })).toBeNull();
    expect(flowWorkspaceScopeKey({ channelId: "d1", channelKind: "direct" })).toBe("direct:d1");
    expect(flowWorkspaceScopeKey({ threadId: "th1" })).toBe("thread:th1");
    
    expect(flowWorkspaceScopeKey({ threadId: "" })).toBeNull();
    const store = useFlowStore.getState();
    store.setSummaries([{ ...summary("d1"), kind: "direct", name: "阿澈" }]);
    store.setWorkspaceScope("direct:d1", "p-work");
    expect(useFlowStore.getState().scopeProjectByTarget["direct:d1"]).toBe("p-work");
    expect(isUserVisibleFlowEvent({ type: "message.posted", payload: { peer: { kind: "request" } } })).toBe(false);
    expect(isUserVisibleFlowEvent({ type: "message.posted", payload: {} })).toBe(true);
  });
});

describe("rehang of old group workspace keys", () => {
  it("copies a stock group key onto the matching direct and thread, and keeps the old key", () => {
    const store = useFlowStore.getState();
    useFlowStore.setState({
      scopeProjectByChannel: { g1: "p-old" },
      scopeProjectByTarget: {},
      hiddenChannelIds: { g1: true },
    });
    store.setDirectory([
      {
        member: { agentId: "a1", name: "阿澈", role: "前端", hue: 10 },
        channels: [
          { channelId: "g1", name: "原群", kind: "group" },
          { channelId: "d1", name: "阿澈", kind: "direct" },
        ],
        directChannelId: "d1",
      },
    ]);
    const hung = rehangGroupWorkspaceMemory(
      { scopeProjectByChannel: { g1: "p-old" }, scopeProjectByTarget: {} },
      { groupId: "g1", directIds: ["d1"], threadIds: ["th1"] },
    );
    expect(hung?.scopeProjectByTarget).toEqual({ "direct:d1": "p-old", "thread:th1": "p-old" });
    expect(hung?.scopeProjectByChannel).toEqual({ g1: "p-old" });
    const next = useFlowStore.getState();
    expect(next.scopeProjectByTarget["direct:d1"]).toBe("p-old");
    expect(next.scopeProjectByChannel.g1).toBe("p-old");
  });

  it("does not overwrite a newer direct or thread key, and lists un-migratable old keys", () => {
    const hung = rehangGroupWorkspaceMemory(
      { scopeProjectByChannel: { g1: "p-old" }, scopeProjectByTarget: { "direct:d1": "p-new" } },
      { groupId: "g1", directIds: ["d1"] },
    );
    expect(hung).toBeNull();
    expect(
      unmigratableWorkspaceScopes({
        scopeProjectByChannel: { g1: "p-orphan", g2: "p-copied" },
        scopeProjectByTarget: { "direct:d2": "p-copied" },
        hiddenChannelIds: { g1: true, g2: true },
      }),
    ).toEqual(["g1"]);
  });

  it("does not write a hidden group id as a direct workspace key", () => {
    const store = useFlowStore.getState();
    store.setSummaries([summary("g1", "group"), summary("d1")]);
    store.setScopeProject("g1", "p-hidden");
    expect(useFlowStore.getState().scopeProjectByTarget["direct:g1"]).toBeUndefined();
    expect(useFlowStore.getState().scopeProjectByChannel.g1).toBeUndefined();
  });

  const directory = [
    {
      member: { agentId: "a1", name: "阿澈", role: "前端", hue: 10 },
      channels: [
        { channelId: "g1", name: "原群", kind: "group" as const },
        { channelId: "d1", name: "阿澈", kind: "direct" as const },
      ],
      directChannelId: "d1",
    },
  ];

  it("rehangs a persisted group key after a directs-only list then directory", () => {
    useFlowStore.setState({
      scopeProjectByChannel: { g1: "p-old" },
      scopeProjectByTarget: {},
      hiddenChannelIds: {},
    });
    const store = useFlowStore.getState();
    store.setSummaries([summary("d1")]);
    expect(useFlowStore.getState().scopeProjectByChannel.g1).toBe("p-old");
    expect(useFlowStore.getState().hiddenChannelIds.g1).toBeUndefined();
    expect(useFlowStore.getState().scopeProjectByTarget["direct:d1"]).toBeUndefined();
    store.setDirectory(directory);
    const next = useFlowStore.getState();
    expect(next.scopeProjectByTarget["direct:d1"]).toBe("p-old");
    expect(next.scopeProjectByChannel.g1).toBe("p-old");
    expect(next.hiddenChannelIds.g1).toBe(true);
  });

  it("keeps a hung group key when a later directs-only list arrives", () => {
    useFlowStore.setState({
      scopeProjectByChannel: { g1: "p-old" },
      scopeProjectByTarget: {},
      hiddenChannelIds: {},
    });
    const store = useFlowStore.getState();
    store.setDirectory(directory);
    expect(useFlowStore.getState().scopeProjectByTarget["direct:d1"]).toBe("p-old");
    store.setSummaries([summary("d1")]);
    const next = useFlowStore.getState();
    expect(next.scopeProjectByTarget["direct:d1"]).toBe("p-old");
    expect(next.scopeProjectByChannel.g1).toBe("p-old");
    expect(next.hiddenChannelIds.g1).toBe(true);
  });

  it("also copies a persisted group key onto a known item thread", () => {
    useFlowStore.setState({
      scopeProjectByChannel: { g1: "p-old" },
      scopeProjectByTarget: {},
      hiddenChannelIds: {},
      channels: {
        d1: {
          ...emptyChannelState("d1"),
          threads: {
            th1: {
              id: "th1",
              channelId: "g1",
              projectId: "p1",
              title: "登录白屏",
              brief: "",
              ownerAgentId: "a1",
              status: "waiting",
              rootSessionId: "s_th1",
              revision: 1,
              createdAt: "2026-12-01T00:00:00.000Z",
              updatedAt: "2026-12-01T00:00:00.000Z",
            },
          },
        },
      },
    });
    const store = useFlowStore.getState();
    store.setSummaries([summary("d1")]);
    store.setDirectory(directory);
    const next = useFlowStore.getState();
    expect(next.scopeProjectByTarget["direct:d1"]).toBe("p-old");
    expect(next.scopeProjectByTarget["thread:th1"]).toBe("p-old");
    expect(next.scopeProjectByChannel.g1).toBe("p-old");
  });
});
