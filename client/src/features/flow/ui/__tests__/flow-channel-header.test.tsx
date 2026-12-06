import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flowApi } from "../../../../adapters/transport/flow";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowMember, FlowThread } from "../../data/flow-types";
import FlowPage from "../FlowPage";
import { qAvatarFill } from "../q-avatar/qAvatarMath";

vi.mock("../../data/flow-list-sync", () => ({
  useFlowListSync: () => {},
}));

vi.mock("../../attach/use-flow-open-target", () => ({
  useFlowOpenTarget: () => {},
}));

vi.mock("../../data/flow-sync", () => ({
  createFlowChannelSync: () => ({
    start: vi.fn(),
    stop: vi.fn(),
    loadOlder: vi.fn(async () => false),
    reload: vi.fn(),
  }),
  createFlowSync: () => ({
    start: vi.fn(),
    stop: vi.fn(),
  }),
}));

vi.mock("../ChatStream", () => ({
  ChatStream: () => <div data-testid="flow-stream" />,
}));

vi.mock("../Composer", () => ({
  Composer: () => <div data-testid="flow-composer-stub" />,
}));

vi.mock("../member-options", () => ({
  FLOW_REASONING_EFFORTS: ["low", "medium", "high"],
  useFlowMemberOptions: () => ({ models: [], skills: [], mcpServers: [], roles: [], templates: [] }),
}));

const directMembers: FlowMember[] = [
  { agentId: "a1", name: "调研", role: "研究", hue: 200, joinedSeq: 0 },
];

const groupMembers: FlowMember[] = [
  { agentId: "a1", name: "调研", role: "研究", hue: 200, joinedSeq: 0 },
  { agentId: "a2", name: "测试", role: "QA", hue: 20, joinedSeq: 1 },
];

function thread(
  id: string,
  status: FlowThread["status"],
  updatedAt = "2026-03-02T00:00:00Z",
  owner = "a1",
): FlowThread {
  return {
    id,
    channelId: "g1",
    projectId: "p1",
    ownerAgentId: owner,
    rootSessionId: `s_${id}`,
    title: `事项 ${id}`,
    brief: "",
    status,
    revision: 1,
    createdAt: updatedAt,
    updatedAt,
  };
}

function seedDirect() {
  useFlowStore.getState().setListState("ready");
  useFlowStore.getState().setSummaries([
    {
      channelId: "d1",
      projectId: "p1",
      name: "调研",
      kind: "direct",
      headSeq: 1,
      lastPreview: "",
      lastAt: "2026-03-02T00:00:00Z",
      unread: 0,
      activeThreads: 0,
    },
  ]);
  useFlowStore.getState().setChannel("d1", {
    ...emptyChannelState("d1"),
    channel: {
      id: "d1",
      projectId: "p1",
      kind: "direct",
      name: "调研",
      memberCap: 2,
      charter: "",
      headSeq: 1,
      createdAt: "",
    },
    members: directMembers,
    people: Object.fromEntries(directMembers.map((m) => [m.agentId, m])),
  });
  useFlowStore.getState().setActiveChannel("d1");
}

function seedDirectThreads(threads: FlowThread[] = []) {
  seedDirect();
  const items = threads.map((item) => ({ ...item, channelId: "d1" }));
  useFlowStore.getState().updateChannel("d1", (state) => ({
    ...state,
    threads: Object.fromEntries(items.map((item) => [item.id, item])),
  }));
  const summary = useFlowStore.getState().summaries.d1;
  if (summary) {
    useFlowStore.getState().upsertSummary({ ...summary, activeThreads: items.length });
  }
}

