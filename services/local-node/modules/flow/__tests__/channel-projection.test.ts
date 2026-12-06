import { describe, expect, it } from "vitest";
import type { FlowCard, FlowChannelKind, FlowEvent, FlowHandoff, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import {
  FlowChannelService,
  classifyContainerEventForUser,
  flowThreadMetaKey,
  flowCardMetaKey,
} from "../channel-service.js";
import { FlowSignalBus } from "../flow-signals.js";
import { memberBoardKey } from "../member-board-repository.js";
import { MemoryFlowLedger } from "../memory-ledger.js";

const PROJECT = "p1";
const A: FlowMember = { agentId: "a1", name: "阿澈", role: "前端", hue: 10, joinedSeq: 0 };
const B: FlowMember = { agentId: "a2", name: "老砚", role: "后端", hue: 200, joinedSeq: 1 };

function thread(over: Partial<FlowThread> & Pick<FlowThread, "id" | "status" | "ownerAgentId">): FlowThread {
  return {
    channelId: "g1",
    projectId: PROJECT,
    rootSessionId: `s_${over.id}`,
    title: over.id,
    brief: "",
    revision: 1,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    ...over,
  };
}






function handoffCard(cardId: string, state: FlowHandoff["state"], threadId: string): FlowCard {
  return {
    cardId,
    kind: "handoff",
    threadId,
    revision: 1,
    state: state === "offered" ? "open" : "resolved",
    ...(state !== "offered" ? { resolution: state } : {}),
    data: {
      title: "登录白屏",
      from: "a1",
      to: "a2",
      reason: "换人接手",
      summary: "白屏已复现，交给你继续",
      state,
      auto: false,
      handoffId: `ho_${cardId}`,
    },
  };
}

async function boot() {
  const ledger = new MemoryFlowLedger();
  const service = new FlowChannelService({
    ledger,
    signals: new FlowSignalBus(),
    liveValues: () => [],
    newChannelId: () => "unused",
  });
  await ledger.createChannel({
    
    channel: { id: "g1", projectId: PROJECT, kind: "group" as unknown as FlowChannelKind, name: "原群", memberCap: 8 },
    members: [A, B],
  });
  return { ledger, service };
}

async function seedStockGroup(ledger: MemoryFlowLedger, withDirect = true): Promise<void> {
  if (withDirect) {
    await ledger.createChannel({
      channel: { id: "d_a1", projectId: PROJECT, kind: "direct", name: "阿澈", memberCap: 1 },
      members: [A],
    });
  }
  await ledger.putMeta("g1", flowThreadMetaKey("th1"), thread({ id: "th1", status: "waiting", ownerAgentId: "a1", title: "登录白屏" }), 0);
  const card = {
    cardId: "card-item",
    kind: "progress" as const,
    threadId: "th1",
    revision: 1,
    state: "open" as const,
    data: { title: "登录白屏", status: "waiting", ownerAgentId: "a1" },
  };
  const accepted = handoffCard("card-handoff-done", "accepted", "th1");
  const offered = handoffCard("card-handoff-open", "offered", "th1");
  await ledger.putMeta("g1", flowCardMetaKey(card.cardId), card, 0);
  await ledger.putMeta("g1", flowCardMetaKey(accepted.cardId), accepted, 0);
  await ledger.putMeta("g1", flowCardMetaKey(offered.cardId), offered, 0);
  await ledger.append("g1", [
    { type: "message.posted", actor: { kind: "user" }, payload: { messageId: "u-broadcast", text: "大家看一下排期" } },
    { type: "message.posted", actor: { kind: "user" }, payload: { messageId: "u-item", text: "登录还是白屏", threadId: "th1" } },
    { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "m-result", text: "我先复现了白屏", threadId: "th1" } },
    { type: "card.posted", actor: { kind: "system" }, payload: { card } },
    { type: "card.posted", actor: { kind: "system" }, payload: { card: accepted } },
    { type: "card.posted", actor: { kind: "system" }, payload: { card: offered } },
    {
      type: "message.posted",
      actor: { kind: "agent", agentId: "a1" },
      payload: { messageId: "m-peer", text: "按钮对齐了吗", hop: 1, peer: { kind: "request", correlationId: "c1", to: "a2" } },
      idempotencyKey: "peer:m-peer",
    },
    { type: "message.posted", actor: { kind: "system" }, payload: { messageId: "m-system", text: "无法归类的系统行" } },
  ]);
}

