import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { clearStaleResourceCache } from "../../../../shared/lib/staleResource";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard, FlowMember } from "../../data/flow-types";
import { FlowActionsContext, type FlowActions } from "../flow-actions";
import { BotDetails } from "../BotDetails";
import { Composer } from "../Composer";
import { qAvatarFill } from "../q-avatar/qAvatarMath";
import { MemberSettings } from "../MemberSettings";


const offeredModels = vi.hoisted(() => ({
  current: [{ value: "custom-api:1/deepseek-flash", label: "DeepSeek Flash" }] as Array<{ value: string; label: string }>,
}));

vi.mock("../member-options", () => ({
  FLOW_REASONING_EFFORTS: ["low", "medium", "high", "xhigh"],
  useFlowMemberOptions: () => ({
    models: offeredModels.current,
    roles: ["前端", "后端"],
    templates: [
      { id: "role:前端", label: "前端", source: "role", hue: 262, description: "界面、交互、可访问性", config: { name: "前端", role: "前端", hue: 262, instructions: "组件不超过 300 行" } },
      { id: "subagent:s1", label: "评审员", source: "subagent", hue: 168, config: { name: "评审员", role: "评审员", hue: 168, instructions: "只看安全问题", skillIds: ["sk-review"] } },
    ],
  }),
}));

vi.mock("../../../../adapters/transport/flow", () => ({
  flowApi: {
    createMember: vi.fn(async ({ config }: { config: Record<string, unknown> }) => ({
      member: { agentId: "ag_new", joinedSeq: 0, ...config },
      channel: { id: "dm_new", projectId: "p1", kind: "direct", name: config.name, memberCap: 1, headSeq: 0, createdAt: "" },
    })),
    joinMember: vi.fn(async (_channelId: string, agentId: string) => ({ agentId, name: "前端", role: "前端", hue: 262, joinedSeq: 3 })),
    directory: vi.fn(async () => []),
  },
}));
import { flowApi } from "../../../../adapters/transport/flow";
import { ResultCard } from "../cards/OutcomeCards";
import { FlowCardSlot } from "../cards/registry";
import { AgentMessageBody } from "../ChatStream";

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0, model: "custom-api:1/deepseek-flash" },
  { agentId: "a2", name: "老砚", role: "后端", hue: 20, joinedSeq: 1 },
];

const actions: FlowActions = {
  channelId: "c1",
  cardAction: vi.fn(async () => {}),
  control: vi.fn(async () => {}),
  openThread: vi.fn(),
  replyTo: vi.fn(),
};

const result: FlowCard = {
  cardId: "result:t1:r1",
  kind: "result",
  threadId: "t1",
  revision: 1,
  state: "open",
  data: { title: "改按钮", summary: "完成", body: "## 登录页\n\n- **按钮**改好了", files: [] },
};

const progress: FlowCard = {
  cardId: "progress:t1",
  kind: "progress",
  threadId: "t1",
  revision: 2,
  state: "resolved",
  resolution: "completed",
  data: { title: "改按钮" },
};

function seed(cards: Record<string, FlowCard>) {
  useFlowStore.setState((s) => ({
    channels: {
      ...s.channels,
      c1: {
        ...(s.channels.c1 ?? {
          channel: { id: "c1", projectId: "p1", kind: "group", name: "主线", memberCap: 5, headSeq: 3, createdAt: "" },
          members, people: {}, threads: {}, cards: {}, liveCards: {}, events: [], headSeq: 3, readSeq: 0, live: [],
        }),
        members,
        people: Object.fromEntries(members.map((m) => [m.agentId, m])),
        cards,
      },
    },
  }));
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
  offeredModels.current = [{ value: "custom-api:1/deepseek-flash", label: "DeepSeek Flash" }];
  clearStaleResourceCache();
});

