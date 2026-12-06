





import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState, reduceEvent } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowMemberWork, FlowRowEvent } from "../../data/flow-types";
import { buildStreamItems, ChatStream } from "../ChatStream";
import { FlowActionsContext, type FlowActions } from "../flow-actions";
import { isFlowNarration, pendingThinkers } from "../flow-thinking";

vi.mock("virtua", () => ({
  Virtualizer: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));

const SINCE = "2026-11-16T11:30:00.000Z";
const USER_AT = "2026-11-16T11:29:00.000Z";
const NARRATED = "我先把登录页的组件读一遍";

const member: FlowMember = { agentId: "a1", name: "阿澄", role: "前端", hue: 262, joinedSeq: 0 };
const other: FlowMember = { agentId: "a2", name: "老砚", role: "后端", hue: 20, joinedSeq: 0 };

const working = (over: Partial<FlowMemberWork> = {}): FlowMemberWork => ({
  agentId: "a1",
  sessionId: "ars_flow_member_hash_1",
  status: "working",
  since: SINCE,
  ...over,
});

function userMessage(seq = 1): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at: USER_AT,
    actor: { kind: "user" },
    payload: { messageId: `m${seq}`, text: "看一下登录页" },
  } as FlowRowEvent;
}


function narration(seq: number, text: string, agentId = "a1", at = SINCE): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at,
    actor: { kind: "agent", agentId },
    payload: {
      messageId: `m_narr_${seq}`,
      text,
      narration: { runId: "run1", paragraphId: `p${seq}` },
      authoredBy: { memberSessionId: "s1", runId: "run1" },
    },
  } as FlowRowEvent;
}


function reply(seq: number, at: string, agentId = "a1"): Extract<FlowRowEvent, { type: "message.posted" }> {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at,
    actor: { kind: "agent", agentId },
    payload: { messageId: `m${seq}`, text: "改好了" },
  };
}

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

function seed(options: { window: FlowRowEvent[]; work?: Record<string, FlowMemberWork> }) {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq: 9, createdAt: "" },
    members: [member, other],
    people: { [member.agentId]: member, [other.agentId]: other },
    window: options.window,
    lastSeq: options.window.length ? options.window[options.window.length - 1].seq : 0,
    memberWork: options.work ?? {},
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

it("keeps routing and delivery receipts out of both live and reopened message bubbles", () => {
  seed({ window: [userMessage()] });
  const stream = renderStream();
  const base = { channelId: "c1", at: SINCE, actor: { kind: "system" as const } };
  const events: Parameters<typeof reduceEvent>[1][] = [
    { ...base, seq: 2, type: "route.decided", payload: { messageIds: ["m1"], action: "answer", deliveryTarget: "member", agentId: "a1", threadId: "t1", label: "Bot 跟进" } },
    { ...base, seq: 3, type: "delivery.accepted", payload: { messageIds: ["m1"], agentId: "a1", forThreadId: "t1", runId: "memberRun", batchId: "memberBatch" } },
    { ...base, seq: 4, type: "delivery.accepted", payload: { messageIds: ["m1"], threadId: "t1", runId: "run", batchId: "batch" } },
    { ...base, seq: 5, type: "route.decided", payload: { messageIds: ["m1"], action: "continue", agentId: "a2", threadId: "t2", label: "旧版事项回执" } },
  ];
  const expectOnlyMessage = () => {
    const row = screen.getByText("看一下登录页").closest(".flow-msg");
    expect(row?.textContent).toBe("看一下登录页");
    expect(row?.querySelector("button")).toBeNull();
  };
  for (const event of events) {
    act(() => useFlowStore.getState().updateChannel("c1", state => reduceEvent(state, event)));
    expectOnlyMessage();
  }
  stream.unmount();
  renderStream();
  expectOnlyMessage();
});

describe("isFlowNarration", () => {
  it("只有带旁白标记的成员消息才是旁白，真回复不是", () => {
    expect(isFlowNarration(narration(2, "先把登录页读一遍"))).toBe(true);
    expect(isFlowNarration(reply(3, SINCE))).toBe(false);
    expect(isFlowNarration(userMessage())).toBe(false);
  });
});

