import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  FLOW_BUILTIN_MEMBER_AGENT_ID,
  FLOW_BUILTIN_MEMBER_NAME,
  FLOW_THREAD_STATUSES,
  flowMemberMode,
  isCollaborationFlowChannelKind,
  isUserVisibleFlowChannelKind,
  type FlowCard,
  type FlowChannelKind,
  type FlowEvent,
  type FlowLiveEvent,
  type FlowThread,
} from "../../../../../packages/contracts/flow.js";
import {
  FlowChannelService,
  flowCardMetaKey,
  flowThreadMetaKey,
  FLOW_UNREAD_CAP,
} from "../channel-service.js";
import { FlowLedgerError, type FlowAppendSignal } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FLOW_BUILTIN_MEMBER_CONFIG } from "../member-builtin-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";

const PROJECT = "p1";
let ledger: MemoryFlowLedger;
let signals: FlowSignalBus;
let live: FlowLiveEvent[];
let service: FlowChannelService;
let appended: FlowAppendSignal[];

function thread(id: string, status: FlowThread["status"], updatedAt: string): FlowThread {
  return {
    id, channelId: "ch", projectId: PROJECT, ownerAgentId: "a1", rootSessionId: `s_${id}`, title: id, brief: "",
    status, revision: 1, createdAt: updatedAt, updatedAt,
  };
}

function eventsOf(events: readonly FlowEvent[], type: FlowEvent["type"]): FlowEvent[] {
  return events.filter((event) => event.type === type);
}

async function channel(id = "ch", kind: "container" | "direct" = "container") {
  return service.createChannel({
    projectId: PROJECT,
    kind,
    name: kind === "direct" ? "阿澈" : "容器",
    members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10 }],
  });
}

async function directChat() {
  return channel("ch", "direct");
}

beforeEach(() => {
  ledger = new MemoryFlowLedger();
  signals = new FlowSignalBus();
  live = [];
  appended = [];
  signals.onAppend((s) => appended.push(s));
  let n = 0;
  service = new FlowChannelService({ ledger, signals, liveValues: () => live, newChannelId: () => (n++ === 0 ? "ch" : `ch${n}`) });
});

describe("postMessage", () => {
  it("rejects a user message on an internal collaboration container", async () => {
    await channel();
    await expect(service.postMessage("ch", { clientMessageId: "c1", text: "你好" })).rejects.toThrow(/内部协作容器/);
  });

  it("appends once per clientMessageId, signals only new appends, and rejects a changed retry", async () => {
    await directChat();
    const first = await service.postMessage("ch", { clientMessageId: "c1", text: "你好" });
    expect(first).toEqual({ seq: 1, messageId: "m_c1", duplicate: false });
    expect(appended).toHaveLength(1);
    expect(appended[0]).toMatchObject({ channelId: "ch", projectId: PROJECT });
    const again = await service.postMessage("ch", { clientMessageId: "c1", text: "你好" });
    expect(again).toEqual({ seq: 1, messageId: "m_c1", duplicate: true });
    expect(appended).toHaveLength(1);
    await expect(service.postMessage("ch", { clientMessageId: "c1", text: "改了" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    const page = await ledger.read({ channelId: "ch" });
    expect(page.events).toHaveLength(1);
  });

  it("rejects blank text and an unknown replyToThreadId", async () => {
    await directChat();
    await expect(service.postMessage("ch", { clientMessageId: "c1", text: "  " })).rejects.toBeInstanceOf(FlowLedgerError);
    await expect(service.postMessage("ch", { clientMessageId: "c2", text: "x", replyToThreadId: "t9" })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});

describe("welcomeDirect", () => {
  it("posts one bot greeting on first open, even when opened concurrently", async () => {
    await service.createChannel({ projectId: PROJECT, kind: "direct", name: "阿澈", members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10 }] });
    await Promise.all([service.welcomeDirect("ch"), service.welcomeDirect("ch")]);
    await service.welcomeDirect("ch");
    const events = (await ledger.read({ channelId: "ch" })).events;
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { text: "你好，我是阿澈。有什么可以帮你？" } });
    expect(appended).toHaveLength(1);
  });

  it("leaves group chats and direct chats with existing messages alone", async () => {
    await channel();
    await service.welcomeDirect("ch");
    expect((await ledger.read({ channelId: "ch" })).events).toHaveLength(0);
    const direct = await service.createChannel({ projectId: PROJECT, kind: "direct", name: "阿澈", members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10 }] });
    await service.postMessage(direct.id, { clientMessageId: "first", text: "我先说" });
    await service.welcomeDirect(direct.id);
    expect((await ledger.read({ channelId: direct.id })).events).toHaveLength(1);
  });
});

