import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenuProvider } from "../../../../shared/ui/context-menu/ContextMenuProvider";
import { t } from "../../../../shared/lib/i18n";
import { useShellStore } from "../../../../shared/state/shellStore";
import type { FlowDirectoryEntry, FlowMemberConfig } from "../../../../../../packages/contracts/flow";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowThread } from "../../data/flow-types";
import { MemberSettings } from "../MemberSettings";
import { ThreadDrawer, type ThreadDrawerProps } from "../ThreadDrawer";
import { WorkbenchFlowDirectory } from "../WorkbenchFlowDirectory";

vi.mock("../member-options", () => ({
  FLOW_REASONING_EFFORTS: ["low", "medium", "high"],
  useFlowMemberOptions: () => ({ models: [], skills: [], mcpServers: [], roles: [], templates: [] }),
}));

const updateMember = vi.hoisted(() => vi.fn());
const deleteMember = vi.hoisted(() => vi.fn());
const listDirectory = vi.hoisted(() => vi.fn(async () => []));

vi.mock("../../../../adapters/transport/flow", () => ({
  flowApi: {
    patchMember: (...args: unknown[]) => updateMember(...args),
    deleteMember: (...args: unknown[]) => deleteMember(...args),
    directory: () => listDirectory(),
    createChannel: vi.fn(async () => undefined),
    patchChannel: vi.fn(async () => undefined),
    deleteChannel: vi.fn(async () => undefined),
  },
}));

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 },
  {
    agentId: "ag_builtin_flow_assistant",
    name: "Flow 助手",
    role: "统筹",
    hue: 200,
    joinedSeq: 1,
    builtin: true,
  },
];

const directory: FlowDirectoryEntry[] = [
  {
    member: { agentId: "a1", name: "阿澈", role: "前端", hue: 10 },
    channels: [
      { channelId: "c1", name: "主线", kind: "group" },
      { channelId: "d1", name: "阿澈", kind: "direct" },
    ],
    directChannelId: "d1",
  },
  {
    member: { agentId: "ag_builtin_flow_assistant", name: "Flow 助手", role: "统筹", hue: 200, builtin: true },
    channels: [{ channelId: "c1", name: "主线", kind: "group" }],
  },
];

function thread(id: string, over: Partial<FlowThread> = {}): FlowThread {
  return {
    id,
    channelId: "c1",
    projectId: "p1",
    ownerAgentId: "a1",
    rootSessionId: `s_${id}`,
    title: `事项 ${id}`,
    brief: "",
    status: "running",
    revision: 1,
    createdAt: "2026-11-20T03:00:00.000Z",
    updatedAt: "2026-11-20T03:00:00.000Z",
    ...over,
  };
}

function seed(threads: FlowThread[] = [], kind: "group" | "direct" = "direct") {
  useFlowStore.getState().setChannel("c1", {
    ...emptyChannelState("c1"),
    channel: {
      id: "c1",
      projectId: "p1",
      kind,
      name: "主线",
      memberCap: 5,
      headSeq: 1,
      createdAt: "",
    },
    members,
    people: Object.fromEntries(members.map((member) => [member.agentId, member])),
    threads: Object.fromEntries(threads.map((item) => [item.id, item])),
  });
}

function drawerProps(over: Partial<ThreadDrawerProps> = {}): ThreadDrawerProps {
  return {
    channelId: "c1",
    loadThread: vi.fn(async (id: string) => ({ thread: thread(id), activity: [] })),
    control: vi.fn(async () => {}),
    patchChannel: vi.fn(async () => {}),
    dissolveChannel: vi.fn(async () => {}),
    openSession: vi.fn(),
    replyTo: vi.fn(),
    close: vi.fn(),
    ...over,
  };
}

