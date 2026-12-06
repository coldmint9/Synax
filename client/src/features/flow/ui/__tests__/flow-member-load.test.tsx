





import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useShellStore } from "../../../../shared/state/shellStore";
import { emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowCard, FlowMember, FlowThread } from "../../data/flow-types";
import { flowMemberLoad, flowThreadCounts } from "../../data/flow-thread-state";
import { ChannelList } from "../ChannelList";
import { FlowActionsContext } from "../flow-actions";
import { ThreadDrawer, type ThreadDrawerProps } from "../ThreadDrawer";

vi.mock("../member-options", () => ({
  FLOW_REASONING_EFFORTS: ["low", "medium", "high"],
  useFlowMemberOptions: () => ({ models: [], skills: [], mcpServers: [], roles: [], templates: [] }),
}));

const liveBackground = vi.hoisted(() => ({ ids: new Set<string>() }));
vi.mock("../../../agent-workspace/state/sessionBackgroundTaskIndex", () => ({
  useLiveBackgroundTasks: (sessionId: string) => liveBackground.ids.has(sessionId),
}));

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 },
  { agentId: "a2", name: "老砚", role: "后端", hue: 20, joinedSeq: 1 },
];

function thread(id: string, status: FlowThread["status"], ownerAgentId: string, updatedAt = "2026-11-12T03:00:00.000Z"): FlowThread {
  return { id, channelId: "c1", projectId: "p1", ownerAgentId, rootSessionId: `s_${id}`, title: `事项 ${id}`, brief: "", status, revision: 1, createdAt: updatedAt, updatedAt };
}

function seed(threads: FlowThread[]) {
  useFlowStore.setState({ channels: { c1: {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind: "container", name: "主线", memberCap: 5, charter: "主干迭代", headSeq: 1, createdAt: "" },
    members,
    people: Object.fromEntries(members.map((m) => [m.agentId, m])),
    threads: Object.fromEntries(threads.map((th) => [th.id, th])),
  } } });
}


const threads = [
  thread("t1", "running", "a1"),
  thread("t2", "waiting", "a1", "2026-11-12T02:00:00.000Z"),
  thread("t3", "completed", "a1", "2026-11-12T01:00:00.000Z"),
  thread("t4", "failed", "a2", "2026-11-12T04:00:00.000Z"),
];

function drawerProps(over: Partial<ThreadDrawerProps> = {}): ThreadDrawerProps {
  return {
    channelId: "c1",
    loadThread: vi.fn(async (id: string) => ({ thread: thread(id, "running", "a1"), activity: [] })),
    control: vi.fn(async () => {}),
    patchChannel: vi.fn(async () => {}),
    dissolveChannel: vi.fn(async () => {}),
    openSession: vi.fn(),
    replyTo: vi.fn(),
    close: vi.fn(),
    ...over,
  };
}