describe("snapshot", () => {
  it("returns the last 50 events, open + 10 recent completed threads, referenced cards, live and readSeq", async () => {
    await directChat();
    for (let i = 0; i < 60; i++) await service.postMessage("ch", { clientMessageId: `c${i}`, text: `m${i}` });
    const card: FlowCard = { cardId: "k1", kind: "progress", revision: 2, state: "open", data: { title: "进度" } };
    await ledger.append("ch", [{ type: "card.posted", actor: { kind: "system" }, payload: { card: { ...card, revision: 1 } } }]);
    await ledger.putMeta("ch", flowCardMetaKey("k1"), card, 0);
    await ledger.putMeta("ch", flowCardMetaKey("unreferenced"), { ...card, cardId: "unreferenced" }, 0);
    await ledger.putMeta("ch", flowThreadMetaKey("open"), thread("open", "running", "2026-01-01"), 0);
    for (let i = 0; i < 12; i++)
      await ledger.putMeta("ch", flowThreadMetaKey(`done${i}`), thread(`done${i}`, "completed", `2026-02-${String(i + 1).padStart(2, "0")}`), 0);
    await service.markRead("ch", 40);
    live = [{ type: "live.card", channelId: "ch", cardId: "k1", percent: 40 }];

    const snap = await service.snapshot("ch");
    expect(snap.headSeq).toBe(61);
    expect(snap.events).toHaveLength(50);
    expect(snap.events[0].seq).toBe(12);
    expect(snap.events.at(-1)!.seq).toBe(61);
    expect(snap.members.map((m) => m.agentId)).toEqual(["a1"]);
    expect(snap.threads.map((t) => t.id)).toEqual(["open", ...Array.from({ length: 10 }, (_, i) => `done${11 - i}`)]);
    expect(snap.cards).toEqual([card]);
    expect(snap.live).toEqual(live);
    expect(snap.readSeq).toBe(40);
  });

  it("unwraps card records written by the thread repository", async () => {
    await directChat();
    const card: FlowCard = { cardId: "r1", kind: "result", revision: 2, state: "open", data: { title: "t", body: "**md**" } } as FlowCard;
    await ledger.append("ch", [{ type: "card.posted", actor: { kind: "system" }, payload: { card: { ...card, revision: 1 } } }]);
    await ledger.putMeta("ch", flowCardMetaKey("r1"), { card, publishedRevision: 2, actions: {} }, 0);

    expect((await service.snapshot("ch")).cards).toEqual([card]);
    expect(await service.card("ch", "r1")).toEqual(card);
  });
});

describe("history", () => {
  it("pages backwards with hasMore", async () => {
    await directChat();
    for (let i = 0; i < 5; i++) await service.postMessage("ch", { clientMessageId: `c${i}`, text: `m${i}` });
    const newest = await service.history("ch", { limit: 2 });
    expect(newest.events.map((e) => e.seq)).toEqual([4, 5]);
    expect(newest.hasMore).toBe(true);
    const older = await service.history("ch", { before: 2, limit: 2 });
    expect(older.events.map((e) => e.seq)).toEqual([1]);
    expect(older.hasMore).toBe(false);
  });
});