function renderDirectory() {
  return render(
    <MemoryRouter>
      <ContextMenuProvider>
        <WorkbenchFlowDirectory defaultProjectId="p1" activeChannelId={null} />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
}


function seedDirectory() {
  useFlowStore.getState().setSummaries([
    {
      channelId: "c1",
      projectId: "p1",
      name: "主线",
      kind: "group",
      headSeq: 1,
      lastPreview: "",
      unread: 0,
      activeThreads: 0,
    },
    {
      channelId: "d1",
      projectId: "p1",
      name: "阿澈",
      kind: "direct",
      headSeq: 1,
      lastPreview: "",
      unread: 0,
      activeThreads: 0,
    },
  ]);
  useFlowStore.getState().setDirectory(directory);
  renderDirectory();
}

beforeEach(() => {
  updateMember.mockReset().mockImplementation(async (agentId: string, config: FlowMemberConfig) => ({
    ...members.find(member => member.agentId === agentId),
    ...config,
    agentId,
    joinedSeq: 0,
  }));
  deleteMember.mockReset();
  listDirectory.mockClear();
  useFlowStore.getState().reset();
  useShellStore.setState((state) => ({ preferences: { ...state.preferences, locale: "zh" } }));
});

describe("member workflow mode", () => {
  it("drops the starting-point cells, the intro field and the old mode picker", () => {
    seed();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={() => {}} />);

    expect(screen.queryByRole("group", { name: "起点" })).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "起点" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "偏写作" })).toBeNull();
    expect(screen.queryByText("不会锁定技能，也不会自动交接。姿态按你的消息临时组装。")).toBeNull();
    expect(screen.queryByLabelText("简介")).toBeNull();
    expect(screen.queryByPlaceholderText("一两句介绍，可选")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: "工作流模式" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "自动" })).toBeNull();
  });

  it("starts unchecked when no mode is stored and saves Super once checked", async () => {
    seed();
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);

    const box = screen.getByRole("checkbox", { name: "启用 Super 模式" });
    expect(box).not.toBeChecked();
    
    expect(screen.getByRole("button", { name: t("zh", "flowMemberModeHint") })).toBeTruthy();
    expect(screen.queryByText(t("zh", "flowMemberModeHint"))).toBeNull();

    fireEvent.click(box);
    expect(box).toBeChecked();

    await waitFor(() => expect(useFlowStore.getState().channels.c1?.members[0]?.mode).toBe("super"));
    expect(updateMember).toHaveBeenCalledWith("a1", expect.objectContaining({ mode: "super" }));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
  });

  it("saves auto when a stored Super member is unchecked again", async () => {
    seed();
    useFlowStore.getState().updateChannel("c1", (state) => ({
      ...state,
      members: state.members.map((member) =>
        member.agentId === "a1" ? { ...member, mode: "super" as const } : member,
      ),
    }));
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={() => {}} />);

    const box = screen.getByRole("checkbox", { name: "启用 Super 模式" });
    expect(box).toBeChecked();
    fireEvent.click(box);
    expect(box).not.toBeChecked();
    await waitFor(() => expect(useFlowStore.getState().channels.c1?.members[0]?.mode).toBe("auto"));
    expect(updateMember).toHaveBeenCalledWith("a1", expect.objectContaining({ mode: "auto" }));
  });

  it("shows a stored Super mode as checked without writing on open or close", () => {
    seed();
    useFlowStore.getState().updateChannel("c1", (state) => ({
      ...state,
      members: state.members.map((member) =>
        member.agentId === "a1" ? { ...member, mode: "super" as const } : member,
      ),
    }));
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);

    expect(screen.getByRole("checkbox", { name: "启用 Super 模式" })).toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(onClose).toHaveBeenCalledOnce();
    expect(updateMember).not.toHaveBeenCalled();
  });

  it("leaves a stored goal mode untouched when the box is not touched", async () => {
    seed();
    useFlowStore.getState().updateChannel("c1", (state) => ({
      ...state,
      members: state.members.map((member) =>
        member.agentId === "a1" ? { ...member, mode: "goal" as const } : member,
      ),
    }));
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);

    expect(screen.getByRole("checkbox", { name: "启用 Super 模式" })).not.toBeChecked();
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈澈" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updateMember).toHaveBeenCalledExactlyOnceWith("a1", { name: "阿澈澈" });
  });

  it("keeps a stored role when only the name changes", async () => {
    seed();
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);

    expect(screen.queryByLabelText("简介")).toBeNull();
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈澈" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updateMember).toHaveBeenCalledExactlyOnceWith("a1", { name: "阿澈澈" });
  });

  it("keeps a stored skill and MCP setup when only the name changes", async () => {
    
    seed();
    useFlowStore.getState().updateChannel("c1", (state) => ({
      ...state,
      members: state.members.map((member) =>
        member.agentId === "a1" ? { ...member, skillIds: ["sk-review"], mcpServerIds: ["mcp-github"] } : member,
      ),
    }));
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);

    expect(screen.queryByText("工具箱")).toBeNull();
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈澈" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(updateMember).toHaveBeenCalledExactlyOnceWith("a1", { name: "阿澈澈" });
  });

  it("opens a direct contact for editing and flushes the final draft before closing", async () => {
    seed([], "direct");
    useFlowStore.getState().setDrawer({ open: true, tab: "members" });
    useFlowStore.getState().updateChannel("c1", (state) => ({
      ...state,
      members: [{ ...members[0]!, profileId: "legacy-profile" }],
    }));
    render(<ThreadDrawer {...drawerProps()} />);

    fireEvent.click(screen.getByRole("button", { name: "成员设置 · 阿澈" }));
    const editor = within(screen.getByRole("dialog", { name: "编辑「阿澈」" }));
    expect(editor.getByLabelText("名字")).toHaveValue("阿澈");
    expect(editor.queryByRole("button", { name: "创建并开始对话" })).toBeNull();

    fireEvent.change(editor.getByLabelText("名字"), { target: { value: "阿" } });
    fireEvent.change(editor.getByLabelText("名字"), { target: { value: "阿澈澈" } });
    expect(updateMember).not.toHaveBeenCalled();
    fireEvent.click(editor.getByRole("button", { name: "关闭" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(updateMember).toHaveBeenCalledExactlyOnceWith("a1", { name: "阿澈澈" });

    fireEvent.click(screen.getByRole("button", { name: "成员设置 · 阿澈澈" }));
    expect(screen.getByRole("dialog", { name: "编辑「阿澈澈」" })).toBeTruthy();
    expect(screen.getByLabelText("名字")).toHaveValue("阿澈澈");
  });

  it("keeps edits made during a save and writes them before closing", async () => {
    seed();
    let finishFirstSave!: () => void;
    const firstSave = new Promise<void>((resolve) => { finishFirstSave = resolve; });
    updateMember.mockImplementationOnce(async (agentId: string, config: FlowMemberConfig) => {
      await firstSave;
      return { ...config, agentId, joinedSeq: 0 };
    });
    const onClose = vi.fn();
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈一" } });
    await waitFor(() => expect(updateMember).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈二" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));
    expect(updateMember).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText("名字")).toHaveValue("阿澈二");

    await act(async () => { finishFirstSave(); });
    expect(updateMember).toHaveBeenNthCalledWith(2, "a1", expect.objectContaining({ name: "阿澈二" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

it("waits for an existing member's configuration before showing editable fields", () => {
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={() => {}} />);
    expect(screen.getByRole("status")).toHaveTextContent("加载中");
    expect(screen.queryByLabelText("名字")).toBeNull();
    expect(screen.queryByRole("button", { name: "创建并开始对话" })).toBeNull();

    act(() => seed());
    expect(screen.getByLabelText("名字")).toHaveValue("阿澈");
    expect(updateMember).not.toHaveBeenCalled();
  });

  it("keeps the draft when a save fails and retries it", async () => {
    seed();
    const onClose = vi.fn();
    updateMember.mockRejectedValueOnce(new Error("请求超时"));
    render(<MemberSettings channelId="c1" open initialAgentId="a1" onClose={onClose} />);
    fireEvent.change(screen.getByLabelText("名字"), { target: { value: "阿澈澈" } });
    fireEvent.click(screen.getByRole("button", { name: "关闭" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("保存失败（请求超时）");
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByLabelText("名字")).toHaveValue("阿澈澈");
    fireEvent.click(screen.getByRole("button", { name: "重试" }));
    await waitFor(() => expect(useFlowStore.getState().channels.c1?.members[0]?.name).toBe("阿澈澈"));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("opens deletion confirmation for the built-in member", () => {
    seed();
    render(
      <MemberSettings channelId="c1" open initialAgentId="ag_builtin_flow_assistant" onClose={() => {}} />,
    );

    const remove = screen.getByRole("button", { name: "删除成员" });
    fireEvent.click(remove);
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(deleteMember).not.toHaveBeenCalled();
  });

  it("opens deletion confirmation from the menu of the built-in bot row", async () => {
    seed();
    seedDirectory();
    const flowBots = screen.getByTestId("flow-bots-section");
    const builtinRow = within(flowBots).getByRole("button", { name: "Flow 助手" });

    fireEvent.contextMenu(builtinRow, { clientX: 8, clientY: 12 });
    const menu = await screen.findByRole("menu", { name: "Flow 助手" });
    fireEvent.click(within(menu).getByRole("menuitem", { name: /删除成员/ }));
    const dialog = await screen.findByRole("dialog");
    expect(deleteMember).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));
    await waitFor(() => expect(deleteMember).toHaveBeenCalledWith("ag_builtin_flow_assistant"));
  });

  it("keeps the delete entry for a user-created bot", async () => {
    seed();
    seedDirectory();
    const flowBots = screen.getByTestId("flow-bots-section");
    fireEvent.contextMenu(within(flowBots).getByRole("button", { name: "阿澈" }), {
      clientX: 8,
      clientY: 12,
    });
    const menu = await screen.findByRole("menu", { name: "阿澈" });
    const allowed = within(menu).getByRole("menuitem", { name: /删除成员/ });
    expect(allowed.getAttribute("aria-disabled")).toBeNull();
  });
});

describe("thread drawer mode label", () => {
  it("prints the mode the thread runs in, and reads a missing one as a chat", () => {
    seed([
      thread("t-goal", { mode: "goal" }),
      thread("t-super", { mode: "super", title: "事项 t-super" }),
      thread("t-plain"),
    ]);
    const store = useFlowStore.getState();

    store.setDrawer({ open: true, threadId: "t-goal" });
    const first = render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.getByText("模式")).toBeTruthy();
    expect(screen.getByText("目标")).toBeTruthy();
    first.unmount();

    store.setDrawer({ open: true, threadId: "t-super" });
    const second = render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.getByText("Super")).toBeTruthy();
    second.unmount();

    store.setDrawer({ open: true, threadId: "t-plain" });
    render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.getByText("对话")).toBeTruthy();
    expect(screen.queryByText("目标")).toBeNull();
  });
});

describe("flow mode copy", () => {
  const keys = [
    "flowMemberSuperMode",
    "flowMemberModeHint",
    "flowThreadMode",
    "flowThreadModeChat",
    "flowThreadModeGoal",
    "flowThreadModeSuper",
  ] as const;

  it("has a zh/en pair for every mode key", () => {
    for (const key of keys) {
      const zh = t("zh", key);
      const en = t("en", key);
      expect(zh.length, `${key} (zh)`).toBeGreaterThan(0);
      expect(en.length, `${key} (en)`).toBeGreaterThan(0);
      
      if (!key.endsWith("Super")) expect(en, `${key} fell back to zh`).not.toBe(zh);
    }
    expect(t("zh", "flowMemberSuperMode")).toBe("启用 Super 模式");
    expect(t("en", "flowMemberSuperMode")).toBe("Enable Super mode");
    expect(t("zh", "flowThreadModeChat")).toBe("对话");
    expect(t("en", "flowThreadModeChat")).toBe("Chat");
  });
});
