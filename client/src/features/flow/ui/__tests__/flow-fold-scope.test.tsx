



import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState, reduceEvent } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowRowEvent } from "../../data/flow-types";
import { ChatStream } from "../ChatStream";
import { FLOW_FOLD_LIMIT } from "../flow-fold";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

vi.mock("virtua", () => ({
  Virtualizer: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));

const member: FlowMember = { agentId: "a1", name: "阿澄", role: "前端", hue: 262, joinedSeq: 0 };
const USER_AT = "2026-11-16T11:29:00.000Z";
const REPLY_AT = "2026-11-16T11:30:00.000Z";

const LONG_INPUT = `${"字".repeat(FLOW_FOLD_LIMIT)}尾`;
const LONG_REPLY = `${"回".repeat(FLOW_FOLD_LIMIT)}复`;
const USER_HEAD = `${"字".repeat(FLOW_FOLD_LIMIT)}…`;

function userMessage(seq = 1, text = LONG_INPUT): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at: USER_AT,
    actor: { kind: "user" },
    payload: { messageId: `m${seq}`, text },
  } as FlowRowEvent;
}

function agentReply(seq: number, text = LONG_REPLY, at = REPLY_AT): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at,
    actor: { kind: "agent", agentId: "a1" },
    payload: { messageId: `m${seq}`, text },
  } as FlowRowEvent;
}

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

function seed(window: FlowRowEvent[]) {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq: 9, createdAt: "" },
    members: [member],
    people: { [member.agentId]: member },
    window,
    lastSeq: window.length ? window[window.length - 1].seq : 0,
    memberWork: {},
    receipts: {},
  });
}

function renderStream() {
  return render(
    <FlowActionsContext.Provider value={actions}>
      <ChatStream channelId="c1" loadOlder={vi.fn(async () => false)} onRetry={vi.fn()} onDiscard={vi.fn()} />
    </FlowActionsContext.Provider>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("折叠只作用于用户气泡", () => {
  it("成员回复在流里整段可见，没有展开入口", () => {
    seed([userMessage(), agentReply(2)]);
    const { container } = renderStream();
    const reply = container.querySelector(".flow-bubble-reply") as HTMLElement;
    expect(reply.textContent).toContain(LONG_REPLY);
    expect(reply.querySelector(".flow-fold-toggle")).toBeNull();
    expect(reply.querySelector(".flow-fold-text")).toBeNull();
  });

  it("用户长输入仍按 200 字折叠，可展开可收起", () => {
    seed([userMessage()]);
    const { container } = renderStream();
    const shown = () => container.querySelector(".flow-fold-text")?.textContent;
    expect(shown()).toBe(USER_HEAD);

    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(shown()).toBe(LONG_INPUT);

    fireEvent.click(screen.getByRole("button", { name: "收起" }));
    expect(shown()).toBe(USER_HEAD);
  });

  it("成员回复落地（store 追加）后，已经展开的用户气泡不回折", () => {
    seed([userMessage()]);
    const { container } = renderStream();
    const shown = () => container.querySelector(".flow-fold-text")?.textContent;
    fireEvent.click(screen.getByRole("button", { name: "展开" }));
    expect(shown()).toBe(LONG_INPUT);

    act(() => useFlowStore.getState().updateChannel("c1", (state) => reduceEvent(state, agentReply(2))));

    expect(container.querySelector(".flow-bubble-reply")?.textContent).toContain(LONG_REPLY);
    expect(shown()).toBe(LONG_INPUT);
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();
  });
});