describe("read position and summaries", () => {
  it("never moves the read position backwards and clamps to headSeq", async () => {
    await directChat();
    await service.postMessage("ch", { clientMessageId: "c1", text: "a" });
    expect(await service.markRead("ch", 99)).toEqual({ readSeq: 1 });
    expect(await service.markRead("ch", 0)).toEqual({ readSeq: 1 });
  });

  it("counts unread agent/system messages and new cards after readSeq; user messages never count", async () => {
    await directChat();
    await service.postMessage("ch", { clientMessageId: "u1", text: "用户的话" });
    await ledger.append("ch", [
      { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "x1", text: "第一条回复" } },
      { type: "route.decided", actor: { kind: "system" }, payload: { messageIds: ["m_u1"], action: "new_thread", label: "阿澈 接手" } },
      { type: "card.posted", actor: { kind: "system" }, payload: { card: { cardId: "k", kind: "progress", revision: 1, state: "open", data: { title: "做页面" } } } },
    ]);
    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "running", "1"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t2"), thread("t2", "waiting", "1"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t3"), thread("t3", "completed", "1"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t4"), thread("t4", "failed", "1"), 0);

    let [summary] = await service.channelSummaries(PROJECT);
    expect(summary).toMatchObject({ channelId: "ch", headSeq: 4, lastPreview: "做页面", unread: 2, activeThreads: 2 });
    await service.markRead("ch", 2);
    [summary] = await service.channelSummaries(PROJECT);
    expect(summary.unread).toBe(1);
  });

  it("names who wrote the previewed line, and only when that event has an author", async () => {
    await directChat();
    await ledger.append("ch", [
      { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "x1", text: "接口联调好了" } },
    ]);
    expect(await service.summary("ch")).toMatchObject({ lastPreview: "接口联调好了", lastAuthor: "阿澈" });

    await service.postMessage("ch", { clientMessageId: "u1", text: "收到" });
    expect(await service.summary("ch")).toMatchObject({ lastPreview: "收到", lastAuthor: "我" });

    await ledger.append("ch", [
      { type: "card.posted", actor: { kind: "system" }, payload: { card: { cardId: "k", kind: "progress", revision: 1, state: "open", data: { title: "做页面" } } } },
    ]);
    const card = await service.summary("ch");
    expect(card.lastPreview).toBe("做页面");
    expect(card.lastAuthor).toBeUndefined();

    await ledger.append("ch", [
      { type: "message.posted", actor: { kind: "agent", agentId: "a9" }, payload: { messageId: "x2", text: "路过" } },
    ]);
    const gone = await service.summary("ch");
    expect(gone.lastPreview).toBe("路过");
    expect(gone.lastAuthor).toBeUndefined();
  });

  it("caps unread and reports a summary change on append and read", async () => {
    await directChat();
    const changes: string[] = [];
    service.onSummaryChange((c) => changes.push(`${c.projectId}/${c.channelId}`));
    const messages = Array.from({ length: FLOW_UNREAD_CAP + 5 }, (_, i) => ({
      type: "message.posted" as const, actor: { kind: "agent" as const, agentId: "a1" }, payload: { messageId: `x${i}`, text: "hi" },
    }));
    await ledger.append("ch", messages.slice(0, 99));
    expect((await service.summary("ch")).unread).toBe(99);
    await ledger.append("ch", messages.slice(99));
    expect((await service.summary("ch")).unread).toBe(100);
    await service.postMessage("ch", { clientMessageId: "c1", text: "a" });
    await service.markRead("ch", 3);
    expect(changes).toEqual([`${PROJECT}/ch`, `${PROJECT}/ch`]);
  });

  it("reports a summary change and counts working members when a member works without a thread", async () => {
    await directChat();
    const changes: string[] = [];
    service.onSummaryChange((c) => changes.push(`${c.projectId}/${c.channelId}`));
    expect((await service.summary("ch")).workingMembers).toBe(0);

    const work = { type: "live.work" as const, channelId: "ch", agentId: "a1", sessionId: "s1", status: "working" as const };
    live = [work];
    signals.emitLive(work);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(changes).toEqual([`${PROJECT}/ch`]);
    expect(await service.summary("ch")).toMatchObject({ activeThreads: 0, workingMembers: 1 });

    live = [{ ...work, status: "idle" as const }];
    expect((await service.summary("ch")).workingMembers).toBe(0);
  });
});