describe("stock group projection", () => {
  it("projects only the contact's registered timers and owned collaborative items", async () => {
    const { ledger, service } = await boot();
    await seedStockGroup(ledger);
    const wait = { key: "inspection", until: "2026-12-03T10:00:00Z", threadIds: ["th1"], evidenceKey: "private" };
    await ledger.putMeta("g1", memberBoardKey(A.agentId), { waits: [wait] }, 0);
    await ledger.putMeta("d_a1", memberBoardKey(A.agentId), { waits: [{ ...wait, key: "reminder" }] }, 0);
    await ledger.putMeta("g1", memberBoardKey(B.agentId), { waits: [{ ...wait, key: "other" }] }, 0);

    const pool = await service.memberPool("d_a1", A);
    expect(pool.threads.map((t) => t.id)).toEqual(["th1"]);
    expect(pool.schedules.map((s) => [s.sourceChannelId, s.tasks[0]?.key])).toEqual([
      ["d_a1", "reminder"], ["g1", "inspection"],
    ]);
    expect(pool.schedules[0]?.tasks[0]).not.toHaveProperty("evidenceKey");
  });

  it("classifies speaker, item, peer and unclassifiable rows as the design requires", () => {
    expect(classifyContainerEventForUser({
      type: "message.posted", actor: { kind: "user" }, payload: { text: "hi" },
    } as FlowEvent).kind).toBe("broadcast");
    expect(classifyContainerEventForUser({
      type: "message.posted", actor: { kind: "user" }, payload: { text: "hi", threadId: "th1" },
    } as FlowEvent)).toEqual({ kind: "thread", threadId: "th1" });
    expect(classifyContainerEventForUser({
      type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { text: "结果" },
    } as FlowEvent)).toEqual({ kind: "direct", agentId: "a1" });
    expect(classifyContainerEventForUser({
      type: "message.posted",
      actor: { kind: "agent", agentId: "a1" },
      payload: { text: "问一句", peer: { kind: "request", correlationId: "c1", to: "a2" } },
    } as FlowEvent).kind).toBe("audit");
    expect(classifyContainerEventForUser({
      type: "message.posted", actor: { kind: "system" }, payload: { text: "系统行" },
    } as FlowEvent).kind).toBe("audit");
    expect(classifyContainerEventForUser({
      type: "card.posted",
      actor: { kind: "system" },
      payload: { card: handoffCard("h", "offered", "th1") },
    } as FlowEvent).kind).toBe("audit");
    expect(classifyContainerEventForUser({
      type: "card.posted",
      actor: { kind: "system" },
      payload: { card: handoffCard("h", "accepted", "th1") },
    } as FlowEvent)).toEqual({ kind: "thread", threadId: "th1" });
    expect(classifyContainerEventForUser({
      type: "message.posted",
      actor: { kind: "system" },
      payload: {
        messageId: "m-esc",
        text: "同一个问题已经来回 3 次，需要你决定",
        ask: [{ id: "decision", label: "同一个问题已经来回 3 次，需要你决定", type: "textarea", required: true }],
        fromAgentId: "a1",
      },
    } as FlowEvent)).toEqual({ kind: "direct", agentId: "a1" });
    expect(classifyContainerEventForUser({
      type: "message.posted",
      actor: { kind: "system" },
      payload: {
        messageId: "m-esc-th",
        text: "要怎么继续？",
        ask: [{ id: "decision", label: "要怎么继续？", type: "textarea", required: true }],
        threadId: "th1",
        fromAgentId: "a1",
      },
    } as FlowEvent)).toEqual({ kind: "thread", threadId: "th1" });
    expect(classifyContainerEventForUser({
      type: "message.posted",
      actor: { kind: "agent", agentId: "a1" },
      payload: {
        messageId: "m-peer-ask",
        text: "按钮对齐了吗",
        ask: [{ id: "decision", label: "按钮对齐了吗", type: "textarea", required: true }],
        peer: { kind: "request", correlationId: "c1", to: "a2" },
      },
    } as FlowEvent).kind).toBe("audit");
  });

  it("keeps the container off the sidebar, projects user-visible rows, and still surfaces a waiting item", async () => {
    const { ledger, service } = await boot();
    await seedStockGroup(ledger, true);

    const hidden = await service.snapshot("g1");
    expect(hidden.events).toEqual([]);
    expect(hidden.projectedEvents ?? []).toEqual([]);
    expect((await service.history("g1", {})).events).toEqual([]);
    expect((await service.readAfter("g1", 0, 50)).events).toEqual([]);

    const summaries = await service.channelSummaries(PROJECT);
    expect(summaries.map((item) => item.channelId)).toEqual(["d_a1"]);
    expect(summaries[0]?.waitingThreads).toBe(1);
    expect(summaries[0]?.activeThreads).toBe(1);

    const snap = await service.snapshot("d_a1");
    const texts = (snap.projectedEvents ?? []).map((event) => {
      if (event.type === "message.posted") return event.payload.text;
      if (event.type === "card.posted") return event.payload.card.cardId;
      return event.type;
    });
    expect(texts).toEqual(expect.arrayContaining(["大家看一下排期", "登录还是白屏", "我先复现了白屏", "card-item", "card-handoff-done"]));
    expect(texts).not.toEqual(expect.arrayContaining(["按钮对齐了吗", "无法归类的系统行", "card-handoff-open"]));
    expect(snap.events).toEqual([]);
    expect(snap.threads.some((item) => item.id === "th1" && item.status === "waiting" && item.ownerAgentId === "a1")).toBe(true);
    expect(snap.cards.some((card) => card.cardId === "card-item")).toBe(true);
    expect(snap.cards.some((card) => card.cardId === "card-handoff-done")).toBe(true);
    expect(snap.cards.some((card) => card.cardId === "card-handoff-open")).toBe(false);
  });

  it("ensures the owner's direct so a waiting thread that only lives on the container still reaches 需要你", async () => {
    const { ledger, service } = await boot();
    await seedStockGroup(ledger, false);
    const summaries = await service.channelSummaries(PROJECT);
    expect(summaries.some((item) => item.kind === "group")).toBe(false);
    expect(summaries).toHaveLength(1);
    expect(summaries[0]?.kind).toBe("direct");
    expect(summaries[0]?.waitingThreads).toBe(1);
    expect(summaries[0]?.channelId).toMatch(/^flw_dm_/);
    const snap = await service.snapshot(summaries[0]!.channelId);
    expect(snap.threads.some((item) => item.id === "th1" && item.status === "waiting")).toBe(true);
  });
});

