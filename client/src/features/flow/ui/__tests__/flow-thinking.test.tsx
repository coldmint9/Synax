




import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { applyLive, emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard, FlowMember, FlowMemberWork, FlowRowEvent, FlowThread } from "../../data/flow-types";
import { buildStreamItems, ChatStream } from "../ChatStream";
import { FlowActionsContext, type FlowActions } from "../flow-actions";
import { pendingThinkers, pickThinkingSummary, runningThreadTitle } from "../flow-thinking";
import { FlowAvatar } from "../flow-bits";
import { ThinkingBubble } from "../ThinkingBubble";
import { qAvatarTickerListenerCount } from "../q-avatar/qAvatarTicker";

vi.mock("virtua", () => ({
  Virtualizer: ({ data, children }: { data: unknown[]; children: (item: unknown) => React.ReactNode }) => data.map(children),
}));

const SINCE = "2026-11-16T11:30:00.000Z";

const member: FlowMember = { agentId: "a1", name: "阿澄", role: "前端", hue: 262, joinedSeq: 0 };

const working = (over: Partial<FlowMemberWork> = {}): FlowMemberWork => ({
  agentId: "a1",
  sessionId: "ars_flow_member_hash_1",
  status: "working",
  since: SINCE,
  ...over,
});

function reply(at: string, agentId = "a1", seq = 2): FlowRowEvent {
  return {
    seq,
    channelId: "c1",
    type: "message.posted",
    at,
    actor: { kind: "agent", agentId },
    payload: { messageId: `m${seq}`, text: "改好了" },
  } as FlowRowEvent;
}

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