describe("members", () => {
  it("adds, edits and removes an employee on the ledger, idempotently", async () => {
    await channel();
    const config = {
      name: "老砚", role: "后端", hue: 168, model: "custom-api:1/deepseek-flash",
      instructions: "只改服务端", skillIds: ["s1"], mcpServerIds: ["m1"],
    };
    const added = await service.upsertMember("ch", "a2", config);
    expect(added).toMatchObject({ agentId: "a2", joinedSeq: 0, model: "custom-api:1/deepseek-flash" });
    
    const afterJoin = (await ledger.read({ channelId: "ch" })).events;
    expect(eventsOf(afterJoin, "member.joined")).toHaveLength(1);
    expect(eventsOf(afterJoin, "member.updated")).toHaveLength(0);

    
    const roster = await service.members("ch");
    await service.upsertMember("ch", "a2", config);
    const unchanged = (await ledger.read({ channelId: "ch" })).events;
    expect(unchanged).toHaveLength(afterJoin.length);
    expect(eventsOf(unchanged, "member.joined")).toHaveLength(1);
    expect(eventsOf(unchanged, "member.updated")).toHaveLength(0);
    expect(await service.members("ch")).toEqual(roster);

    
    
    const edited = await service.upsertMember("ch", "a2", { name: "老砚", role: "架构", hue: 168, model: "custom-api:1/glm-5.3" });
    expect(edited).toMatchObject({ agentId: "a2", role: "架构", model: "custom-api:1/glm-5.3" });
    expect(edited.instructions).toBeUndefined();
    const afterEdit = (await ledger.read({ channelId: "ch" })).events;
    expect(afterEdit).toHaveLength(unchanged.length + 1);
    expect(eventsOf(afterEdit, "member.joined")).toHaveLength(1);
    expect(eventsOf(afterEdit, "member.updated")).toHaveLength(1);
    expect((await service.members("ch")).find((m) => m.agentId === "a2"))
      .toMatchObject({ role: "架构", model: "custom-api:1/glm-5.3" });
    expect((await service.members("ch")).find((m) => m.agentId === "a2")?.instructions).toBeUndefined();

    
    
    await service.upsertMember("ch", "a2", config);
    const afterRevert = (await ledger.read({ channelId: "ch" })).events;
    expect(eventsOf(afterRevert, "member.joined")).toHaveLength(1);
    expect(eventsOf(afterRevert, "member.updated")).toHaveLength(2);
    expect((await service.members("ch")).find((m) => m.agentId === "a2"))
      .toMatchObject({ role: "后端", instructions: "只改服务端" });

    await service.removeMember("ch", "a2");
    expect(await service.members("ch")).toEqual([expect.objectContaining({ agentId: "a1" })]);
  });

  it("refuses to remove an employee with work in flight and blocks over memberCap", async () => {
    await channel();
    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "running", "2026-01-01T00:00:00.000Z"), 0);
    await ledger.append("ch", [{ type: "thread.created", actor: { kind: "system" }, payload: { thread: thread("t1", "running", "2026-01-01T00:00:00.000Z") } }]);
    await expect(service.removeMember("ch", "a1")).rejects.toThrow(/进行中/);
    await service.patchChannel("ch", { memberCap: 1 });
    await expect(service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 1 })).rejects.toThrow(/已满/);
    await expect(service.upsertMember("ch", "bad id", { name: "x", role: "y", hue: 1 })).rejects.toBeInstanceOf(FlowLedgerError);
  });
});