function seedGroup(threads: FlowThread[] = []) {
  useFlowStore.getState().setListState("ready");
  useFlowStore.getState().setSummaries([
    {
      channelId: "g1",
      projectId: "p1",
      name: "synax迭代",
      kind: "group",
      headSeq: 1,
      lastPreview: "",
      lastAt: "2026-03-01T00:00:00Z",
      unread: 0,
      activeThreads: threads.length,
    },
  ]);
  useFlowStore.getState().setChannel("g1", {
    ...emptyChannelState("g1"),
    channel: {
      id: "g1",
      projectId: "p1",
      kind: "group",
      name: "synax迭代",
      memberCap: 5,
      charter: "主干迭代",
      headSeq: 1,
      createdAt: "",
    },
    members: groupMembers,
    people: Object.fromEntries(groupMembers.map((m) => [m.agentId, m])),
    threads: Object.fromEntries(threads.map((item) => [item.id, item])),
  });
  useFlowStore.getState().setActiveChannel("g1");
}

function mount(route: string) {
  return render(
    <MemoryRouter initialEntries={[route]}>
      <FlowPage />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useFlowStore.getState().reset();
});

describe("flow channel drawer toggle", () => {
  it("shows a panel button on a direct chat, opens the members drawer, and closes it again", () => {
    seedDirect();
    mount("/flow?channel=d1");
    expect(screen.queryByRole("heading", { name: "调研" })).toBeNull();
    expect(screen.queryByText("免审批执行")).toBeNull();
    expect(document.querySelector(".flow-stack")).toBeNull();
    expect(document.querySelector(".flow-top")).toBeNull();

    const toggle = screen.getByRole("button", { name: "Bot 详情与事项" });
    expect(toggle.querySelector(".lucide-sliders-horizontal")).not.toBeNull();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(useFlowStore.getState().drawer).toMatchObject({
      open: true,
      threadId: null,
      tab: "members",
    });
    expect(screen.getByRole("tab", { name: /Bot 详情/ })).toHaveAttribute("aria-selected", "true");

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(useFlowStore.getState().drawer.open).toBe(false);
  });

  it("publishes the first member's avatar fill on the chat pane so the sender bubble shares it", () => {
    seedDirect();
    mount("/flow?channel=d1");
    const chat = document.querySelector(".flow-chat") as HTMLElement;
    expect(chat.style.getPropertyValue("--flow-av-fill")).toBe(qAvatarFill(directMembers[0].hue));
  });

  it("keeps a single sliders entry in a busy direct chat and still reaches settings from the drawer", () => {
    seedDirect();
    useFlowStore.getState().updateChannel("d1", (state) => ({
      ...state,
      threads: {
        "t-run": { ...thread("t-run", "running"), channelId: "d1" },
        "t-wait": { ...thread("t-wait", "waiting", "2026-03-03T00:00:00Z"), channelId: "d1" },
      },
    }));
    useFlowStore.getState().upsertSummary({
      ...useFlowStore.getState().summaries.d1!,
      activeThreads: 2,
    });
    mount("/flow?channel=d1");
    expect(screen.getByText("1 进行")).toBeTruthy();
    expect(screen.getByRole("button", { name: "1 待你" })).toBeTruthy();

    expect(screen.queryByRole("button", { name: "设置" })).toBeNull();
    const toggles = screen.getAllByRole("button", { name: "Bot 详情与事项" });
    expect(toggles).toHaveLength(1);
    const toggle = toggles[0];
    expect(toggle.querySelector(".lucide-sliders-horizontal")).not.toBeNull();
    expect(document.querySelector(".flow-top")).toContainElement(toggle);

    fireEvent.click(toggle);
    expect(useFlowStore.getState().drawer).toMatchObject({
      open: true,
      threadId: null,
      tab: "members",
    });
    expect(screen.getByRole("tab", { name: /Bot 详情/ })).toHaveAttribute("aria-selected", "true");
  });

  it("keeps the sliders entry for a direct chat with activity", () => {
    seedDirect();
    useFlowStore.getState().updateChannel("d1", (state) => ({
      ...state,
      threads: { t1: { ...thread("t1", "running"), channelId: "d1" } },
    }));
    mount("/flow?channel=d1");
    expect(screen.getByText("1 进行")).toBeTruthy();
    expect(document.querySelector(".flow-top")).toContainElement(
      screen.getByRole("button", { name: "Bot 详情与事项" }),
    );
    expect(screen.queryByRole("button", { name: "设置" })).toBeNull();
  });

  it("opens the recorded execution session for a historical run", async () => {
    const current = { ...thread("t1", "running"), channelId: "d1", rootSessionId: "executor-new" };
    seedDirectThreads([current]);
    const detail = vi.spyOn(flowApi, "thread").mockResolvedValue({
      thread: current,
      activity: [],
      resultSessionId: "executor-old",
    });

    render(<MemoryRouter initialEntries={["/flow?channel=d1"]}><FlowPage /><RouteProbe /></MemoryRouter>);
    act(() => useFlowStore.getState().setDrawer({ open: true, threadId: "t1", resultRunId: "old" }));
    await screen.findByText("executor-old");
    fireEvent.click(screen.getByRole("button", { name: "打开完整会话" }));

    expect(detail).toHaveBeenCalledWith("t1", "old");
    expect(screen.getByTestId("route")).toHaveTextContent("/projects/p1/sessions?session=executor-old");
  });
});