describe("buildStreamItems: 历史旁白不进流", () => {
  it("旁白行被丢掉，流里只剩真实的行", () => {
    const items = buildStreamItems([userMessage(), narration(2, NARRATED), reply(3, SINCE)], [], []);
    expect(items.map((item) => item.key)).toEqual(["e1", "e3"]);
    const leftover = items.filter(
      (item) => item.kind === "event" && item.event.type === "message.posted" && item.event.payload.narration,
    );
    expect(leftover).toEqual([]);
  });

  it("旁白落在两条回复之间，不打断成员车道的续行", () => {
    const items = buildStreamItems(
      [reply(1, "2026-11-16T11:20:00.000Z"), narration(2, NARRATED), reply(3, "2026-11-16T11:40:00.000Z")],
      [],
      [],
    );
    
    expect(items.map((item) => (item.kind === "event" ? `${item.key}:${item.cont}` : item.key))).toEqual(["e1:false", "e3:true"]);
  });
});

describe("pendingThinkers: 旁白不算答案", () => {
  it("历史旁白落地后成员仍在琢磨，占位不动", () => {
    expect(
      pendingThinkers({
        window: [userMessage(), narration(2, NARRATED)],
        work: { a1: working() },
      }),
    ).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("历史旁白不替接手回执消掉占位", () => {
    expect(
      pendingThinkers({
        window: [userMessage(), narration(2, NARRATED)],
        work: {},
        receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
      }),
    ).toEqual([{ agentId: "a1", since: USER_AT }]);
  });

  it("真正的回复落地后占位才让位", () => {
    expect(
      pendingThinkers({
        window: [userMessage(), narration(2, NARRATED), reply(3, "2026-11-16T11:40:00.000Z")],
        work: { a1: working() },
      }),
    ).toEqual([]);
  });
});

describe("reducers: 旁白不写回执、不改去重表", () => {
  it("历史旁白只是落进窗口，回执、送达、用户消息去重与收尾水位都原样保留", () => {
    const base = reduceEvent(emptyChannelState("c1"), userMessage());
    const state = reduceEvent(base, narration(2, NARRATED));
    expect(state.window.map((row) => row.seq)).toEqual([1, 2]);
    expect(state.receipts).toBe(base.receipts);
    expect(state.delivered).toBe(base.delivered);
    expect(state.clientIds).toBe(base.clientIds);
    expect(state.settled).toBe(base.settled);
    expect(state.typing).toBe(base.typing);
  });
});

describe("ChatStream: 历史旁白不出现任何气泡", () => {
  it("带 narration 标记的历史事件被整行丢掉，成员仍在琢磨的提示照常显示", () => {
    seed({ window: [userMessage(), narration(2, NARRATED)], work: { a1: working() } });
    const { container } = renderStream();
    expect(container.querySelector("[data-narration]")).toBeNull();
    expect(container.querySelector(".flow-narration")).toBeNull();
    
    expect(container.querySelectorAll(".flow-bubble-reply")).toHaveLength(0);
    expect(container.querySelectorAll(".flow-msg.ag:not(.flow-think)")).toHaveLength(0);
    expect(screen.queryByText(NARRATED)).toBeNull();
    expect(screen.getByText("正在琢磨")).toBeInTheDocument();
  });

  it("同一条流里的真实回复照常渲染，旁白不占位置", () => {
    seed({ window: [userMessage(), narration(2, NARRATED), reply(3, "2026-11-16T11:40:00.000Z")] });
    const { container } = renderStream();
    const lanes = container.querySelectorAll(".flow-msg.ag:not(.flow-think)");
    expect(lanes).toHaveLength(1);
    expect(lanes[0].textContent).toContain("改好了");
    expect(screen.queryByText(NARRATED)).toBeNull();
  });
});

it("shows newly posted member previews inline and restores them from collapsed history", async () => {
  const first = userMessage();
  const answer = reply(2, SINCE);
  const visualization = {
    title: "交互统计表",
    html: "<table><tr><td>16</td></tr></table><script>document.body.dataset.loaded = 'yes'</script>",
  };
  answer.payload.visualization = visualization;
  seed({ window: [first] });
  const live = renderStream();
  await act(async () => {
    seed({ window: [first, answer] });
    await import("../../../visualizations/InlineVisualization");
  });

  const frame = await screen.findByTitle(visualization.title) as HTMLIFrameElement;
  expect(frame).toHaveAttribute("sandbox", "allow-scripts");
  expect(frame.srcdoc).toContain(visualization.html);
  expect(frame.closest(".flow-msg.ag")).toHaveTextContent("改好了");
  live.unmount();

  renderStream();
  const expand = await screen.findByRole("button", { name: `展开预览：${visualization.title}` });
  expect(screen.queryByTitle(visualization.title)).toBeNull();
  fireEvent.click(expand);
  expect(screen.getByTitle(visualization.title)).toHaveAttribute("sandbox", "allow-scripts");
});