describe("group management", () => {
  it("stores every employee unrestricted unless set to auto, and rejects other tiers", async () => {
    await channel();
    expect((await service.members("ch"))[0].permissionTier).toBe("unrestricted");
    const auto = await service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 168, permissionTier: "auto" });
    expect(auto.permissionTier).toBe("auto");
    const back = await service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 168 });
    expect(back.permissionTier).toBe("unrestricted");
    await expect(service.upsertMember("ch", "a3", { name: "x", role: "y", hue: 1, permissionTier: "root" as never }))
      .rejects.toThrow(/权限/);
  });

  it("stores a member avatar shape and rejects an unknown one", async () => {
    await channel();
    const saved = await service.upsertMember("ch", "a2", { name: "超哥", role: "产品", hue: 168, shape: "clover" });
    expect(saved.shape).toBe("clover");
    expect((await service.members("ch")).find((m) => m.agentId === "a2")?.shape).toBe("clover");
    await expect(service.upsertMember("ch", "a3", { name: "x", role: "y", hue: 1, shape: "star" as never }))
      .rejects.toThrow(/形状/);
  });

  it("allows an empty intro and rejects one that is too long", async () => {
    await channel();
    const saved = await service.upsertMember("ch", "a2", { name: "小白", role: "", hue: 210 });
    expect(saved.role).toBe("");
    expect((await service.members("ch")).find((m) => m.agentId === "a2")?.role).toBe("");
    await expect(service.upsertMember("ch", "a3", { name: "x", role: "字".repeat(33), hue: 1 }))
      .rejects.toThrow(/简介太长/);
  });

  it("sets, keeps and clears the charter", async () => {
    const created = await service.createChannel({ projectId: PROJECT, kind: "container", name: "群", charter: "  主干迭代  " });
    expect(created.charter).toBe("主干迭代");
    expect((await service.patchChannel(created.id, { memberCap: 6 })).charter).toBe("主干迭代");
    expect((await service.patchChannel(created.id, { charter: "只修 bug" })).charter).toBe("只修 bug");
    expect((await service.patchChannel(created.id, { charter: "" })).charter).toBeUndefined();
    await expect(service.patchChannel(created.id, { charter: "x".repeat(2_001) })).rejects.toThrow(/宗旨/);
  });

  it("drops the group from the list and tells observers when it is dissolved", async () => {
    await channel();
    const changes: string[] = [];
    service.onSummaryChange((c) => changes.push(c.channelId));

    expect(await service.deleteChannel("ch")).toEqual({ removed: "ch" });

    
    expect(changes).toEqual([]);
    expect(await service.listChannels(PROJECT)).toEqual([]);
    await expect(ledger.getChannel("ch")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("deletes a direct chat only together with its contact", async () => {
    const created = await service.createChannel({
      projectId: PROJECT,
      kind: "direct",
      name: "阿澈",
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10 }],
    });
    await expect(service.deleteChannel(created.id)).rejects.toThrow(/请删除这位成员/);
    expect((await ledger.getChannel(created.id)).kind).toBe("direct");
    await service.removeMember(created.id, "a1");
    expect(await service.deleteChannel(created.id)).toEqual({ removed: created.id });
  });

  it("keeps the group while a thread is still in progress, and dissolves once it ends", async () => {
    await channel();
    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "running", "2026-01-01T00:00:00.000Z"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t2"), thread("t2", "waiting", "2026-01-01T00:00:00.000Z"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t3"), thread("t3", "completed", "2026-01-01T00:00:00.000Z"), 0);

    await expect(service.deleteChannel("ch")).rejects.toThrow(/2 件事项在办/);
    expect(await service.channel("ch")).toMatchObject({ id: "ch" });

    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "stopped", "2026-01-02T00:00:00.000Z"), 1);
    await ledger.putMeta("ch", flowThreadMetaKey("t2"), thread("t2", "failed", "2026-01-02T00:00:00.000Z"), 1);
    expect(await service.deleteChannel("ch")).toEqual({ removed: "ch" });
  });

  it("dissolves on demand even while threads are still in flight", async () => {
    await channel();
    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "running", "2026-01-01T00:00:00.000Z"), 0);

    
    expect(await service.deleteChannel("ch", { force: true })).toEqual({ removed: "ch" });
    await expect(ledger.getChannel("ch")).rejects.toMatchObject({ code: "NOT_FOUND" });
  });

  it("counts threads waiting on the user in the summary", async () => {
    await channel();
    await ledger.putMeta("ch", flowThreadMetaKey("t1"), thread("t1", "waiting", "2026-01-01T00:00:00.000Z"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t2"), thread("t2", "blocked", "2026-01-01T00:00:00.000Z"), 0);
    await ledger.putMeta("ch", flowThreadMetaKey("t3"), thread("t3", "running", "2026-01-01T00:00:00.000Z"), 0);
    expect(await service.summary("ch")).toMatchObject({ activeThreads: 3, waitingThreads: 2 });
  });

  it("classifies every contract status with the shared 在办 / 等你处理 definition", async () => {
    
    const EXPECTED: Record<FlowThread["status"], [active: number, waiting: number]> = {
      running: [1, 0],
      queued: [1, 0],
      waiting: [1, 1],
      blocked: [1, 1],
      paused: [1, 0],
      completed: [0, 0],
      failed: [0, 0],
      stopped: [0, 0],
    };
    for (const status of FLOW_THREAD_STATUSES) {
      const created = await channel();
      await ledger.putMeta(created.id, flowThreadMetaKey("t1"), thread("t1", status, "2026-01-01T00:00:00.000Z"), 0);
      const summary = await service.summary(created.id);
      const [activeThreads, waitingThreads] = EXPECTED[status];
      expect({ status, activeThreads: summary.activeThreads, waitingThreads: summary.waitingThreads }).toEqual({
        status,
        activeThreads,
        waitingThreads,
      });
      
      expect({ status, runningThreads: summary.runningThreads }).toEqual({
        status,
        runningThreads: status === "running" ? 1 : 0,
      });
    }
  });
});

