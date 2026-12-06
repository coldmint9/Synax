import userEvent from "@testing-library/user-event";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContextMenuProvider } from "../../../../shared/ui/context-menu/ContextMenuProvider";
import type { FlowDirectoryEntry } from "../../../../../../packages/contracts/flow";
import { useShellStore } from "../../../../shared/state/shellStore";
import { directoryMembersInChannel } from "../../data/flowMemberLookup";
import { useFlowStore } from "../../data/flow-store";
import { WorkbenchFlowDirectory } from "../WorkbenchFlowDirectory";

const navigate = vi.hoisted(() => vi.fn());
const openDirect = vi.hoisted(() => vi.fn());
const deleteMember = vi.hoisted(() => vi.fn());
const saveMember = vi.hoisted(() => vi.fn());
const refreshDirectory = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => navigate,
}));

vi.mock("../../data/flow-directory", () => ({
  openFlowDirect: (...args: unknown[]) => openDirect(...args),
  deleteFlowMember: (...args: unknown[]) => deleteMember(...args),
  saveFlowMember: (...args: unknown[]) => saveMember(...args),
  refreshFlowDirectory: (...args: unknown[]) => refreshDirectory(...args),
}));

const createChannel = vi.hoisted(() => vi.fn());
const patchChannel = vi.hoisted(() => vi.fn());
const deleteChannel = vi.hoisted(() => vi.fn());
const clearChannelHistory = vi.hoisted(() => vi.fn());

vi.mock("../../../../adapters/transport/flow", () => ({
  flowApi: {
    createChannel: (...args: unknown[]) => createChannel(...args),
    patchChannel: (...args: unknown[]) => patchChannel(...args),
    deleteChannel: (...args: unknown[]) => deleteChannel(...args),
    clearChannelHistory: (...args: unknown[]) => clearChannelHistory(...args),
  },
}));


vi.mock("../MemberSettings", () => ({
  MemberSettings: ({
    open,
    onClose,
    onCreated,
  }: {
    open: boolean;
    onClose: () => void;
    onCreated?: (member: { agentId: string }, directChannelId: string) => void;
  }) =>
    open ? (
      <div role="dialog" aria-label="invite-bot">
        <button type="button" onClick={onClose}>
          close
        </button>
        <button
          type="button"
          onClick={() => onCreated?.({ agentId: "new" }, "d-new")}
        >
          created
        </button>
      </div>
    ) : null,
}));

const directory: FlowDirectoryEntry[] = [
  {
    member: { agentId: "a1", name: "调研", role: "研究", hue: 10 },
    channels: [
      { channelId: "g1", name: "synax迭代", kind: "group" },
      { channelId: "d1", name: "调研", kind: "direct" },
    ],
    directChannelId: "d1",
  },
  {
    member: { agentId: "a2", name: "测试", role: "QA", hue: 20 },
    channels: [{ channelId: "g1", name: "synax迭代", kind: "group" }],
  },
];

afterEach(() => {
  Reflect.deleteProperty(window, "electronAPI");
});

beforeEach(() => {
  Reflect.deleteProperty(window, "electronAPI");
  window.localStorage.clear();
  navigate.mockReset();
  openDirect.mockReset();
  createChannel.mockReset();
  patchChannel.mockReset();
  deleteChannel.mockReset();
  clearChannelHistory.mockReset();
  deleteMember.mockReset();
  saveMember.mockReset();
  refreshDirectory.mockReset();
  
  
  refreshDirectory.mockResolvedValue(true);
  useFlowStore.getState().reset();
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
  useFlowStore.getState().setSummaries([
    {
      channelId: "g1",
      projectId: "p1",
      name: "synax迭代",
      kind: "group",
      headSeq: 1,
      lastPreview: "进度",
      lastAt: "2026-03-01T00:00:00Z",
      unread: 0,
      activeThreads: 0,
    },
    {
      channelId: "d1",
      projectId: "p1",
      name: "调研",
      kind: "direct",
      headSeq: 1,
      lastPreview: "好",
      lastAt: "2026-03-02T00:00:00Z",
      unread: 0,
      activeThreads: 0,
    },
  ]);
  useFlowStore.getState().setDirectory(directory);
});

