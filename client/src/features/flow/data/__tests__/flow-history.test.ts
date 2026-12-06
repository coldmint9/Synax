import { beforeEach, describe, expect, it, vi } from "vitest";
import { emptyChannelState } from "../flow-reducers";
import { useFlowStore } from "../flow-store";
import type { FlowRowEvent } from "../flow-types";

const clearChannelHistory = vi.hoisted(() => vi.fn());

vi.mock("../../../../adapters/transport/flow", () => ({
  flowApi: {
    clearChannelHistory: (...args: unknown[]) => clearChannelHistory(...args),
  },
}));

import { applyClearedHistory, clearFlowHistory } from "../flow-history";

const message = (seq: number, text: string): FlowRowEvent => ({
  seq,
  channelId: "d1",
  type: "message.posted",
  at: `2026-03-0${seq}T00:00:00Z`,
  actor: { kind: "user" },
  payload: { messageId: `m${seq}`, clientMessageId: `c${seq}`, text },
});

function seed() {
  const store = useFlowStore.getState();
  store.setListState("ready");
  store.setSummaries([
    {
      channelId: "d1",
      projectId: "p1",
      name: "调研",
      kind: "direct",
      headSeq: 2,
      lastPreview: "第二句",
      lastAt: "2026-03-02T00:00:00Z",
      lastAuthor: "我",
      unread: 3,
      activeThreads: 0,
    },
  ]);
  store.setChannel("d1", {
    ...emptyChannelState("d1"),
    channel: {
      id: "d1",
      projectId: "p1",
      kind: "direct",
      name: "调研",
      memberCap: 2,
      charter: "",
      headSeq: 2,
      createdAt: "2026-03-01T00:00:00Z",
    },
    members: [{ agentId: "a1", name: "调研", role: "研究", hue: 10, joinedSeq: 0 }],
    people: { a1: { agentId: "a1", name: "调研", role: "研究", hue: 10, joinedSeq: 0 } },
    window: [message(1, "第一句"), message(2, "第二句")],
    lastSeq: 2,
    hasMore: true,
    historyCursor: 1,
    readSeq: 1,
  });
}

beforeEach(() => {
  clearChannelHistory.mockReset();
  useFlowStore.getState().reset();
});

describe("clearing a direct chat locally", () => {
  it("empties the messages, the unread badge and the last-message line", () => {
    seed();

    applyClearedHistory("d1", { headSeq: 3, floorSeq: 4 });

    const state = useFlowStore.getState();
    expect(state.channels.d1!.window).toEqual([]);
    expect(state.channels.d1!.lastSeq).toBe(3);
    expect(state.channels.d1!.hasMore).toBe(false);
    expect(state.summaries.d1).toMatchObject({
      lastPreview: "",
      unread: 0,
      headSeq: 3,
    });    expect(state.summaries.d1!.lastAt).toBeUndefined();
    expect(state.summaries.d1!.lastAuthor).toBeUndefined();
    
    expect(state.channels.d1!.channel?.name).toBe("调研");
    expect(state.channels.d1!.members.map((member) => member.agentId)).toEqual(["a1"]);
  });

  it("calls the server first and applies what it answered", async () => {
    seed();
    clearChannelHistory.mockResolvedValue({ headSeq: 3, floorSeq: 4 });

    await clearFlowHistory("d1");

    expect(clearChannelHistory).toHaveBeenCalledWith("d1");
    expect(useFlowStore.getState().channels.d1!.window).toEqual([]);
  });

  it("keeps the conversation as it was when the server refuses", async () => {
    seed();
    clearChannelHistory.mockRejectedValue(new Error("还有 1 件事项在办，结束后才能清空聊天记录。"));

    await expect(clearFlowHistory("d1")).rejects.toThrow(/事项在办/);

    const state = useFlowStore.getState();
    expect(state.channels.d1!.window).toHaveLength(2);
    expect(state.summaries.d1!.unread).toBe(3);
  });
});