describe("member mode and the builtin member", () => {
  it("stores the work mode auto|goal|super and rejects anything else", async () => {
    await channel();
    for (const mode of ["auto", "goal", "super"] as const) {
      const saved = await service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 168, mode });
      expect(saved.mode).toBe(mode);
      expect((await service.members("ch")).find((m) => m.agentId === "a2")?.mode).toBe(mode);
    }
    
    const cleared = await service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 168 });
    expect(cleared.mode).toBeUndefined();
    expect(flowMemberMode(cleared)).toBe("auto");

    await expect(service.upsertMember("ch", "a3", { name: "x", role: "y", hue: 1, mode: "chat" as never }))
      .rejects.toThrow("工作模式只能是 auto、goal 或 super。");
    await expect(
      service.createChannel({
        projectId: PROJECT, kind: "container", name: "群二",
        members: [{ agentId: "a9", name: "x", role: "y", hue: 1, mode: "root" as never }],
      }),
    ).rejects.toThrow("工作模式只能是 auto、goal 或 super。");
  });

  it("takes the builtin mark from the server only, and allows removing that member", async () => {
    await channel();
    const direct = await service.createChannel({
      projectId: PROJECT, kind: "direct", name: FLOW_BUILTIN_MEMBER_NAME, memberCap: 1,
      members: [{ agentId: FLOW_BUILTIN_MEMBER_AGENT_ID, ...FLOW_BUILTIN_MEMBER_CONFIG }],
    });
    expect((await service.members(direct.id))[0]).toMatchObject({ builtin: true, mode: "auto", permissionTier: "unrestricted" });

    
    const renamed = await service.upsertMember(direct.id, FLOW_BUILTIN_MEMBER_AGENT_ID, {
      name: "小云", role: "统筹", hue: 205, permissionTier: "unrestricted", mode: "auto",
    });
    expect(renamed).toMatchObject({ name: "小云", builtin: true, mode: "auto" });

    await service.removeMember(direct.id, FLOW_BUILTIN_MEMBER_AGENT_ID);
    expect(await service.members(direct.id)).toHaveLength(0);

    
    const plain = await service.upsertMember("ch", "a2", { name: "老砚", role: "后端", hue: 168, builtin: true });
    expect(plain.builtin).toBeUndefined();
  });
});

describe("message options", () => {
  it("carries composer options on the message and hashes them", async () => {
    await directChat();
    await service.postMessage("ch", { clientMessageId: "c1", text: "看看", options: { mentionAgentIds: ["a1"], skillIds: ["s1"] } });
    const event = (await ledger.read({ channelId: "ch" })).events.find((e) => e.type === "message.posted");
    expect(event?.payload).toMatchObject({ options: { mentionAgentIds: ["a1"], skillIds: ["s1"] } });
    
    await expect(service.postMessage("ch", { clientMessageId: "c1", text: "看看", options: { skillIds: ["s2"] } }))
      .rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
  });

  it("rejects a mention outside the channel", async () => {
    await directChat();
    await expect(service.postMessage("ch", { clientMessageId: "c1", text: "看看", options: { mentionAgentIds: ["ghost"] } }))
      .rejects.toThrow(/不在群里/);
  });
});