describe("flow renders without looping or crashing", () => {
  it("renders the composer for a channel that has members", () => {
    seed({});
    render(
      <FlowActionsContext.Provider value={actions}>
        <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />
      </FlowActionsContext.Provider>,
    );
    expect(screen.getByRole("textbox")).toBeTruthy();
    expect(screen.getByRole("button", { name: "发送" })).toBeTruthy();
  });

  it("renders the composer before any channel snapshot arrives", () => {
    
    render(
      <FlowActionsContext.Provider value={actions}>
        <Composer channelId="missing" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />
      </FlowActionsContext.Provider>,
    );
    expect(screen.getByRole("textbox")).toBeTruthy();
  });

  it("tints the send button with the first member's avatar fill", () => {
    seed({});
    const { container } = render(
      <FlowActionsContext.Provider value={actions}>
        <Composer channelId="c1" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />
      </FlowActionsContext.Provider>,
    );
    const composer = container.querySelector(".flow-composer") as HTMLElement;
    expect(composer.style.getPropertyValue("--flow-send-fill")).toBe(qAvatarFill(10));
  });

  it("keeps sending off while there is no workspace for the work to run in", () => {
    useShellStore.setState({ currentProjectId: null, projects: [] });
    render(
      <FlowActionsContext.Provider value={actions}>
        <Composer channelId="missing" defaultProjectId="" placeholder="说一件要办的事" onSend={() => {}} />
      </FlowActionsContext.Provider>,
    );
    expect(screen.getByRole("status").textContent).toContain("还没有工作区");
    expect((screen.getByRole("button", { name: "发送" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("uses the default avatar fill when the channel has no members", () => {
    const { container } = render(
      <FlowActionsContext.Provider value={actions}>
        <Composer channelId="missing" defaultProjectId="p1" placeholder="说一件要办的事" onSend={() => {}} />
      </FlowActionsContext.Provider>,
    );
    const composer = container.querySelector(".flow-composer") as HTMLElement;
    expect(composer.style.getPropertyValue("--flow-send-fill")).toBe(qAvatarFill());
  });

  it("opens member settings for a channel without a snapshot as a new member", () => {
    render(<MemberSettings channelId="missing" open initialAgentId={null} onClose={() => {}} />);
    
    expect(screen.queryByRole("group", { name: "起点" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "偏写作" })).toBeNull();
    expect(screen.queryByPlaceholderText("一两句介绍，可选")).toBeNull();
    for (const name of ["实现", "统筹", "排障", "调研", "评审", "验证", "默认能力"]) {
      expect(screen.queryByRole("radio", { name })).toBeNull();
    }
    expect((screen.getByLabelText("名字") as HTMLInputElement).value).toBe("");
    expect(screen.getByRole("checkbox", { name: "启用 Super 模式" })).not.toBeChecked();
    expect(screen.getByLabelText("模型")).toBeTruthy();
    
    expect(screen.queryByText("工具箱")).toBeNull();
    expect(screen.queryByRole("group", { name: "技能" })).toBeNull();
    expect(screen.queryByRole("group", { name: "MCP" })).toBeNull();
    
    expect(screen.getByRole("heading", { name: "新 bot" })).toHaveClass("sr");
    expect(screen.queryByText(/起个名字就可以创建/)).toBeNull();
    expect(screen.queryByText(/默认能力 · /)).toBeNull();
  });

  it("draws once per new hire and keeps the selected shape while typing", async () => {
    const random = vi.spyOn(Math, "random").mockReturnValue(0.35);
    try {
      const dialog = (open: boolean) => <MemberSettings channelId="missing" open={open} onClose={() => {}} />;
      const view = render(dialog(true));
      const hero = () => screen.getAllByTestId("q-avatar")[0];
      expect(hero()).toHaveAttribute("data-shape", "pill");
      random.mockReturnValue(0.95);
      fireEvent.change(screen.getByLabelText("名字"), { target: { value: "新同事" } });
      expect(hero()).toHaveAttribute("data-shape", "pill");
      view.rerender(dialog(false));
      await waitFor(() => expect(screen.queryByRole("dialog", { hidden: true })).toBeNull());
      view.rerender(dialog(true));
      await waitFor(() => expect(hero()).toHaveAttribute("data-shape", "bean"));
    } finally {
      random.mockRestore();
    }
  });

  it("lets a click on the hire face pick a silhouette", () => {
    render(<MemberSettings channelId="missing" open initialAgentId={null} onClose={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "选择形状" }));
    for (const name of ["云朵", "四叶", "圆形", "胶囊", "泪滴", "三角", "方块", "菱形", "六边", "豆形"]) {
      expect(screen.getByRole("radio", { name })).toBeTruthy();
    }
    fireEvent.click(screen.getByRole("radio", { name: "四叶" }));
    expect(screen.getAllByTestId("q-avatar")[0]).toHaveAttribute("data-shape", "clover");
    expect(screen.queryByRole("dialog", { name: "选择形状" })).toBeNull();
  });

  it("keeps expanded advanced settings inside the hire dialog card", () => {
    seed({});
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={() => {}} />);
    const panel = document.querySelector(".flow-ms-hire") as HTMLElement;
    expect(panel).toBeTruthy();
    expect(panel.className).not.toMatch(/overflow-visible/);
    expect(panel.className).not.toMatch(/max-h-none/);
    const form = panel.querySelector(".flow-ms-form") as HTMLElement;
    const foot = panel.querySelector(".flow-ms-foot") as HTMLElement;
    expect(form).toContainElement(screen.getByLabelText("名字"));
    fireEvent.click(screen.getByRole("button", { name: "高级设置" }));
    expect(form).toContainElement(screen.getByLabelText("常驻指令"));
    expect(foot).toBeTruthy();
    expect(panel.contains(foot)).toBe(true);
    expect(form.contains(foot)).toBe(false);
  });

  it("creates a member from a name alone and leaves the workflow mode on auto", async () => {
    seed({});
    useShellStore.setState({ currentProjectId: "p1" });
    const onCreated = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId={null} onClose={() => {}} onCreated={onCreated} />);
    const offeredShape = screen.getAllByTestId("q-avatar")[0].getAttribute("data-shape");
    
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "小白" } });
    expect(screen.getByRole("checkbox", { name: "启用 Super 模式" })).not.toBeChecked();

    fireEvent.click(screen.getByRole("button", { name: "创建并开始对话" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    expect(flowApi.createMember).toHaveBeenCalledWith({
      projectId: "p1",
      config: expect.objectContaining({
        name: "小白",
        shape: offeredShape,
        role: "",
        mode: "auto",
        instructions: "按工作区默认能力工作；不确定时先问再做。",
        permissionTier: "unrestricted",
      }),
    });
    expect(flowApi.joinMember).toHaveBeenCalledWith("c1", "ag_new");
    expect(useFlowStore.getState().summaries.dm_new).toMatchObject({ kind: "direct", name: "小白" });
  });

  it("creates a bot before any workspace exists, leaving the direct chat without a default one", async () => {
    seed({});
    useShellStore.setState({ currentProjectId: null, projects: [] });
    const onCreated = vi.fn();
    render(<MemberSettings channelId="missing" open initialAgentId={null} onClose={() => {}} onCreated={onCreated} />);
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "yun" } });

    const create = screen.getByRole("button", { name: "创建并开始对话" }) as HTMLButtonElement;
    expect(create.disabled).toBe(false);
    fireEvent.click(create);
    await waitFor(() => expect(onCreated).toHaveBeenCalled());
    
    expect(flowApi.createMember).toHaveBeenCalledWith({
      config: expect.objectContaining({ name: "yun" }),
    });
  });

  it("asks for an LLM instead of creating a bot that could never answer", () => {
    seed({});
    offeredModels.current = [];
    useShellStore.setState({ currentProjectId: "p1" });
    
    render(
      <MemoryRouter initialEntries={["/flow"]}>
        <MemberSettings channelId="missing" open initialAgentId={null} onClose={() => {}} />
      </MemoryRouter>,
    );
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "yun" } });

    expect(screen.getByRole("status").textContent).toContain("还没有配置可用的 LLM");
    expect(screen.getByRole("button", { name: "去配置 LLM" })).toBeTruthy();
    expect((screen.getByRole("button", { name: "创建并开始对话" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("shows the clicked member's configuration without the toolbox picks", () => {
    seed({});
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={() => {}} />);
    expect((screen.getByLabelText("名字") as HTMLInputElement).value).toBe("阿澈");
    
    expect(screen.queryByLabelText("简介")).toBeNull();
    expect(screen.queryByRole("radio", { name: "实现" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "默认能力" })).toBeNull();
    expect(screen.queryByRole("tab", { name: "能力" })).toBeNull();
    expect(screen.queryByText("代码评审")).toBeNull();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /老砚/ }));
    expect((screen.getByLabelText("名字") as HTMLInputElement).value).toBe("老砚");
  });

  it("renders the result body as Markdown, not raw punctuation", () => {
    seed({ [result.cardId]: result });
    const { container } = render(
      <FlowActionsContext.Provider value={actions}>
        <ResultCard card={result} />
      </FlowActionsContext.Provider>,
    );
    
    expect((container.querySelector(".flow-md") as HTMLElement).className).not.toContain("clipped");
    expect(container.querySelector(".flow-more")).toBeNull();
    expect(container.querySelector(".flow-md h2")?.textContent).toBe("登录页");
    expect(container.querySelector(".flow-md strong")?.textContent).toBe("按钮");
    expect(container.textContent).not.toContain("**按钮**");
  });

  it("renders a result summary as Markdown when the body has not arrived", () => {
    
    const summaryOnly: FlowCard = {
      cardId: "result:t1:r3",
      kind: "result",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: { title: "改按钮", summary: "## 登录页\n\n- **按钮**改好了\n\n| 项 | 值 |\n| --- | --- |\n| a | 1 |", files: [] },
    };
    seed({ [summaryOnly.cardId]: summaryOnly });
    const { container } = render(
      <FlowActionsContext.Provider value={actions}>
        <ResultCard card={summaryOnly} />
      </FlowActionsContext.Provider>,
    );
    expect(container.querySelector(".flow-md h2")?.textContent).toBe("登录页");
    expect(container.querySelector(".flow-md strong")?.textContent).toBe("按钮");
    expect(container.querySelector(".flow-md table")).not.toBeNull();
    expect(container.textContent).not.toContain("**按钮**");
    expect(container.textContent).not.toContain("## 登录页");
  });

  it("renders a member's chat reply as Markdown, not raw punctuation", () => {
    const { container } = render(
      <AgentMessageBody text={"## 结论\n\n- **按钮**改好了，`pnpm build` 通过\n- 列表项"} />,
    );
    const root = container.querySelector(".flow-md") as HTMLElement;
    
    expect(root.className).toContain("feed-prose");
    expect(root.querySelector("h2")?.textContent).toBe("结论");
    expect(root.querySelector("strong")?.textContent).toBe("按钮");
    expect(root.querySelector("code")?.textContent).toBe("pnpm build");
    expect(root.querySelectorAll("li").length).toBe(2);
    expect(container.textContent).not.toContain("**按钮**");
  });

  it("shows a long result body whole, with no fold control", () => {
    const body = Array.from({ length: 30 }, (_, i) => `第 ${i + 1} 段：${"汇报内容".repeat(10)}`).join("\n\n");
    const long: FlowCard = {
      cardId: "result:t1:r2",
      kind: "result",
      threadId: "t1",
      revision: 1,
      state: "open",
      data: { title: "改按钮", summary: "完成", body, files: [] },
    };
    seed({ [long.cardId]: long });
    const { container } = render(
      <FlowActionsContext.Provider value={actions}>
        <ResultCard card={long} />
      </FlowActionsContext.Provider>,
    );
    const preview = container.querySelector(".flow-md") as HTMLElement;
    expect(preview.className).not.toContain("folded");
    expect(preview.className).not.toContain("clipped");
    
    expect(screen.queryByRole("button", { name: "展开" })).toBeNull();
    expect(container.textContent).toContain("第 30 段");
  });

  it("hides a resolved progress card once the result card exists", () => {
    seed({ [result.cardId]: result, [progress.cardId]: progress });
    const { container, rerender } = render(
      <FlowActionsContext.Provider value={actions}>
        <FlowCardSlot cardId={progress.cardId} fallback={progress} />
      </FlowActionsContext.Provider>,
    );
    expect(container.textContent).toBe("");
    
    useFlowStore.setState((s) => ({ channels: { ...s.channels, c1: { ...s.channels.c1!, cards: { [progress.cardId]: progress } } } }));
    rerender(
      <FlowActionsContext.Provider value={actions}>
        <FlowCardSlot cardId={progress.cardId} fallback={progress} />
      </FlowActionsContext.Provider>,
    );
    expect(container.textContent).toContain("改按钮");
  });
});