describe("escalate-to-user projection (§2.4)", () => {
  const ask = [{ id: "decision", label: "同一个问题已经来回 3 次，需要你决定", type: "textarea" as const, required: true }];

  it("projects a peer hop/round escalate onto the from-member DM and bumps 需要你", async () => {
    const { ledger, service } = await boot();
    await ledger.createChannel({
      channel: { id: "d_a1", projectId: PROJECT, kind: "direct", name: "阿澈", memberCap: 1 },
      members: [A],
    });
    await ledger.append("g1", [
      {
        type: "message.posted",
        actor: { kind: "agent", agentId: "a1" },
        payload: {
          messageId: "m-peer",
          text: "按钮对齐了吗",
          hop: 1,
          peer: { kind: "request", correlationId: "c1", to: "a2" },
        },
        idempotencyKey: "peer:m-peer",
      },
      {
        type: "message.posted",
        actor: { kind: "system" },
        payload: {
          messageId: "m-esc-peer",
          text: "同一个问题已经来回 3 次，需要你决定",
          ask,
          fromAgentId: "a1",
        },
        idempotencyKey: "sys:peer-escalate:c1:3",
      },
    ]);

    const summaries = await service.channelSummaries(PROJECT);
    expect(summaries.map((item) => item.channelId)).toEqual(["d_a1"]);
    expect(summaries[0]?.waitingThreads).toBe(1);

    const snap = await service.snapshot("d_a1");
    const texts = (snap.projectedEvents ?? [])
      .filter((event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted")
      .map((event) => event.payload.text);
    expect(texts).toContain("同一个问题已经来回 3 次，需要你决定");
    expect(texts.some((text) => text.includes("按钮对齐了吗"))).toBe(false);
    expect((snap.projectedEvents ?? []).some((event) => event.type === "message.posted" && event.payload.peer)).toBe(false);
    const askLabels = (snap.projectedEvents ?? [])
      .filter((event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted")
      .flatMap((event) => (event.payload.ask ?? []).map((question) => question.label));
    expect(askLabels.every((label) => !label.includes("按钮对齐了吗"))).toBe(true);
  });

  it("projects a handoff escalate with threadId onto the item and bumps 需要你", async () => {
    const { ledger, service } = await boot();
    await ledger.createChannel({
      channel: { id: "d_a1", projectId: PROJECT, kind: "direct", name: "阿澈", memberCap: 1 },
      members: [A],
    });
    await ledger.putMeta("g1", flowThreadMetaKey("th1"), thread({ id: "th1", status: "running", ownerAgentId: "a1", title: "登录白屏" }), 0);
    await ledger.append("g1", [
      {
        type: "message.posted",
        actor: { kind: "system" },
        payload: {
          messageId: "m-esc-th",
          text: "事项「登录白屏」已经换了 5 次会话，要怎么继续？",
          ask: [{ id: "decision", label: "事项「登录白屏」已经换了 5 次会话，要怎么继续？", type: "textarea", required: true }],
          threadId: "th1",
          fromAgentId: "a1",
        },
        idempotencyKey: "sys:continuation-cap:th1",
      },
    ]);

    const summaries = await service.channelSummaries(PROJECT);
    expect(summaries.map((item) => item.channelId)).toEqual(["d_a1"]);
    expect(summaries[0]?.waitingThreads).toBe(1);

    const snap = await service.snapshot("d_a1");
    const texts = (snap.projectedEvents ?? [])
      .filter((event): event is Extract<FlowEvent, { type: "message.posted" }> => event.type === "message.posted")
      .map((event) => event.payload.text);
    expect(texts).toContain("事项「登录白屏」已经换了 5 次会话，要怎么继续？");
    expect(snap.threads.some((item) => item.id === "th1")).toBe(true);
  });
});