describe("clearHistory", () => {
  const MEMBER = { agentId: "a1", name: "阿澈", role: "前端", hue: 10 };
  const DIGEST = {
    version: 1 as const,
    throughSeq: 5,
    text: "已定的事：\n- 登录页走新的鉴权",
    items: { decisions: ["登录页走新的鉴权"], conventions: [], openQuestions: [], context: [] },
    source: "model" as const,
    at: "2026-01-01T00:00:00.000Z",
  };

  function withMemory(forgotten: string[][], forget: () => Promise<void> = async () => {}) {
    return new FlowChannelService({
      ledger,
      signals,
      newChannelId: () => "d",
      forgetMemberMemory: async (channelId, agentId) => {
        forgotten.push([channelId, agentId]);
        await forget();
      },
    });
  }

  async function direct(svc: FlowChannelService) {
    return svc.createChannel({ projectId: PROJECT, kind: "direct", name: "阿澈", members: [MEMBER] });
  }

  it("clears the messages, keeps the contact, and never reuses a seq", async () => {
    const forgotten: string[][] = [];
    const svc = withMemory(forgotten);
    await direct(svc);
    await svc.postMessage("d", { clientMessageId: "c1", text: "这一句会被清掉" });

    expect(await svc.clearHistory("d")).toEqual({ headSeq: 2, floorSeq: 3 });

    
    expect((await svc.snapshot("d")).events).toEqual([]);
    expect((await svc.history("d", {})).events).toEqual([]);
    
    expect(await svc.members("d")).toHaveLength(1);
    expect((await svc.channel("d")).kind).toBe("direct");
    
    expect(forgotten).toEqual([["d", "a1"]]);

    
    expect(await svc.summary("d")).toMatchObject({ lastPreview: "", unread: 0 });
    expect((await svc.summary("d")).lastAt).toBeUndefined();

    
    const next = await svc.postMessage("d", { clientMessageId: "c2", text: "重新开始" });
    expect(next.seq).toBe(3);
    expect((await svc.snapshot("d")).events.map((event) => event.seq)).toEqual([3]);
  });

  it("empties the channel digest so the next turn cannot quote it", async () => {
    const svc = withMemory([]);
    await direct(svc);
    await ledger.putMeta("d", "summary", DIGEST, 0);

    await svc.clearHistory("d");

    const cleared = await ledger.getMeta<Record<string, unknown>>("d", "summary");
    expect(cleared?.value).toMatchObject({ throughSeq: 0, text: "" });
    expect(JSON.stringify(cleared?.value)).not.toContain("鉴权");
  });

  it("refuses a group chat with a readable reason and changes nothing", async () => {
    await channel();

    await expect(service.clearHistory("ch")).rejects.toThrow(/只有单聊/);
    expect((await ledger.read({ channelId: "ch" })).events).toHaveLength(0);
  });

  it("refuses while an item is still in flight", async () => {
    const forgotten: string[][] = [];
    const svc = withMemory(forgotten);
    await direct(svc);
    await svc.postMessage("d", { clientMessageId: "c1", text: "还在办" });
    await ledger.putMeta("d", flowThreadMetaKey("t1"), thread("t1", "running", "2026-01-01T00:00:00.000Z"), 0);

    await expect(svc.clearHistory("d")).rejects.toThrow(/1 件事项在办/);
    expect((await ledger.read({ channelId: "d" })).events).toHaveLength(1);
    
    expect(forgotten).toEqual([]);

    
    await ledger.putMeta("d", flowThreadMetaKey("t1"), thread("t1", "completed", "2026-01-02T00:00:00.000Z"), 1);
    expect(await svc.clearHistory("d")).toEqual({ headSeq: 2, floorSeq: 3 });
  });

  it("keeps the messages when the bot memory cannot be cleared first", async () => {
    const svc = withMemory([], async () => {
      throw new Error("session store unavailable");
    });
    await direct(svc);
    await svc.postMessage("d", { clientMessageId: "c1", text: "先别清" });
    await ledger.putMeta("d", "summary", DIGEST, 0);
    const before = await ledger.read({ channelId: "d" });

    
    await expect(svc.clearHistory("d")).rejects.toThrow(/bot 的记忆没能失效.*session store unavailable/);

    
    const after = await ledger.read({ channelId: "d" });
    expect(after.headSeq).toBe(before.headSeq);
    expect(after.floorSeq).toBe(before.floorSeq);
    expect(after.events).toHaveLength(1);
    expect((await ledger.getMeta<{ throughSeq: number }>("d", "summary"))?.value.throughSeq).toBe(5);
  });

  it("refuses when the digest cannot be cleared, keeps the messages, and a retry finishes the job", async () => {
    const forgotten: string[][] = [];
    const svc = withMemory(forgotten);
    await direct(svc);
    await svc.postMessage("d", { clientMessageId: "c1", text: "先清一半就会丢" });
    await ledger.putMeta("d", "summary", DIGEST, 0);
    const before = await ledger.read({ channelId: "d" });

    
    const putMeta = vi.spyOn(ledger, "putMeta").mockRejectedValue(new Error("纪要库连不上"));
    await expect(svc.clearHistory("d")).rejects.toThrow(/纪要没能清掉.*纪要库连不上/);
    expect(putMeta.mock.calls.map(([, key]) => key)).toEqual(["summary"]);
    putMeta.mockRestore();

    
    expect(forgotten).toEqual([["d", "a1"]]);

    
    const after = await ledger.read({ channelId: "d" });
    expect(after.events.map((event) => event.seq)).toEqual([1]);
    expect(after.events).toHaveLength(before.events.length);
    expect(after.headSeq).toBe(before.headSeq);
    expect(after.floorSeq).toBe(before.floorSeq);
    expect(after.floorSeq).toBe(1);
    expect((await ledger.getMeta<{ throughSeq: number }>("d", "summary"))?.value.throughSeq).toBe(5);

    
    expect(await svc.clearHistory("d")).toEqual({ headSeq: 2, floorSeq: 3 });
    expect((await ledger.read({ channelId: "d" })).events).toEqual([]);
    expect((await ledger.getMeta<{ throughSeq: number }>("d", "summary"))?.value.throughSeq).toBe(0);
  });

  it("does not greet a cleared direct chat again", async () => {
    const svc = withMemory([]);
    await direct(svc);
    await svc.postMessage("d", { clientMessageId: "c1", text: "你好" });
    await svc.clearHistory("d");

    await svc.welcomeDirect("d");

    
    expect((await ledger.read({ channelId: "d" })).events).toEqual([]);
  });
});