function seed(people: FlowMember[]) {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 5, headSeq: 1, createdAt: "" },
    members: people,
    people: Object.fromEntries(people.map((m) => [m.agentId, m])),
  });
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("pendingThinkers", () => {
  it("正在跑、还没回复的成员占位在流末尾，并带上开始时间", () => {
    expect(pendingThinkers({ window: [], work: { a1: working() } })).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("回复落地后占位就让给回复", () => {
    const window = [reply("2026-11-16T11:31:00.000Z")];
    expect(pendingThinkers({ window, work: { a1: working() } })).toEqual([]);
  });

  it("上一轮的回复不算这一轮的答案", () => {
    const window = [reply("2026-11-16T11:20:00.000Z")];
    expect(pendingThinkers({ window, work: { a1: working() } })).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("别的成员的回复不能替它消掉占位", () => {
    const window = [reply("2026-11-16T11:31:00.000Z", "a2")];
    expect(pendingThinkers({ window, work: { a1: working() } })).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("等你处理和空闲的成员都不占位", () => {
    expect(pendingThinkers({ window: [], work: { a1: working({ status: "waiting" }) } })).toEqual([]);
    expect(pendingThinkers({ window: [], work: {} })).toEqual([]);
  });

  it("只有 typing 信号、还没收到工作状态的成员同样占位", () => {
    expect(pendingThinkers({ window: [], work: {}, typing: { a2: true } })).toEqual([{ agentId: "a2" }]);
  });

  it("几个成员并行时按开始时间排队", () => {
    const later = working({ agentId: "a2", since: "2026-11-16T11:40:00.000Z" });
    expect(pendingThinkers({ window: [], work: { a2: later, a1: working() } }).map((t) => t.agentId)).toEqual(["a1", "a2"]);
  });

  it("最新一条用户消息的接手回执也会在回复区占位，不必等 live work", () => {
    const user = {
      seq: 1,
      channelId: "c1",
      type: "message.posted",
      at: SINCE,
      actor: { kind: "user" },
      payload: { messageId: "m1", text: "hello" },
    } as FlowRowEvent;
    expect(
      pendingThinkers({
        window: [user],
        work: {},
        receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
      }),
    ).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("批量停止事项的控制回执不会让成员一直显示正在琢磨", () => {
    const user: FlowRowEvent = {
      seq: 1118, channelId: "c1", at: SINCE, type: "message.posted",
      actor: { kind: "user" }, payload: { messageId: "m1", text: "剩下的也都停掉" },
    };
    const receipts = Array.from({ length: 9 }, (_, i) => ({
      action: "control" as const, threadId: `t${i}`, agentId: "a1", label: "已停止",
    }));
    expect(pendingThinkers({ window: [user], work: {}, receipts: { m1: receipts } })).toEqual([]);
  });

  it("成员已经回复之后，接手回执不再占位", () => {
    const user = {
      seq: 1,
      channelId: "c1",
      type: "message.posted",
      at: "2026-11-16T11:29:00.000Z",
      actor: { kind: "user" },
      payload: { messageId: "m1", text: "hello" },
    } as FlowRowEvent;
    expect(
      pendingThinkers({
        window: [user, reply(SINCE)],
        work: {},
        receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
      }),
    ).toEqual([]);
  });

  it("成员这一轮已经收尾后，接手回执不再留占位", () => {
    const user = {
      seq: 5,
      channelId: "c1",
      type: "message.posted",
      at: SINCE,
      actor: { kind: "user" },
      payload: { messageId: "m1", text: "hello" },
    } as FlowRowEvent;
    const receipt = { label: "阿澄 接手", action: "new_thread", agentId: "a1" } as const;
    expect(
      pendingThinkers({ window: [user], work: {}, settled: { a1: 5 }, receipts: { m1: [receipt] } }),
    ).toEqual([]);
    
    expect(
      pendingThinkers({ window: [user], work: {}, settled: { a1: 4 }, receipts: { m1: [receipt] } }),
    ).toEqual([{ agentId: "a1", since: SINCE }]);
    expect(
      pendingThinkers({ window: [user], work: {}, receipts: { m1: [receipt] } }),
    ).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("收尾过的成员重新开始工作时照样占位", () => {
    const user = {
      seq: 5,
      channelId: "c1",
      type: "message.posted",
      at: SINCE,
      actor: { kind: "user" },
      payload: { messageId: "m1", text: "hello" },
    } as FlowRowEvent;
    expect(
      pendingThinkers({
        window: [user],
        work: { a1: working() },
        settled: { a1: 5 },
        receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
      }),
    ).toEqual([{ agentId: "a1", since: SINCE }]);
  });

  it("等你处理的成员不因为接手回执再占一个思考位", () => {
    const user = {
      seq: 1,
      channelId: "c1",
      type: "message.posted",
      at: SINCE,
      actor: { kind: "user" },
      payload: { messageId: "m1", text: "hello" },
    } as FlowRowEvent;
    expect(
      pendingThinkers({
        window: [user],
        work: { a1: working({ status: "waiting" }) },
        receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
      }),
    ).toEqual([]);
  });
});

describe("buildStreamItems", () => {
  it("占位排在已有行之后：它就是流末尾那一条", () => {
    const items = buildStreamItems([reply(SINCE)], [], [{ agentId: "a1", since: SINCE }]);
    expect(items.map((item) => item.kind)).toEqual(["event", "typing"]);
    expect(items[items.length - 1]).toMatchObject({ kind: "typing", agentId: "a1", since: SINCE });
  });

  it("没有人在等时流末尾不额外插入任何行", () => {
    expect(buildStreamItems([reply(SINCE)], [], []).map((item) => item.kind)).toEqual(["event"]);
  });
});

it("renders the member's summary as a bubble and keeps execution results out of chat", () => {
  seed([member]);
  const thread: FlowThread = {
    id: "t1", channelId: "c1", projectId: "p1", ownerAgentId: "a1", rootSessionId: "s1",
    title: "登录页", brief: "修复登录页", status: "completed", revision: 1, createdAt: SINCE, updatedAt: SINCE,
    sessionChain: [{ sessionId: "s1", reason: "start", state: "active", at: SINCE }],
  };
  const result: FlowCard = {
    cardId: "result:t1:r1", kind: "result", threadId: thread.id, revision: 1, state: "open",
    data: { title: thread.title, summary: "执行会话收尾报告", files: [] },
  };
  const approval: FlowCard = {
    cardId: "approval:t1:p1", kind: "approval", threadId: thread.id, revision: 1, state: "open",
    data: { why: "需要确认命令", interactionId: "p1" },
  };
  useFlowStore.getState().updateChannel("c1", (state) => ({
    ...state,
    threads: { [thread.id]: thread },
    window: [
      ...[result, approval].map((card, index) => ({
        seq: index + 1, channelId: "c1", type: "card.posted" as const, at: SINCE,
        actor: { kind: "agent" as const, agentId: member.agentId },
        payload: { card },
      })),
      reply(SINCE, member.agentId, 3),
    ],
  }));
  const { container } = render(
    <FlowActionsContext.Provider value={actions}>
      <ChatStream channelId="c1" loadOlder={vi.fn(async () => false)} onRetry={vi.fn()} onDiscard={vi.fn()} />
    </FlowActionsContext.Provider>,
  );
  expect(screen.getByText("改好了").closest(".flow-bubble-reply")).toBeTruthy();
  expect(container.querySelector('[data-row-key="e1"]')).toBeNull();
  expect(container.querySelector('[data-card-id="approval:t1:p1"]')).toBeTruthy();
});

describe("ThinkingBubble", () => {
  const renderBubble = (since?: string) => {
    seed([member]);
    return render(
      <FlowActionsContext.Provider value={actions}>
        <ThinkingBubble agentId="a1" since={since} />
      </FlowActionsContext.Provider>,
    );
  };

  it("思考气泡保留头像和工作描述，省去重复的绿点", () => {
    renderBubble(SINCE);
    expect(screen.getByRole("status")).toHaveAccessibleName("阿澄 正在琢磨");
    expect(screen.getByTestId("q-avatar").closest(".flow-av")).not.toHaveAttribute("data-busy");
  });

  it("静态思考姿态本身不点亮运行标记", () => {
    const { container } = render(<FlowAvatar member={member} state="thinking" still />);
    expect(container.querySelector(".flow-av")).not.toHaveAttribute("data-busy");
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-motion", "static");
  });

  it("头像、名字和扫光的「正在琢磨」都在这一条气泡里", () => {
    const { container } = renderBubble(SINCE);
    const status = screen.getByRole("status");
    expect(status).toHaveAccessibleName("阿澄 正在琢磨");
    expect(screen.getByText("阿澄")).toBeInTheDocument();
    expect(screen.getByText("正在琢磨")).toBeInTheDocument();
    expect(container.querySelector(".flow-av")).not.toBeNull();
    expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-state", "thinking");
    expect(container.querySelector(".flow-think-shimmer")).not.toBeNull();
    expect(container.querySelector("time")).toBeNull();
  });

  it("没有开始时间也一样只显示正在琢磨", () => {
    renderBubble();
    expect(screen.getByText("正在琢磨")).toBeInTheDocument();
  });

  it("等待首个阶段时头像不订阅逐帧更新", () => {
    renderBubble();
    const avatar = screen.getByTestId("q-avatar");
    expect(avatar).toHaveAttribute("data-state", "thinking");
    expect(avatar).not.toHaveAttribute("data-spin");
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  it("阶段变化更新姿态且不启动逐帧绘制", () => {
    renderBubble(SINCE);
    act(() => useFlowStore.getState().updateChannel("c1", (channel) => applyLive(channel, [{
      type: "live.work", channelId: "c1", ...working(), status: "working", stage: "reading",
    }])));
    const avatar = screen.getByTestId("q-avatar");
    expect(avatar).toHaveAttribute("data-state", "reading");
    expect(avatar).not.toHaveAttribute("data-spin");
    expect(qAvatarTickerListenerCount()).toBe(0);
  });

  const live = (over: Partial<FlowMemberWork> = {}) => act(() => {
    useFlowStore.getState().updateChannel("c1", (channel) => applyLive(channel, [{
      type: "live.work", channelId: "c1", ...working(), status: "working", ...over,
    }]));
  });

  it("shows the member's activity inside the shimmer span", () => {
    const { container } = renderBubble(SINCE);
    live({ stage: "reading", activity: "正在读 ThinkingBubble.tsx" });
    const shimmer = container.querySelector(".flow-think-bubble > .flow-think-shimmer");
    expect(shimmer).not.toBeNull();
    expect(shimmer).toHaveTextContent("正在读 ThinkingBubble.tsx");
    expect(screen.getByRole("status")).toHaveAccessibleName("阿澄 正在读 ThinkingBubble.tsx");
  });

  it("updates the summary when live.work activity changes", () => {
    const { container } = renderBubble(SINCE);
    live({ activity: "修改登录页" });
    expect(container.querySelector(".flow-think-shimmer")).toHaveTextContent("修改登录页");
    live({ activity: "运行测试" });
    const summary = container.querySelector(".flow-think-shimmer");
    expect(summary).toHaveTextContent(/^运行测试$/);
    expect(summary?.childElementCount).toBe(0);
    expect(screen.queryByText("修改登录页")).toBeNull();
    expect(screen.getByRole("status")).toHaveAccessibleName("阿澄 运行测试");
  });

  it("falls back to the shimmered generic text when there is no activity or thread", () => {
    const { container } = renderBubble(SINCE);
    live({ stage: "reading" });
    const shimmer = container.querySelector(".flow-think-shimmer");
    expect(shimmer).toHaveTextContent("正在琢磨");
    expect(shimmer).toHaveAttribute("title", "正在琢磨");
  });

  it("uses the running thread's title when there is no activity", () => {
    const { container } = renderBubble(SINCE);
    const thread: FlowThread = {
      id: "t1", channelId: "c1", projectId: "p1", ownerAgentId: "a1", rootSessionId: "s1",
      title: "修复登录页", brief: "", status: "running", revision: 1, createdAt: SINCE, updatedAt: SINCE,
    };
    act(() => useFlowStore.getState().updateChannel("c1", (state) => ({ ...state, threads: { t1: thread } })));
    expect(container.querySelector(".flow-think-shimmer")).toHaveTextContent("修复登录页");
  });

  it("keeps the full long text in title and aria-label", () => {
    const long = "读取并核对一个非常长的文件路径 ".repeat(20).trim();
    const { container } = renderBubble(SINCE);
    live({ activity: long });
    const shimmer = container.querySelector(".flow-think-shimmer");
    expect(shimmer).toHaveAttribute("title", long);
    expect(screen.getByRole("status")).toHaveAccessibleName(`阿澄 ${long}`);
  });

  it("never renders stage-label text, only drives the pose", () => {
    const { container } = renderBubble(SINCE);
    for (const stage of ["analyzing", "reading", "searching", "editing", "running", "delegating", "checking", "working", "replying"] as const) {
      live({ stage });
      expect(container.textContent).not.toMatch(/正在(分析问题|查阅资料|整理回复|处理任务|修改文件|执行命令|查找相关信息|安排任务|核对事项进展)/);
      expect(screen.getByTestId("q-avatar")).toHaveAttribute("data-state", stage);
    }
  });

  it("retargets the same Q avatar to each new stage", () => {
    renderBubble(SINCE);
    const avatar = screen.getByTestId("q-avatar");
    const stages = ["analyzing", "reading", "searching", "editing", "running", "delegating", "checking", "working", "replying"] as const;
    for (const stage of stages) {
      act(() => useFlowStore.getState().updateChannel("c1", (channel) => applyLive(channel, [{
        type: "live.work", channelId: "c1", ...working(), status: "working", stage,
      }])));
      expect(screen.getByTestId("q-avatar")).toBe(avatar);
      expect(avatar).toHaveAttribute("data-state", stage);
      expect(avatar).toHaveAttribute("data-motion", "static");
      expect(avatar).not.toHaveAttribute("data-spin");
    }
  });
});

describe("pickThinkingSummary", () => {
  it("prefers activity, then thread title, then fallback", () => {
    expect(pickThinkingSummary({ activity: "A", threadTitle: "T", fallback: "F" })).toBe("A");
    expect(pickThinkingSummary({ threadTitle: "T", fallback: "F" })).toBe("T");
    expect(pickThinkingSummary({ activity: "  \n ", threadTitle: "", fallback: "F" })).toBe("F");
  });

  it("trims whitespace and collapses newlines into one line", () => {
    expect(pickThinkingSummary({ activity: "  读取\n\n文件 \t中  ", fallback: "F" })).toBe("读取 文件 中");
  });

  it("never uses skill.load / skill_load activity as the summary", () => {
    for (const activity of ["skill.load synax-builtin/test-augmentation", "skill_load synax-builtin/code-review", "skill.load", "  Skill_Load  x"]) {
      expect(pickThinkingSummary({ activity, threadTitle: "T", fallback: "F" })).toBe("T");
      expect(pickThinkingSummary({ activity, fallback: "F" })).toBe("F");
    }
    expect(pickThinkingSummary({ activity: "skillful rewrite", fallback: "F" })).toBe("skillful rewrite");
  });
});

describe("runningThreadTitle", () => {
  const base = { ownerAgentId: "a1", status: "running" as const, title: "T", updatedAt: SINCE };
  it("only picks this member's running thread, newest first", () => {
    expect(runningThreadTitle({
      x: { ...base, title: "旧", updatedAt: "2026-11-16T11:00:00.000Z" },
      y: { ...base, title: "新", updatedAt: "2026-11-16T12:00:00.000Z" },
      z: { ...base, ownerAgentId: "a2", title: "别人" },
      w: { ...base, status: "completed", title: "完成" },
    }, "a1")).toBe("新");
    expect(runningThreadTitle(undefined, "a1")).toBeUndefined();
  });
});

it("收尾之后，接手消息不再拖着「正在琢磨」", () => {
  seed([member]);
  const user = {
    seq: 1,
    channelId: "c1",
    type: "message.posted",
    at: SINCE,
    actor: { kind: "user" },
    payload: { messageId: "m1", text: "hello" },
  } as FlowRowEvent;
  useFlowStore.getState().updateChannel("c1", (state) => ({
    ...state,
    lastSeq: 5,
    window: [user],
    receipts: { m1: [{ label: "阿澄 接手", action: "new_thread", agentId: "a1" }] },
  }));
  const view = render(
    <FlowActionsContext.Provider value={actions}>
      <ChatStream channelId="c1" loadOlder={vi.fn(async () => false)} onRetry={vi.fn()} onDiscard={vi.fn()} />
    </FlowActionsContext.Provider>,
  );
  expect(screen.getByText("正在琢磨")).toBeInTheDocument();
  act(() => useFlowStore.getState().updateChannel("c1", (channel) => applyLive(channel, [
    { type: "live.work", channelId: "c1", agentId: "a1", sessionId: "s1", status: "idle" },
  ])));
  expect(screen.queryByText("正在琢磨")).toBeNull();
  view.unmount();
});