beforeEach(() => {
  liveBackground.ids.clear();
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("member load, drawer counters and history", () => {
  it("gives the member row, the drawer tab and the member's history the same 在办 number", () => {
    seed(threads);
    useFlowStore.getState().setDrawer({ open: true, tab: "members" });
    render(<ThreadDrawer {...drawerProps()} />);

    const che = flowMemberLoad(threads, "a1");
    expect(che).toMatchObject({ active: 2, needsYou: 1 });
    
    const row = screen.getByRole("button", { name: /阿澈/ });
    expect(row.getAttribute("data-load")).toBe("busy");
    expect(row.querySelectorAll(".flow-loadbars i[data-on]")).toHaveLength(che.active);
    expect(row.textContent).toContain("事项 t2");

    
    expect(screen.getByRole("tab", { name: /事项/ }).textContent).toContain(String(flowThreadCounts(threads).active));

    
    fireEvent.click(row);
    const stats = document.querySelector(".flow-ms-stats");
    expect(stats?.textContent).toContain("3全部事项");
    expect(stats?.textContent).toContain("1已完成");
    expect(stats?.textContent).toContain(`${che.active}在办`);
  });

  it("lights a dedicated lamp on a completed thread whose background work is still running", () => {
    seed(threads);
    liveBackground.ids.add("s_t3");
    useFlowStore.getState().setDrawer({ open: true, tab: "threads" });
    const { container } = render(<ThreadDrawer {...drawerProps()} />);

    const lamps = container.querySelectorAll(".flow-trow-lamp");
    expect(lamps).toHaveLength(1);
    expect(lamps[0]).toHaveAttribute("aria-label", "已结束，后台任务运行中");
    expect(lamps[0]).toHaveAttribute("title", "已结束，后台任务运行中");
    expect(lamps[0].closest(".flow-trow")?.textContent).toContain("事项 t3");
    
    expect(screen.getByRole("button", { name: /事项 t1/ }).querySelector(".flow-trow-lamp")).toBeNull();
    expect(screen.getByRole("button", { name: /事项 t4/ }).querySelector(".flow-trow-lamp")).toBeNull();
  });

  it("shows the idle hint only for a member with nothing on their plate", () => {
    seed(threads);
    useFlowStore.getState().setDrawer({ open: true, tab: "members" });
    render(<ThreadDrawer {...drawerProps()} />);

    
    const idle = screen.getByRole("button", { name: /老砚/ });
    expect(idle.getAttribute("data-load")).toBe("idle");
    expect(idle.textContent).toContain("空闲，可接新事项");
    expect(idle.querySelectorAll(".flow-loadbars i[data-on]")).toHaveLength(0);
  });

  it("keeps every thread in one list group, including failed ones the inbox no longer claims", () => {
    seed(threads);
    useFlowStore.getState().setDrawer({ open: true, tab: "threads" });
    const { container } = render(<ThreadDrawer {...drawerProps()} />);
    const heads = [...container.querySelectorAll(".flow-d-group .flow-d-h")].map((h) => h.textContent);
    expect(heads).toEqual(["等你处理 · 1", "进行中 · 1", "已结束 · 2"]);
    
    expect(screen.getByRole("tab", { name: /事项/ }).textContent).toContain(String(flowThreadCounts(threads).active));
  });

  it("shows the execution result and merge action in thread details after the chat window has moved on", async () => {
    seed(threads);
    const thread = threads[2]!;
    const resultCard: Extract<FlowCard, { kind: "result" }> = {
      cardId: "result:t3:r1", threadId: thread.id, kind: "result", revision: 1, state: "open",
      data: { title: thread.title, summary: "验证已通过", files: [{ path: "src/login.ts", added: 4, deleted: 1 }] },
    };
    useFlowStore.getState().setDrawer({ open: true, threadId: thread.id });
    const cardAction = vi.fn(async () => {});
    render(
      <FlowActionsContext.Provider value={{ channelId: "c1", cardAction, control: vi.fn(), openThread: vi.fn(), replyTo: vi.fn() }}>
        <ThreadDrawer {...drawerProps({ loadThread: async () => ({ thread, activity: [], resultCard }) })} />
      </FlowActionsContext.Provider>,
    );

    expect(await screen.findByText("验证已通过")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "合并改动" }));
    expect(cardAction).toHaveBeenCalledWith(resultCard, "merge", undefined);
  });
});

describe("channel list", () => {
  it("shows the channel's counts as the same definition the drawer uses", () => {
    const list = [thread("t1", "running", "a1"), thread("t2", "blocked", "a2"), thread("t3", "completed", "a1")];
    const counts = flowThreadCounts(list);
    expect(counts).toMatchObject({ active: 2, needsYou: 1 });
    useFlowStore.getState().setSummaries([
      { channelId: "c1", projectId: "p1", name: "主线", kind: "direct", headSeq: 3, lastPreview: "", lastAt: "2026-11-12T05:00:00.000Z", unread: 0, activeThreads: counts.active, waitingThreads: counts.needsYou },
      { channelId: "c2", projectId: "p1", name: "归档", kind: "direct", headSeq: 2, lastPreview: "", lastAt: "2026-11-12T01:00:00.000Z", unread: 0, activeThreads: 2, waitingThreads: 0 },
    ]);
    render(<ChannelList onOpen={() => {}} onCreateGroup={() => {}} />);

    const waitingRow = screen.getByRole("button", { name: /主线/ });
    expect(waitingRow.querySelector(".p")?.lastElementChild?.textContent).toBe(String(counts.needsYou));
    const busyRow = screen.getByRole("button", { name: /归档/ });
    expect(busyRow.querySelector(".p")?.lastElementChild?.textContent).toBe("2 件在办");
    
    expect(screen.getByRole("button", { name: /需要你/ }).textContent).toContain(String(counts.needsYou));
  });
});