describe("channel kind: write container, read stored group", () => {
  it("writes a new internal container as container, also when the wire request still says group", async () => {
    const fresh = await service.createChannel({ projectId: PROJECT, kind: "container", name: "新容器" });
    expect(fresh.kind).toBe("container");
    
    const legacyRequest = await service.createChannel({ projectId: PROJECT, kind: "group" as unknown as FlowChannelKind, name: "旧写法" });
    expect(legacyRequest.kind).toBe("container");
    expect((await ledger.getChannel(legacyRequest.id)).kind).toBe("container");
    expect((await ledger.listChannels()).some((channel) => channel.kind === "group")).toBe(false);
  });

  it("reads a stored group channel back unchanged: still a collaboration container, still hidden", async () => {
    await ledger.createChannel({
      channel: { id: "legacy_g", projectId: PROJECT, kind: "group" as unknown as FlowChannelKind, name: "存量群", memberCap: 4 },
      members: [{ agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 }],
    });
    const stored = await service.channel("legacy_g");
    expect(stored.kind).toBe("group");
    expect(isCollaborationFlowChannelKind(stored.kind)).toBe(true);
    expect(isUserVisibleFlowChannelKind(stored.kind)).toBe(false);
    await expect(service.postMessage("legacy_g", { clientMessageId: "c1", text: "你好" })).rejects.toThrow(/内部协作容器/);
    expect((await service.channelSummaries(PROJECT)).some((summary) => summary.channelId === "legacy_g")).toBe(false);
    
    await service.deleteChannel("legacy_g");
    await expect(ledger.getChannel("legacy_g")).rejects.toBeInstanceOf(FlowLedgerError);
  });

  it("treats only direct as user-visible and both container spellings as collaboration", () => {
    expect(isCollaborationFlowChannelKind("container")).toBe(true);
    expect(isCollaborationFlowChannelKind("group")).toBe(true);
    expect(isCollaborationFlowChannelKind("direct")).toBe(false);
    expect(isUserVisibleFlowChannelKind("direct")).toBe(true);
    expect(isUserVisibleFlowChannelKind("container")).toBe(false);
    expect(isUserVisibleFlowChannelKind("group")).toBe(false);
  });
});
