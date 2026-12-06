import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flowApi } from "../../../../adapters/transport/flow";
import { useShellStore } from "../../../../shared/state/shellStore";
import { applyLive, emptyChannelState } from "../../data/flow-reducers";
import { useFlowStore } from "../../data/flow-store";
import type { FlowDirectoryEntry } from "../../../../../../packages/contracts/flow";
import type { FlowMember, FlowThread } from "../../data/flow-types";
import { AddMemberDialog } from "../AddMemberDialog";
import { ChannelList } from "../ChannelList";
import { ThreadDrawer, type ThreadDrawerProps } from "../ThreadDrawer";

vi.mock("../member-options", () => ({
  FLOW_REASONING_EFFORTS: ["low", "medium", "high"],
  useFlowMemberOptions: () => ({ models: [], skills: [], mcpServers: [], roles: [], templates: [] }),
}));

const directory: FlowDirectoryEntry[] = [
  { member: { agentId: "a1", name: "阿澈", role: "前端", hue: 10 }, channels: [{ channelId: "c1", name: "主线", kind: "group" }, { channelId: "d1", name: "阿澈", kind: "direct" }], directChannelId: "d1" },
  { member: { agentId: "old", name: "老员工", role: "后端", hue: 20 }, channels: [{ channelId: "c1", name: "主线", kind: "group" }] },
];

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 },
  { agentId: "a2", name: "老砚", role: "后端", hue: 20, joinedSeq: 1, permissionTier: "auto" },
];

function thread(id: string, status: FlowThread["status"], updatedAt: string, owner = "a1"): FlowThread {
  return { id, channelId: "c1", ownerAgentId: owner, rootSessionId: `s_${id}`, title: `事项 ${id}`, brief: "", status, revision: 1, createdAt: updatedAt, updatedAt };
}

function seed(threads: FlowThread[], kind: "direct" | "container" = "direct") {
  useFlowStore.setState({ channels: { c1: {
    ...emptyChannelState("c1"),
    channel: { id: "c1", projectId: "p1", kind, name: "阿澈", memberCap: 5, charter: "主干迭代", headSeq: 1, createdAt: "" },
    members,
    people: Object.fromEntries(members.map((m) => [m.agentId, m])),
    threads: Object.fromEntries(threads.map((th) => [th.id, th])),
  } } });
}

function drawerProps(over: Partial<ThreadDrawerProps> = {}): ThreadDrawerProps {
  return {
    channelId: "c1",
    loadThread: vi.fn(async (id: string) => ({ thread: thread(id, "running", ""), activity: [] })),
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
  useFlowStore.getState().reset();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, locale: "zh" } }));
});