function renderDirectory(activeChannelId: string | null = null) {
  return render(
    <MemoryRouter>
      <ContextMenuProvider>
        <WorkbenchFlowDirectory defaultProjectId="p1" activeChannelId={activeChannelId} />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
}


async function openRowMenu(label: string) {
  fireEvent.contextMenu(screen.getByRole("button", { name: label }), {
    clientX: 8,
    clientY: 12,
  });
  return screen.findByRole("menu", { name: label });
}

describe("WorkbenchFlowDirectory", () => {
  it("lists bots only, with an invite entry and no group-room row", () => {
    const { container } = renderDirectory("d1");
    const flowBots = screen.getByTestId("flow-bots-section");

    expect(flowBots).toHaveTextContent("Flow Bot");
    expect(flowBots).toHaveTextContent("调研");
    expect(flowBots).toHaveTextContent("测试");
    expect(screen.queryByRole("button", { name: /#synax迭代/ })).toBeNull();
    expect(screen.queryByTestId("groups-section")).toBeNull();
    expect(screen.queryByText("发起群聊")).toBeNull();
    expect(
      container.querySelector('[data-testid="flow-bots-section"] [aria-current="true"]'),
    ).toHaveTextContent("调研");

    const actions = flowBots.querySelector(".workspace-sidebar__level-actions");
    expect(actions).not.toBeNull();
    const creation = within(actions as HTMLElement).getAllByRole("button");
    expect(creation.map((button) => button.textContent)).toEqual(["请一位 bot"]);

    const botRow = within(flowBots).getByRole("button", { name: "调研" });
    expect(botRow.querySelector('[data-testid="q-avatar"]')).toHaveAttribute("data-seed", "a1");
  });

  it("shows live unread counts for direct chats and clears them on a read summary", () => {
    const store = useFlowStore.getState();
    const { d1: direct } = store.summaries;
    store.setActiveChannel("d1");
    renderDirectory();

    act(() => {
      store.upsertSummary({ ...direct, headSeq: 101, unread: 100 });
    });
    expect(screen.queryByRole("button", { name: /#synax迭代/ })).toBeNull();
    expect(screen.getByRole("button", { name: "调研 99+ 条未读消息" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "测试" })).toBeInTheDocument();

    act(() => store.upsertSummary({ ...direct, headSeq: 101, unread: 0 }));
    expect(screen.getByRole("button", { name: "调研" })).toBeInTheDocument();
    expect(screen.queryByText("99+")).toBeNull();
  });


  it("lights a bot's avatar only while its own direct chat is running", () => {
    const store = useFlowStore.getState();
    const { d1 } = store.summaries;
    renderDirectory();
    const botRow = (name: string) => screen.getByRole("button", { name });
    const litFace = (name: string) => botRow(name).querySelector(".flow-av[data-busy]");

    
    expect(botRow("调研").querySelector(".flow-av")).not.toBeNull();
    expect(litFace("调研")).toBeNull();
    expect(litFace("测试")).toBeNull();

    act(() => store.upsertSummary({ ...d1, activeThreads: 1, runningThreads: 1 }));
    expect(litFace("调研")).not.toBeNull();
    expect(botRow("调研").querySelector(".flow-av")).toHaveClass("busy");

    
    expect(litFace("测试")).toBeNull();
    expect(botRow("测试").querySelector(".flow-av")).not.toHaveAttribute("data-busy");

    act(() => store.upsertSummary({ ...d1, activeThreads: 0 }));
    expect(litFace("调研")).toBeNull();
  });

  it("also lights a bot's avatar while its own session works without a thread", () => {
    const store = useFlowStore.getState();
    const { d1 } = store.summaries;
    renderDirectory();
    const lit = () => screen.getByRole("button", { name: "调研" }).querySelector(".flow-av[data-busy]");

    expect(lit()).toBeNull();
    
    act(() => store.upsertSummary({ ...d1, activeThreads: 0, workingMembers: 1 }));
    expect(lit()).not.toBeNull();
    act(() => store.upsertSummary({ ...d1, activeThreads: 0, workingMembers: 0 }));
    expect(lit()).toBeNull();
  });

  it("keeps the direct chat's working dot across selection changes with an empty global index", () => {
    const store = useFlowStore.getState();
    store.setBusyBots([]);
    const direct = store.summaries.d1;
    const view = renderDirectory("d1");
    act(() => store.upsertSummary({ ...direct, workingMembers: 1 }));
    const row = screen.getByRole("button", { name: "调研" });
    expect(row.querySelector(".flow-av[data-busy]")).not.toBeNull();
    view.rerender(
      <MemoryRouter><ContextMenuProvider>
        <WorkbenchFlowDirectory defaultProjectId="p1" activeChannelId="another-chat" />
      </ContextMenuProvider></MemoryRouter>,
    );
    expect(row).not.toHaveAttribute("aria-current");
    expect(row.querySelector(".flow-av[data-busy]")).not.toBeNull();
    expect(within(row).queryByText("进行中")).toBeNull();
    act(() => store.upsertSummary({ ...direct, workingMembers: 0 }));
    expect(row.querySelector(".flow-av[data-busy]")).toBeNull();
  });

  it("lights bots working in any conversation, including a bot without a single chat", () => {
    const store = useFlowStore.getState();
    store.setBusyBots(["a2"]);
    renderDirectory("d1");

    const research = screen.getByRole("button", { name: "调研" });
    const tester = screen.getByRole("button", { name: "测试" });
    expect(research.querySelector(".flow-av[data-busy]")).toBeNull();
    expect(tester.querySelector(".flow-av[data-busy]")).not.toBeNull();
    expect(tester).toHaveAccessibleDescription("进行中");

    act(() => store.setBotBusy("a1", true));
    act(() => store.setBotBusy("a2", false));
    expect(research.querySelector(".flow-av[data-busy]")).not.toBeNull();
    expect(tester.querySelector(".flow-av[data-busy]")).toBeNull();

    
    act(() => store.setBusyBots([]));
    expect(research.querySelector(".flow-av[data-busy]")).toBeNull();
  });

  it("does not light a bot's avatar for threads that are only queued, paused or waiting", () => {
    const store = useFlowStore.getState();
    const { d1 } = store.summaries;
    renderDirectory();
    const lit = () => screen.getByRole("button", { name: "调研" }).querySelector(".flow-av[data-busy]");

    
    act(() => {
      store.upsertSummary({ ...d1, activeThreads: 2, runningThreads: 0, waitingThreads: 1, workingMembers: 0 });
    });
    expect(lit()).toBeNull();

    act(() => {
      store.upsertSummary({ ...d1, activeThreads: 2, runningThreads: 1 });
    });
    expect(lit()).not.toBeNull();

    act(() => {
      store.upsertSummary({ ...d1, activeThreads: 1, runningThreads: 0 });
    });
    expect(lit()).toBeNull();
  });

  it("shows the unread total when collapsed and omits the open chat from it", () => {
    const store = useFlowStore.getState();
    const { d1: direct } = store.summaries;
    store.setSummaries([{ ...direct, unread: 3 }]);
    renderDirectory("d1");

    expect(screen.getByRole("button", { name: "调研" })).toHaveAttribute("aria-current", "true");
    fireEvent.click(screen.getByRole("button", { name: "Flow Bot" }));
    
    expect(screen.getByRole("button", { name: "Flow Bot" })).toHaveAttribute("aria-expanded", "false");

    act(() => store.upsertSummary({ ...direct, unread: 0 }));
    expect(screen.getByRole("button", { name: "Flow Bot" })).toHaveAttribute("aria-expanded", "false");
  });

  it("opens a bot with a direct chat, and creates one when missing", async () => {
    openDirect.mockResolvedValue("d-created");
    renderDirectory();
    fireEvent.click(screen.getByRole("button", { name: "调研" }));
    expect(navigate).toHaveBeenCalledWith("/flow?channel=d1");

    fireEvent.click(screen.getByRole("button", { name: "测试" }));
    await waitFor(() => expect(openDirect).toHaveBeenCalledWith("a2", "p1"));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith("/flow?channel=d-created"));
  });

  it("opens MemberSettings from 请一位 bot and lands on the new direct chat", () => {
    renderDirectory();
    fireEvent.click(screen.getByRole("button", { name: "请一位 bot" }));
    expect(screen.getByRole("dialog", { name: "invite-bot" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "created" }));
    expect(navigate).toHaveBeenCalledWith("/flow?channel=d-new");
  });


  it("collapses the Flow Bot level, hides its creation row, and remembers the state", () => {
    const { unmount } = renderDirectory();
    const flowBots = screen.getByTestId("flow-bots-section");
    const toggle = within(flowBots).getByRole("button", { name: "Flow Bot" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(flowBots).getByRole("button", { name: "调研" })).toBeInTheDocument();
    expect(within(flowBots).queryByRole("button", { name: "发起群聊" })).toBeNull();
    expect(within(flowBots).getByRole("button", { name: "请一位 bot" })).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(flowBots).queryByRole("button", { name: "调研" })).toBeNull();
    expect(within(flowBots).queryByRole("button", { name: "请一位 bot" })).toBeNull();
    expect(
      window.localStorage.getItem("synax-workbench-flow-bots-collapsed"),
    ).toBe("1");

    unmount();
    renderDirectory();
    const again = screen.getByTestId("flow-bots-section");
    expect(within(again).getByRole("button", { name: "Flow Bot" })).toHaveAttribute(
      "aria-expanded",
      "false",
    );
    expect(within(again).queryByRole("button", { name: "调研" })).toBeNull();
    expect(within(again).queryByRole("button", { name: "请一位 bot" })).toBeNull();
  });

  const botRows = () =>
    within(screen.getByTestId("flow-bots-section"))
      .getAllByRole("button")
      .map((button) => button.textContent ?? "")
      .filter((text) => text === "调研" || text === "测试");

  it("pins a bot from its menu and lifts it above the name order", async () => {
    renderDirectory();
    expect(botRows()).toEqual(["测试", "调研"]);

    const menu = await openRowMenu("调研");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "置顶" }));

    expect(botRows()).toEqual(["调研", "测试"]);
    expect(
      JSON.parse(window.localStorage.getItem("synax-flow-pinned-channels") ?? "[]"),
    ).toEqual(["agent:a1"]);
  });

  it("renames a bot through their one employee configuration", async () => {
    saveMember.mockResolvedValue({
      agentId: "a1",
      name: "调研员",
      role: "研究",
      hue: 10,
      joinedSeq: 1,
    });
    renderDirectory();
    const menu = await openRowMenu("调研");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "重命名" }));

    const dialog = await screen.findByRole("dialog");
    const input = within(dialog).getByRole("textbox", { name: "群名称" });
    await userEvent.clear(input);
    await userEvent.type(input, "调研员");
    fireEvent.click(within(dialog).getByRole("button", { name: "保存" }));

    await waitFor(() =>
      expect(saveMember).toHaveBeenCalledWith(
        "a1",
        { name: "调研员" },
      ),
    );
    expect(patchChannel).not.toHaveBeenCalled();
  });


  it("clears a direct chat from its menu and leaves the row without a last message", async () => {
    clearChannelHistory.mockResolvedValue({ headSeq: 2, floorSeq: 3 });
    renderDirectory();
    const menu = await openRowMenu("调研");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "清空聊天记录" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("清空与「调研」的聊天记录");
    expect(dialog).toHaveTextContent("不可恢复");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认清空" }));

    await waitFor(() => expect(clearChannelHistory).toHaveBeenCalledWith("d1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    
    expect(screen.getByRole("button", { name: "调研" })).toBeInTheDocument();
    expect(useFlowStore.getState().summaries.d1).toMatchObject({ lastPreview: "", unread: 0, headSeq: 2 });
    expect(useFlowStore.getState().summaries.d1?.lastAt).toBeUndefined();
  });

  it("keeps the refusal reason on screen when the clear is blocked", async () => {
    clearChannelHistory.mockRejectedValue(new Error("还有 1 件事项在办，结束后才能清空聊天记录。"));
    renderDirectory();
    const menu = await openRowMenu("调研");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "清空聊天记录" }));

    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认清空" }));

    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("1 件事项在办"));
    
    expect(useFlowStore.getState().summaries.d1?.lastPreview).toBe("好");
  });


  it("deletes a bot from its menu and drops their direct chat", async () => {
    deleteMember.mockResolvedValue(undefined);
    renderDirectory();
    const menu = await openRowMenu("调研");
    fireEvent.click(within(menu).getByRole("menuitem", { name: "删除成员" }));

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("将离开全部 1 个群组");
    fireEvent.click(within(dialog).getByRole("button", { name: "确认删除" }));

    await waitFor(() => expect(deleteMember).toHaveBeenCalledWith("a1"));
    await waitFor(() => expect(useFlowStore.getState().summaries.d1).toBeUndefined());
  });
});
