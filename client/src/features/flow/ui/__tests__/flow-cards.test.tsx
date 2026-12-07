import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Profiler, type ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { applyEvents, applyLive, applySnapshot } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard, FlowEvent, FlowThread } from "../../data/flow-types";
import { AT, agent, msg, snapshot } from "../../data/__tests__/flow-fixtures";
import { FlowCardSlot, FlowCardView } from "../cards/registry";
import { FlowActionsContext, type FlowActions } from "../flow-actions";

function actions(over: Partial<FlowActions> = {}): FlowActions {
  return {
    channelId: "c1",
    cardAction: vi.fn(async () => {}),
    control: vi.fn(async () => {}),
    openThread: vi.fn(),
    replyTo: vi.fn(),
    ...over,
  };
}

function withActions(value: FlowActions, children: ReactNode) {
  return <FlowActionsContext.Provider value={value}>{children}</FlowActionsContext.Provider>;
}

const approval: FlowCard = {
  cardId: "card-a",
  kind: "approval",
  threadId: "t1",
  revision: 3,
  state: "open",
  data: { why: "要跑一条测试命令", command: "pnpm vitest run", interactionId: "i1" },
};

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("flow cards", () => {
  it("approval buttons call the card action with the card", async () => {
    const value = actions();
    render(withActions(value, <FlowCardView card={approval} />));
    await userEvent.click(screen.getByRole("button", { name: "允许" }));
    expect(value.cardAction).toHaveBeenCalledWith(approval, "allow", undefined);

    const deny = screen.getByRole("button", { name: "拒绝" });
    
    expect(deny).toHaveAttribute("data-tone", "deny");
    await userEvent.click(deny);
    expect(value.cardAction).toHaveBeenLastCalledWith(approval, "deny", undefined);
  });

  it("a resolved approval shows its outcome instead of buttons", () => {
    render(withActions(actions(), <FlowCardView card={{ ...approval, state: "resolved", resolution: "deny" }} />));
    expect(screen.queryByRole("button", { name: "允许" })).toBeNull();
    expect(screen.getByRole("status").textContent).toContain("已拒绝");
  });

  it("several open approvals of a thread show one card; the rest wait as lines", async () => {
    const second: FlowCard = { ...approval, cardId: "card-b", data: { why: "搜索", command: "rg token", interactionId: "i2" } };
    const posted = [approval, second].map((card, i) => ({ seq: 2 + i, channelId: "c1", type: "card.posted", at: AT, actor: agent, payload: { card } }) as FlowEvent);
    useFlowStore.getState().setChannel("c1", applyEvents(applySnapshot(snapshot([msg(1)])), posted).state);
    const value = actions();
    render(withActions(value, (
      <>
        <FlowCardSlot cardId="card-a" fallback={approval} />
        <FlowCardSlot cardId="card-b" fallback={second} />
      </>
    )));
    expect(screen.getAllByRole("button", { name: "允许" })).toHaveLength(1);
    expect(screen.getByRole("status").textContent).toBe("待批准");
    await userEvent.click(screen.getByRole("button", { name: "全部允许（2）" }));
    expect(vi.mocked(value.cardAction).mock.calls.map(([card, action]) => [card.cardId, action])).toEqual([["card-a", "allow"], ["card-b", "allow"]]);
  });

  it("an approval closed without an answer reads as handled, not allowed", () => {
    render(withActions(actions(), <FlowCardView card={{ ...approval, state: "resolved", resolution: "handled" }} />));
    expect(screen.getByRole("status").textContent).toBe("已处理");
  });

  it("choice cards mark the picked option from the server resolution", () => {
    const choice: FlowCard = { cardId: "c", kind: "choice", revision: 1, state: "resolved", resolution: "pick:1", data: { question: "选一个", options: ["A", "B"] } };
    render(withActions(actions(), <FlowCardView card={choice} />));
    expect(screen.getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByRole("button", { name: "A" }).getAttribute("aria-pressed")).toBe("false");
  });

  it("a multi-question ask collects every answer and submits one form", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask", kind: "choice", revision: 2, state: "open",
      data: {
        question: "历史怎么处理？",
        options: ["彻底删除", "归档隐藏"],
        questions: [
          { id: "history", label: "历史怎么处理？", type: "single_select", required: true, options: [{ value: "hard", label: "彻底删除" }, { value: "archive", label: "归档隐藏" }] },
          { id: "scope", label: "入口范围？", type: "single_select", required: true, options: [{ value: "group", label: "只做群组" }] },
        ],
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    const submit = screen.getByRole("button", { name: "提交" });
    
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "归档隐藏" }));
    expect(screen.getByRole("button", { name: "归档隐藏" }).getAttribute("aria-pressed")).toBe("true");
    expect(submit).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "只做群组" }));
    await userEvent.click(submit);
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, { history: "archive", scope: "group" });
  });

  it("a rejected answer says why instead of leaving a dead card", async () => {
    const value = actions({ cardAction: vi.fn(async () => Promise.reject(new Error("Answer required: 入口范围？"))) });
    const ask: FlowCard = {
      cardId: "ask2", kind: "choice", revision: 1, state: "open",
      data: {
        question: "历史怎么处理？",
        options: ["彻底删除"],
        questions: [
          { id: "history", label: "历史怎么处理？", type: "single_select", required: true, options: [{ value: "hard", label: "彻底删除" }] },
          { id: "scope", label: "入口范围？", type: "single_select", required: true, options: [{ value: "group", label: "只做群组" }] },
        ],
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.click(screen.getByRole("button", { name: "彻底删除" }));
    await userEvent.click(screen.getByRole("button", { name: "只做群组" }));
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(await screen.findByRole("status")).toHaveTextContent("Answer required: 入口范围？");
  });

  it("unknown card kinds degrade to the flowCardSummary text", () => {
    const future = { cardId: "x", kind: "hologram", revision: 0, state: "open", data: { title: "新卡片标题" } };
    const { container } = render(withActions(actions(), <FlowCardView card={future as unknown as FlowCard} />));
    expect(container.querySelector("[data-card-fallback]")?.textContent).toBe("新卡片标题");

    const bare = { cardId: "y", kind: "hologram", revision: 0, state: "open", data: {} };
    const second = render(withActions(actions(), <FlowCardView card={bare as unknown as FlowCard} />));
    expect(second.container.querySelector("[data-card-fallback]")?.textContent).toBe("hologram");
  });

  it("renders the current progress bar, steps and activity from the thread projection", () => {
    const progress: FlowCard = {
      cardId: "progress:t1",
      kind: "progress",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: { title: "改登录页" },
    };
    const thread: FlowThread = {
      id: "t1",
      channelId: "c1",
      ownerAgentId: "a1",
      rootSessionId: "session-1",
      title: "改登录页",
      brief: "改登录页",
      status: "running",
      steps: [
        { text: "梳理页面结构", state: "done" },
        { text: "调整主题色", state: "now" },
        { text: "补回归", state: "todo" },
      ],
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    useFlowStore.getState().setChannel("c1", applySnapshot(snapshot([], {
      threads: [thread],
      cards: [progress],
      live: [{ type: "live.card", channelId: "c1", cardId: progress.cardId, percent: 34, activity: "正在调整主题色" }],
    })));

    render(withActions(actions(), <FlowCardView card={progress} />));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "34");
    expect(screen.getByText("梳理页面结构")).toBeTruthy();
    expect(screen.getByText("调整主题色")).toBeTruthy();
    expect(screen.getByText("正在调整主题色")).toBeTruthy();
  });

  it("stops an active thread without a pause or resume action", async () => {
    const card: FlowCard = { cardId: "progress:stop", kind: "progress", threadId: "t-stop", revision: 1, state: "open", data: { title: "Stop this run" } };
    const value = actions();
    render(withActions(value, <FlowCardView card={card} />));
    expect(screen.queryByRole("button", { name: "暂停" })).toBeNull();
    expect(screen.queryByRole("button", { name: "继续" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "停止" }));
    expect(value.control).toHaveBeenCalledWith("t-stop", "stop");
  });

  it("without a TODO list shows the session's real event points instead of a 0% bar", () => {
    const progress: FlowCard = { cardId: "progress:t2", kind: "progress", threadId: "t2", revision: 1, state: "open", data: { title: "查提示词" } };
    const thread: FlowThread = {
      id: "t2", channelId: "c1", ownerAgentId: "a1", rootSessionId: "session-2", title: "查提示词", brief: "查提示词",
      status: "running", revision: 1, createdAt: AT, updatedAt: AT,
    };
    const points = [
      { id: "p1", at: AT, kind: "read" as const, text: "file.read router-model-adapter.ts", state: "done" as const },
      { id: "p2", at: AT, kind: "exec" as const, text: "rg -n SYSTEM_PROMPT", state: "running" as const },
    ];
    useFlowStore.getState().setChannel("c1", applySnapshot(snapshot([], {
      threads: [thread],
      cards: [progress],
      live: [{ type: "live.card", channelId: "c1", cardId: progress.cardId, activity: "rg -n SYSTEM_PROMPT", points, counts: { all: 2, writes: 1, risky: 0, failed: 0 } }],
    })));

    render(withActions(actions(), <FlowCardView card={progress} />));
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText("0%")).toBeNull();
    expect(screen.getByText("file.read router-model-adapter.ts")).toBeTruthy();
    
    expect(screen.getAllByText("rg -n SYSTEM_PROMPT")).toHaveLength(1);
    expect(screen.getByLabelText("执行命令")).toBeTruthy();
  });

  it("card.updated and live.card re-render the card slot, not its siblings", () => {
    const posted = { seq: 2, channelId: "c1", type: "card.posted", at: AT, actor: agent, payload: { card: approval } } as FlowEvent;
    useFlowStore.getState().setChannel("c1", applyEvents(applySnapshot(snapshot([msg(1)])), [posted]).state);
    const renders: string[] = [];
    const Sibling = () => {
      renders.push("sibling");
      useFlowStore((s) => s.channels.c1?.window);
      return null;
    };
    render(withActions(actions(), (
      <>
        <Profiler id="slot" onRender={() => renders.push("slot")}>
          <FlowCardSlot cardId="card-a" fallback={approval} />
        </Profiler>
        <Sibling />
      </>
    )));
    renders.length = 0;

    const updated = { seq: 3, channelId: "c1", type: "card.updated", at: AT, actor: agent, payload: { card: { ...approval, revision: 4, state: "resolved", resolution: "allow" } } } as FlowEvent;
    act(() => useFlowStore.getState().updateChannel("c1", (s) => applyEvents(s, [updated]).state));
    expect(screen.getByRole("status").textContent).toContain("已允许");
    expect(renders).toContain("slot");
    expect(renders).not.toContain("sibling");

    renders.length = 0;
    act(() => useFlowStore.getState().updateChannel("c1", (s) => applyLive(s, [{ type: "live.card", channelId: "c1", cardId: "card-a", percent: 30 }])));
    expect(renders).not.toContain("sibling");
  });

  it("an empty status digest still answers instead of rendering nothing", () => {
    const digest: FlowCard = { cardId: "digest:0", kind: "digest", revision: 1, state: "open", data: { threadIds: [] } };
    render(withActions(actions(), <FlowCardView card={digest} />));
    expect(screen.getByRole("status").textContent).toBe("当前没有进行中的事项");
  });

  it("a status digest answers with each thread's live progress card, not a title row", () => {
    const thread: FlowThread = {
      id: "t1",
      channelId: "c1",
      ownerAgentId: "che",
      rootSessionId: "session-1",
      title: "群组要支持解散",
      brief: "群组要支持解散",
      status: "running",
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    const progress: FlowCard = { cardId: "progress:t1", kind: "progress", threadId: "t1", revision: 1, state: "open", data: { title: thread.title } };
    const digest: FlowCard = { cardId: "digest:1", kind: "digest", revision: 1, state: "open", data: { threadIds: ["t1"] } };
    useFlowStore.getState().setChannel("c1", applySnapshot(snapshot([], {
      threads: [thread],
      cards: [progress],
      live: [{ type: "live.card", channelId: "c1", cardId: "progress:t1", percent: 42 }],
    })));

    const { container } = render(withActions(actions(), <FlowCardView card={digest} />));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "42");
    expect(screen.getByText("群组要支持解散")).toBeTruthy();
    
    expect(screen.getByText("阿澈")).toBeTruthy();
    expect(container.querySelector(".flow-trow")).toBeNull();
  });

  it("a digest thread that has no card of its own yet still shows its progress", () => {
    const thread: FlowThread = {
      id: "t2",
      channelId: "c1",
      ownerAgentId: "che",
      rootSessionId: "session-2",
      title: "补附件能力",
      brief: "补附件能力",
      status: "queued",
      steps: [
        { text: "理清入口", state: "done" },
        { text: "接入上传", state: "now" },
      ],
      revision: 1,
      createdAt: AT,
      updatedAt: AT,
    };
    const digest: FlowCard = { cardId: "digest:2", kind: "digest", revision: 1, state: "open", data: { threadIds: ["t2"] } };
    useFlowStore.getState().setChannel("c1", applySnapshot(snapshot([], { threads: [thread] })));

    const { container } = render(withActions(actions(), <FlowCardView card={digest} />));
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "50");
    expect(screen.getByText("排队中")).toBeTruthy();
    expect(screen.getByText("接入上传")).toBeTruthy();
    expect(container.querySelector(".flow-trow")).toBeNull();
  });

  it("a finished thread in a digest reads as done instead of a bare reference", () => {
    const thread: FlowThread = {
      id: "t3",
      channelId: "c1",
      ownerAgentId: "che",
      rootSessionId: "session-3",
      title: "Flow 输入框附件",
      brief: "Flow 输入框附件",
      status: "completed",
      revision: 2,
      createdAt: AT,
      updatedAt: AT,
    };
    const digest: FlowCard = { cardId: "digest:3", kind: "digest", revision: 1, state: "open", data: { threadIds: ["t3"] } };
    useFlowStore.getState().setChannel("c1", applySnapshot(snapshot([], { threads: [thread] })));

    const { container } = render(withActions(actions(), <FlowCardView card={digest} />));
    expect(container.querySelector(".flow-mini-done")?.textContent).toContain("已完成");
    expect(screen.getByRole("button", { name: "详情" })).toBeTruthy();
    expect(container.querySelector(".flow-trow")).toBeNull();
  });

  it("a mixed ask collects the typed answer in the card instead of the session", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask3", kind: "choice", revision: 1, state: "open",
      data: {
        question: "你看到的是哪一种？",
        options: ["群聊新线程跑错工作区", "工作区根不对"],
        questions: [
          { id: "kind", label: "你看到的是哪一种？", type: "single_select", required: true, options: [{ value: "thread", label: "群聊新线程跑错工作区" }, { value: "root", label: "工作区根不对" }] },
          { id: "example", label: "一个具体例子最好", type: "textarea", required: true },
        ],
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    const submit = screen.getByRole("button", { name: "提交" });
    await userEvent.click(screen.getByRole("button", { name: "群聊新线程跑错工作区" }));
    
    expect(submit).toBeDisabled();
    await userEvent.type(screen.getByRole("textbox", { name: "一个具体例子最好" }), "当时在群聊里发了一条需求");
    expect(submit).toBeEnabled();
    await userEvent.click(submit);
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, {
      kind: "thread",
      example: "当时在群聊里发了一条需求",
    });
  });

  it("a lone text question renders an input, not an empty option list", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask4", kind: "choice", revision: 1, state: "open",
      data: {
        question: "补充说明",
        options: [],
        questions: [{ id: "note", label: "补充说明", type: "text", required: true }],
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.type(screen.getByRole("textbox", { name: "补充说明" }), "跑错了项目");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, { note: "跑错了项目" });
  });

  it("a one-click pick still keeps a hand-filled answer open", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask-own", kind: "choice", revision: 1, state: "open",
      data: {
        question: "你看到的是哪一种？",
        options: ["群聊新线程跑错工作区", "工作区根不对"],
        questions: [{ id: "kind", label: "你看到的是哪一种？", type: "single_select", required: true, options: [{ value: "thread", label: "群聊新线程跑错工作区" }, { value: "root", label: "工作区根不对" }] }],
        interactionId: "i-own",
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.click(screen.getByRole("button", { name: "其他" }));
    await userEvent.type(screen.getByRole("textbox", { name: "其他" }), "两边都对不上");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, { kind: "两边都对不上" });
  });

  it("a select inside a multi-question ask takes a typed answer beside its options", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask-own-form", kind: "choice", revision: 1, state: "open",
      data: {
        question: "历史怎么处理？",
        options: ["彻底删除", "归档隐藏"],
        questions: [
          { id: "history", label: "历史怎么处理？", type: "single_select", required: true, options: [{ value: "hard", label: "彻底删除" }, { value: "archive", label: "归档隐藏" }] },
          { id: "note", label: "补充说明", type: "text", required: false },
        ],
        interactionId: "i-own-form",
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.type(screen.getByRole("textbox", { name: "历史怎么处理？ — 其他" }), "先迁到新表");
    expect(screen.getByRole("button", { name: "彻底删除" }).getAttribute("aria-pressed")).toBe("false");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, { history: "先迁到新表" });
  });

  it("renders a workspace picker as a compact card and folds it after a pick", async () => {
    const value = actions();
    const card: FlowCard = {
      cardId: "ws-pick",
      kind: "choice",
      revision: 1,
      state: "open",
      data: {
        question: "在哪个工作区做？",
        options: ["synax-harness", "智能客服"],
        candidateProjectIds: ["p1", "p2"],
        messageIds: ["m1"],
      },
    };
    const { rerender } = render(withActions(value, <FlowCardView card={card} />));
    const article = document.querySelector("article.flow-card.ask.workspace");
    expect(article).toBeTruthy();
    expect(article).not.toHaveAttribute("data-collapsed");
    expect(screen.getByRole("button", { name: "synax-harness" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "智能客服" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "synax-harness" }));
    expect(value.cardAction).toHaveBeenCalledWith(card, "pick", 0);
    
    expect(screen.queryByRole("button", { name: "智能客服" })).toBeNull();
    expect(screen.getByRole("button", { name: "在哪个工作区做？ — synax-harness" })).toBeInTheDocument();
    expect(document.querySelector("article.flow-card.ask.workspace")).toHaveAttribute("data-collapsed");

    await userEvent.click(screen.getByRole("button", { name: "在哪个工作区做？ — synax-harness" }));
    expect(screen.getByRole("button", { name: "智能客服" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "synax-harness" }).getAttribute("aria-pressed")).toBe("true");

    await userEvent.click(screen.getByRole("button", { name: "智能客服" }));
    expect(value.cardAction).toHaveBeenCalledWith(card, "pick", 1);
    expect(screen.getByRole("button", { name: "在哪个工作区做？ — 智能客服" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "synax-harness" })).toBeNull();

    rerender(withActions(value, <FlowCardView card={{ ...card, state: "resolved", resolution: "pick:1" }} />));
    expect(screen.getByRole("button", { name: "在哪个工作区做？ — 智能客服" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "在哪个工作区做？ — 智能客服" }));
    expect(screen.getByRole("button", { name: "synax-harness" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "智能客服" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("a resolved workspace picker starts folded on the chosen name", () => {
    const card: FlowCard = {
      cardId: "ws-done",
      kind: "choice",
      revision: 2,
      state: "resolved",
      resolution: "pick:0",
      data: {
        question: "在哪个工作区做？",
        options: ["synax-harness", "智能客服"],
        candidateProjectIds: ["p1", "p2"],
        messageIds: ["m1"],
      },
    };
    render(withActions(actions(), <FlowCardView card={card} />));
    expect(screen.getByRole("button", { name: "在哪个工作区做？ — synax-harness" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "智能客服" })).toBeNull();
    expect(document.querySelector("article.flow-card.ask.workspace")).toHaveAttribute("data-collapsed");
  });

  it("other choice cards keep the tall option list after they are answered", () => {
    const choice: FlowCard = {
      cardId: "c",
      kind: "choice",
      revision: 1,
      state: "resolved",
      resolution: "pick:1",
      data: { question: "选一个", options: ["A", "B"] },
    };
    render(withActions(actions(), <FlowCardView card={choice} />));
    expect(document.querySelector("article.flow-card.ask.workspace")).toBeNull();
    expect(screen.getByRole("button", { name: "A" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "B" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("a clarify pick routes a message and offers nothing to type", () => {
    const clarify: FlowCard = {
      cardId: "clarify", kind: "choice", revision: 1, state: "open",
      data: {
        question: "这条消息放哪里？",
        options: ["Web", "API"],
        candidateProjectIds: ["p1", "p2"],
        questions: [{ id: "workspace", label: "这条消息放哪里？", type: "single_select", required: true, options: [{ value: "p1", label: "Web" }, { value: "p2", label: "API" }] }],
      },
    };
    render(withActions(actions(), <FlowCardView card={clarify} />));
    expect(screen.queryByRole("button", { name: "其他" })).toBeNull();
    expect(screen.queryByRole("textbox", { name: "其他" })).toBeNull();
  });

  it("an ask can be skipped so the run does not wait on it", async () => {
    const value = actions();
    const ask: FlowCard = {
      cardId: "ask5", kind: "choice", revision: 2, state: "open",
      data: {
        question: "你看到的是哪一种？",
        options: ["A"],
        questions: [{ id: "kind", label: "你看到的是哪一种？", type: "single_select", required: true, options: [{ value: "a", label: "A" }] }],
        interactionId: "i5",
      },
    };
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.click(screen.getByRole("button", { name: "跳过" }));
    expect(value.cardAction).toHaveBeenCalledWith(ask, "skip", undefined);
  });

  it("a skipped ask says so instead of looking unanswered", () => {
    const ask: FlowCard = {
      cardId: "ask6", kind: "choice", revision: 3, state: "resolved", resolution: "skip",
      data: {
        question: "你看到的是哪一种？",
        options: ["A"],
        questions: [
          { id: "kind", label: "你看到的是哪一种？", type: "single_select", required: true, options: [{ value: "a", label: "A" }] },
          { id: "example", label: "一个具体例子最好", type: "textarea", required: false },
        ],
      },
    };
    render(withActions(actions(), <FlowCardView card={ask} />));
    expect(screen.getByRole("status").textContent).toBe("已跳过");
    expect(screen.queryByRole("button", { name: "提交" })).toBeNull();
  });

  it("shows a long structured result whole and leaves only the file list an arrow", async () => {
    const result: FlowCard = {
      cardId: "card-long",
      kind: "result",
      revision: 1,
      state: "open",
      data: {
        title: "登录页改色",
        summary: "改完了",
        files: Array.from({ length: 8 }, (_, i) => ({ path: `src/f${i}.tsx`, added: 1, deleted: 0 })),
        result: {
          threadId: "t1",
          runId: "r1",
          sessionId: "s1",
          outcome: "done",
          conclusion: "改完了，登录按钮已经是品牌色。".repeat(60),
          changes: [],
          checks: [],
          risks: [],
          questions: [],
          at: "2026-11-16T00:00:00.000Z",
        },
      },
    };
    const { container } = render(withActions(actions(), <FlowCardView card={result} />));
    
    const conclusion = container.querySelector(".flow-result-conclusion") as HTMLElement;
    expect(conclusion.textContent).toBe("改完了，登录按钮已经是品牌色。".repeat(60));
    expect(container.querySelector(".flow-result")?.closest(".flow-fold")).toBeNull();
    const arrows = screen.getAllByRole("button", { name: "展开" });
    expect(arrows).toHaveLength(1);
    await userEvent.click(arrows[0]);
    expect(arrows[0].getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "收起" })).toBeTruthy();
  });

  it("keeps merge available when the session already committed but its branch has not landed", () => {
    const result: FlowCard = {
      cardId: "card-merge-committed",
      kind: "result",
      revision: 1,
      state: "open",
      data: {
        title: "登录页改色",
        summary: "改完了",
        files: [],
        workspace: {
          workDir: "/repo/.worktrees/login",
          branch: "flow/login",
          mergesInto: "main",
          dirty: false,
        },
      },
    };
    render(withActions(actions(), <FlowCardView card={result} />));
    expect(screen.getByRole("button", { name: "合并改动" })).toBeEnabled();
  });

  it("a refused merge says why and does not read as merged", async () => {
    const result: FlowCard = {
      cardId: "card-merge",
      kind: "result",
      revision: 2,
      state: "open",
      data: { title: "登录页改色", summary: "改完了", files: [{ path: "src/Login.tsx", added: 3, deleted: 1 }] },
    };
    const value = actions({
      cardAction: vi.fn(async () => Promise.reject(new Error("Merging flow/login conflicts in src/Login.tsx."))),
    });
    render(withActions(value, <FlowCardView card={result} />));
    await userEvent.click(screen.getByRole("button", { name: "合并改动" }));
    
    expect((await screen.findByRole("alert")).textContent).toContain("src/Login.tsx");
    expect(screen.queryByText("已合并")).toBeNull();
    
    expect(screen.getByRole("button", { name: "合并改动" })).toBeEnabled();
  });

  it("a member's flow.post ask card keeps a hand-filled answer and submits it as one answer", async () => {
    
    const ask: FlowCard = {
      cardId: "ask:m1", kind: "choice", revision: 1, state: "open",
      data: {
        question: "用哪个主题？",
        options: ["浅色", "暗色"],
        questions: [{ id: "theme", label: "用哪个主题？", type: "single_select", required: true, options: [{ value: "浅色", label: "浅色" }, { value: "暗色", label: "暗色" }] }],
      },
    };
    const value = actions();
    render(withActions(value, <FlowCardView card={ask} />));
    await userEvent.click(document.querySelector('button[data-other="true"]')!);
    await userEvent.type(screen.getByRole("textbox"), "跟随系统");
    await userEvent.click(screen.getByRole("button", { name: "提交" }));
    expect(value.cardAction).toHaveBeenCalledWith(ask, "answer", undefined, { theme: "跟随系统" });
  });
});