describe("group drawer", () => {
  it("shows each member's permission tier, with unrestricted as the default", () => {
    seed([thread("t1", "running", "2026-11-12T03:00:00.000Z")], "container");
    useFlowStore.getState().setDrawer({ open: true, tab: "members" });
    render(<ThreadDrawer {...drawerProps()} />);
    const che = screen.getByRole("button", { name: /阿澈/ });
    expect(che.textContent).toContain("无限制");
    expect(che.textContent).toContain("事项 t1");
    expect(screen.getByRole("button", { name: /老砚/ }).textContent).toContain("自动审查");
  });

  it("pauses an existing schedule and keeps the saved state when resuming fails", async () => {
    seed([]);
    const store = useFlowStore.getState();
    store.setDrawer({ open: true, tab: "members" });
    const task = { key: "k", until: "2026-12-04T01:00:00Z", threadIds: [], instruction: "汇总结算", repeat: "daily" as const };
    const source = { type: "live.schedules" as const, sourceChannelId: "c1", channelId: "c1", agentId: "a1", revision: 1, tasks: [task] };
    store.updateChannel("c1", s => applyLive(s, [source]));
    const save = vi.spyOn(flowApi, "setScheduleEnabled")
      .mockResolvedValueOnce({ ...source, revision: 2, tasks: [{ ...task, enabled: false }] })
      .mockRejectedValueOnce(new Error("连接中断"));
    try {
      render(<ThreadDrawer {...drawerProps()} />);
      const toggle = screen.getByRole("switch", { name: "汇总结算" });
      expect(toggle).toBeChecked();
      fireEvent.click(toggle);
      await waitFor(() => expect(toggle).not.toBeChecked());
      expect(save).toHaveBeenCalledWith("c1", "c1", "k", false);
      fireEvent.click(toggle);
      expect(await screen.findByRole("alert")).toHaveTextContent("连接中断");
      expect(toggle).not.toBeChecked();
    } finally {
      save.mockRestore();
    }
  });

  it("updates the open bot details when responsibilities, ownership and timers change", () => {
    seed([]);
    const store = useFlowStore.getState();
    store.setDrawer({ open: true, tab: "members" });
    render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.getByRole("heading", { name: "阿澈" })).toBeTruthy();
    const owned = { ...thread("t9", "waiting", "2026-12-03T10:00:00Z"), channelId: "internal" };
    const timer = { type: "live.schedules" as const, sourceChannelId: "internal", channelId: "c1", agentId: "a1", revision: 4,
      tasks: [{ key: "timer", threadIds: ["t9"], until: "2026-12-03T10:05:00Z", predicate: "检查交付", intervalSec: 300 }] };
    act(() => store.updateChannel("c1", (s) => applyLive({
      ...s, members: [{ ...members[0]!, role: "核验交付", model: "deepseek-flash" }],
    }, [{ type: "live.member-pool", channelId: "c1", threads: [owned], schedules: [timer] }])));
    expect(screen.getByText("核验交付")).toBeTruthy();
    expect(screen.getByText("deepseek-flash")).toBeTruthy();
    expect(screen.getByText("检查交付")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /事项 t9/ }));
    expect(useFlowStore.getState().drawer).toMatchObject({ tab: "threads", threadId: "t9" });
    fireEvent.click(screen.getByRole("tab", { name: "Bot 详情" }));
    act(() => store.updateChannel("c1", (s) => applyLive(s, [
      { type: "live.pool-item", channelId: "c1", threadId: "t9", thread: null },
      { ...timer, revision: 5, tasks: [] }, timer,
    ])));
    expect(screen.queryByText("检查交付")).toBeNull();
    expect(screen.queryByText("事项 t9")).toBeNull();
  });

  it("keeps contact and item tabs on a direct, without group settings chrome", () => {
    seed([thread("t1", "running", "2026-11-12T03:00:00.000Z")]);
    useFlowStore.getState().setDrawer({ open: true, tab: "settings" });
    const { container } = render(<ThreadDrawer {...drawerProps()} />);
    const tablist = screen.getByRole("tablist");
    const labels = [...tablist.querySelectorAll("[role='tab']")].map((tab) => tab.textContent ?? "");
    expect(labels.map((label) => label.replace(/[\s\d·]+/g, ""))).toEqual(["Bot详情", "事项"]);
    
    expect(tablist.querySelector("button:not([role='tab'])")).toBeNull();
    expect(tablist.closest(".flow-phead")).not.toBeNull();
    expect(container.querySelector(".flow-phead > .flow-pclose")).not.toBeNull();
  });

  it("groups threads by what they need from the user", () => {
    seed([thread("t1", "running", "2026-11-12T03:00:00.000Z"), thread("t2", "blocked", "2026-11-12T02:00:00.000Z")]);
    useFlowStore.getState().setDrawer({ open: true, tab: "threads" });
    const { container } = render(<ThreadDrawer {...drawerProps()} />);
    const heads = [...container.querySelectorAll(".flow-d-group .flow-d-h")].map((h) => h.textContent);
    expect(heads).toEqual(["等你处理 · 1", "进行中 · 1"]);
  });

  it("does not offer group charter settings on a direct, and refuses to store a hidden group room", () => {
    seed([]);
    useFlowStore.getState().setDrawer({ open: true, tab: "settings" });
    render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.queryByRole("button", { name: "保存" })).toBeNull();
    expect(screen.queryByPlaceholderText("这个群为什么存在、做到什么算完")).toBeNull();
    expect(screen.queryByRole("tab", { name: /设置/ })).toBeNull();
    useFlowStore.getState().setChannel("g-hidden", {
      ...emptyChannelState("g-hidden"),
      channel: { id: "g-hidden", projectId: "p1", kind: "group", name: "原群", memberCap: 5, headSeq: 3, createdAt: "" },
    });
    expect(useFlowStore.getState().channels["g-hidden"]).toBeUndefined();
  });

  it("does not offer to dissolve a group from a direct drawer", () => {
    seed([thread("t1", "running", "2026-11-12T03:00:00.000Z")]);
    useFlowStore.getState().setDrawer({ open: true, tab: "settings" });
    render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.queryByRole("button", { name: "解散群组" })).toBeNull();
    expect(screen.queryByText(/会先停掉它们/)).toBeNull();
  });

  it("cannot open group-dissolve chrome because hidden containers never enter the user store", () => {
    useFlowStore.getState().setChannel("c1", {
      ...emptyChannelState("c1"),
      channel: { id: "c1", projectId: "p1", kind: "container", name: "主线", memberCap: 5, headSeq: 1, createdAt: "" },
    });
    expect(useFlowStore.getState().channels["c1"]).toBeUndefined();
    useFlowStore.getState().setDrawer({ open: true, tab: "settings" });
    render(<ThreadDrawer {...drawerProps()} />);
    expect(screen.queryByRole("button", { name: "解散群组" })).toBeNull();
  });
});