describe("member card responsibilities", () => {
  function seedCard(member: Partial<FlowMember>) {
    const bot: FlowMember = { agentId: "a1", name: "阿澈", role: "", hue: 10, joinedSeq: 0, ...member };
    useFlowStore.getState().setChannel("c1", {
      ...emptyChannelState("c1"),
      channel: { id: "c1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1, headSeq: 1, createdAt: "" },
      members: [bot],
      people: { [bot.agentId]: bot },
    });
  }

  it("shows the empty state when the member wrote nothing", async () => {
    seedCard({ role: "" });
    render(<BotDetails channelId="c1" />);
    await act(async () => {});
    expect(screen.getByText("尚未填写职责")).toBeTruthy();
  });

  it("shows the instructions a member wrote", async () => {
    seedCard({ role: "", instructions: "只做前端。" });
    render(<BotDetails channelId="c1" />);
    await act(async () => {});
    expect(screen.getByText("只做前端。")).toBeTruthy();
    expect(screen.queryByText("尚未填写职责")).toBeNull();
  });

  it("shows a written role", async () => {
    seedCard({ role: "前端" });
    render(<BotDetails channelId="c1" />);
    await act(async () => {});
    expect(screen.getByText("前端")).toBeTruthy();
    expect(screen.queryByText("尚未填写职责")).toBeNull();
  });
});