function RouteProbe() {
  const { pathname, search } = useLocation();
  return <output data-testid="route">{pathname}{search}</output>;
}

describe("running pill navigation", () => {
  it("jumps straight to the session when exactly one thread is running", () => {
    seedDirectThreads([thread("t-run", "running"), thread("t-done", "completed")]);
    render(<MemoryRouter initialEntries={["/flow?channel=d1"]}><FlowPage /><RouteProbe /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "1 进行" }));
    expect(screen.getByTestId("route").textContent).toBe("/projects/p1/sessions?session=s_t-run");
  });

  it("opens a picker for several running threads and jumps to the chosen one", async () => {
    seedDirectThreads([thread("t-a", "running"), thread("t-b", "running"), thread("t-done", "completed")]);
    render(<MemoryRouter initialEntries={["/flow?channel=d1"]}><FlowPage /><RouteProbe /></MemoryRouter>);
    fireEvent.click(screen.getByRole("button", { name: "2 进行" }));
    expect(screen.getByTestId("route").textContent).toBe("/flow?channel=d1");
    expect(await screen.findByRole("button", { name: /事项 t-a/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /事项 t-done/ })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /事项 t-b/ }));
    expect(screen.getByTestId("route").textContent).toBe("/projects/p1/sessions?session=s_t-b");
  });

  it("renders no running entry when nothing is running", () => {
    seedDirectThreads([thread("t-done", "completed")]);
    mount("/flow?channel=d1");
    expect(screen.queryByRole("button", { name: /进行/ })).toBeNull();
    expect(screen.queryByText(/\d+ 进行/)).toBeNull();
  });
});

describe("clearing a direct chat from its header", () => {
  it("offers the clear entry in a direct chat and asks for confirmation first", async () => {
    seedDirect();
    const cleared = vi.spyOn(flowApi, "clearChannelHistory").mockResolvedValue({ headSeq: 2, floorSeq: 3 });
    mount("/flow?channel=d1");

    const entry = screen.getByRole("button", { name: "清空聊天记录" });
    expect(document.querySelector(".flow-panel-toggle")).toContainElement(entry);
    fireEvent.click(entry);

    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("清空与「调研」的聊天记录");
    expect(cleared).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认清空" }));

    await waitFor(() => expect(cleared).toHaveBeenCalledWith("d1"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    
    const state = useFlowStore.getState();
    expect(state.channels.d1?.window).toEqual([]);
    expect(state.summaries.d1).toMatchObject({ lastPreview: "", unread: 0, headSeq: 2 });
    expect(state.summaries.d1?.lastAt).toBeUndefined();
  });

  it("does not open a hidden collaboration container as a room, so no clear entry appears", () => {
    seedGroup();
    mount("/flow?channel=g1");
    expect(screen.queryByRole("button", { name: "清空聊天记录" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Bot 详情与事项" })).toBeNull();
    expect(useFlowStore.getState().activeChannelId).not.toBe("g1");
  });
});