describe("channel list running dot", () => {
  const row = (over: Record<string, unknown>) => ({
    channelId: "d1", projectId: "p1", name: "阿澈", kind: "direct" as const, headSeq: 3, lastPreview: "",
    lastAt: "2026-11-12T01:00:00.000Z", unread: 0, activeThreads: 0, ...over,
  });
  const dotted = (name: RegExp) => screen.getByRole("button", { name }).querySelector("[data-busy]");

  it("lights a direct chat's face for threads in flight or a member working on its own", () => {
    useFlowStore.getState().setSummaries([row({})]);
    render(<ChannelList onOpen={() => {}} />);
    expect(dotted(/阿澈/)).toBeNull();
    act(() => useFlowStore.getState().setSummaries([row({ activeThreads: 1, runningThreads: 1 })]));
    expect(dotted(/阿澈/)).not.toBeNull();
    act(() => useFlowStore.getState().setSummaries([row({ workingMembers: 1 })]));
    expect(dotted(/阿澈/)).not.toBeNull();
    act(() => useFlowStore.getState().setSummaries([row({ workingMembers: 0 })]));
    expect(dotted(/阿澈/)).toBeNull();
  });

  it("lights a direct chat's face while its member works without a thread", () => {
    useFlowStore.getState().setTab("direct");
    useFlowStore.getState().setSummaries([row({ channelId: "d1", name: "阿澈", kind: "direct", workingMembers: 1 })]);
    render(<ChannelList onOpen={() => {}} />);
    expect(dotted(/阿澈/)).not.toBeNull();
  });
});

describe("attention entry", () => {
  it("sums waiting threads across channels and opens the busiest one on its threads tab", () => {
    const onOpen = vi.fn();
    useFlowStore.getState().setSummaries([
      { channelId: "c2", projectId: "p1", name: "老砚", kind: "direct", headSeq: 3, lastPreview: "", lastAt: "2026-11-12T05:00:00.000Z", unread: 0, activeThreads: 1, waitingThreads: 2 },
    ]);
    render(<ChannelList onOpen={onOpen} />);
    fireEvent.click(screen.getByRole("button", { name: /需要你/ }));
    expect(onOpen).toHaveBeenCalledWith("c2");
    expect(useFlowStore.getState().drawer).toMatchObject({ open: true, tab: "threads", threadId: null });
  });

  it("keeps the entry out of the rail while nothing is waiting", () => {
    render(<ChannelList onOpen={() => {}} />);
    expect(screen.queryByRole("button", { name: /需要你/ })).toBeNull();
    
    useFlowStore.getState().setSummaries([
      { channelId: "c1", projectId: "p1", name: "主线", kind: "group", headSeq: 3, lastPreview: "", lastAt: "2026-11-12T01:00:00.000Z", unread: 4, activeThreads: 2, waitingThreads: 0 },
    ]);
    expect(screen.queryByRole("button", { name: /需要你/ })).toBeNull();
  });
});

describe("one member, everywhere", () => {
  it("lists every employee as a contact and opens a chat for one hired before contacts existed", () => {
    const onOpen = vi.fn();
    const onOpenContact = vi.fn();
    useFlowStore.getState().setSummaries([
      { channelId: "d1", projectId: "p1", name: "阿澈", kind: "direct", headSeq: 1, lastPreview: "好的", unread: 0, activeThreads: 0 },
    ]);
    useFlowStore.getState().setDirectory(directory);
    useFlowStore.getState().setTab("direct");
    render(<ChannelList onOpen={onOpen} onOpenContact={onOpenContact} />);
    fireEvent.click(screen.getByRole("button", { name: /阿澈/ }));
    expect(onOpen).toHaveBeenCalledWith("d1");
    expect(screen.getByRole("button", { name: /阿澈/ }).textContent).not.toContain("前端");
    fireEvent.click(screen.getByRole("button", { name: /老员工/ }));
    expect(onOpenContact).toHaveBeenCalledWith("old");
    expect(screen.getByRole("button", { name: /老员工/ }).textContent).not.toContain("后端");
  });

  it("offers a contact entry and no group-room entry", async () => {
    const onCreateContact = vi.fn();
    render(<ChannelList onOpen={() => {}} onCreateContact={onCreateContact} />);
    fireEvent.click(screen.getByRole("button", { name: "新建" }));
    expect(screen.queryByRole("menuitem", { name: /发起群聊/ })).toBeNull();
    fireEvent.click(await screen.findByRole("menuitem", { name: /新建联系人/ }));
    expect(onCreateContact).toHaveBeenCalled();
  });

  it("shows a direct chat's contact in the same member tab a group uses", () => {
    useFlowStore.getState().setChannel("d1", {
      ...emptyChannelState("d1"),
      channel: { id: "d1", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1, headSeq: 1, createdAt: "" },
      members: [members[0]!],
      people: { a1: members[0]! },
    });
    useFlowStore.getState().setDrawer({ open: true, tab: "members" });
    render(<ThreadDrawer {...drawerProps({ channelId: "d1" })} />);
    expect(screen.getByRole("tab", { name: /Bot 详情/ })).toBeTruthy();
    expect(screen.getByRole("heading", { name: "阿澈" })).toBeTruthy();
    
    expect(screen.queryByText("成员上限 · 1/1")).toBeNull();
    expect(screen.queryByRole("button", { name: /添加成员/ })).toBeNull();
  });

  it("seats only contacts not in the group yet", () => {
    seed([]);
    useFlowStore.getState().setDirectory(directory);
    render(<AddMemberDialog open channelId="c1" onClose={() => {}} onHire={() => {}} />);
    expect(screen.queryByRole("button", { name: /添加成员 · 阿澈/ })).toBeNull();
    expect(screen.getByRole("button", { name: /添加成员 · 老员工/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /新成员/ })).toBeTruthy();
  });
});
