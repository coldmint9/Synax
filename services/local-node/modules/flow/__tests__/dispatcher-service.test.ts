import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowEvent, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import { FLOW_CHANNEL_DIGEST_KEY } from "../channel-digest-policy.js";
import { FlowDispatcherService, FLOW_ROUTE_FLOOR_META_KEY } from "../dispatcher-service.js";
import type { FlowDecisionApplier, FlowRouteDecision, FlowRoutingIndex } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import type { FlowRouteModelOutput } from "../flow-schema.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowRouterCircuit, type FlowRouterModel, type FlowRouterModelInput } from "../router-model-adapter.js";

const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0 },
  { agentId: "a2", name: "小北", role: "后端", hue: 0, joinedSeq: 1 },
];
const thread = (id: string, ownerAgentId: string, status: FlowThread["status"], revision = 1): FlowThread => ({
  id, channelId: "g", projectId: "p", ownerAgentId, rootSessionId: `s_${id}`, title: id, brief: "", status, revision,
  createdAt: "2026-11-12T00:00:00Z", updatedAt: "2026-11-12T00:00:00Z",
});

let ledger: MemoryFlowLedger;
let signals: FlowSignalBus;
let threads: Map<string, FlowThread[]>;
let applied: FlowRouteDecision[];
let model: FakeModel;
let circuit: FlowRouterCircuit;
let service: FlowDispatcherService;
let msgN: number;

class FakeModel implements FlowRouterModel {
  calls: FlowRouterModelInput[] = [];
  fail = false;
  probeFails = false;
  onRoute?: (input: FlowRouterModelInput) => void;
  answer: (input: FlowRouterModelInput) => FlowRouteModelOutput = (input) => ({
    decisions: [{ messageIds: input.batch.map((m) => m.messageId), action: "new_thread", role: "前端", confidence: 0.9 }],
  });
  async route(input: FlowRouterModelInput): Promise<FlowRouteModelOutput> {
    this.calls.push(input);
    this.onRoute?.(input);
    if (this.fail) throw new Error("endpoint unreachable");
    return this.answer(input);
  }
  async probe(): Promise<void> {
    if (this.probeFails) throw new Error("still down");
  }
}


function makeApplier(hook?: (d: FlowRouteDecision) => void): FlowDecisionApplier {
  return {
    async apply(decision) {
      hook?.(decision);
      applied.push(decision);
      const channel = await ledger.getChannel(decision.channelId);
      const result = await ledger.append(decision.channelId, [{
        type: "route.decided", actor: { kind: "system" },
        idempotencyKey: `route:${decision.messageIds.join(",")}:${decision.action}:${decision.threadId ?? ""}:${decision.agentId ?? ""}`,
        payload: { messageIds: decision.messageIds, action: decision.action, threadId: decision.threadId, agentId: decision.agentId, focus: decision.focus, label: decision.action },
      }]);
      signals.emitAppend({ channelId: decision.channelId, projectId: channel.projectId, events: result.events });
    },
  };
}

const routingIndex: FlowRoutingIndex = { threadIndex: async (channelId) => structuredClone(threads.get(channelId) ?? []) };

function build(applier = makeApplier(), workspaces?: () => Promise<Array<{ id: string; name: string }>>, memberAgent = false): FlowDispatcherService {
  return new FlowDispatcherService({
    ledger, signals, routingIndex, applier, router: circuit,
    listChannels: () => ledger.listChannels("p1"),
    ...(workspaces ? { listWorkspaces: workspaces } : {}),
    memberAgent: () => memberAgent,
    options: { backoffBaseMs: 1_000 },
  });
}

async function post(channelId: string, text: string, extra: { replyToThreadId?: string; silent?: boolean; projectId?: string } = {}): Promise<string> {
  const messageId = `m${++msgN}`;
  const result = await ledger.append(channelId, [{
    type: "message.posted", actor: { kind: "user" }, idempotencyKey: `msg:${messageId}`,
    payload: {
      messageId,
      text,
      ...(extra.replyToThreadId ? { replyToThreadId: extra.replyToThreadId } : {}),
      ...(extra.projectId ? { projectId: extra.projectId } : {}),
    },
  }]);
  if (!extra.silent) signals.emitAppend({ channelId, projectId: "p1", events: result.events as FlowEvent[] });
  return messageId;
}

async function decidedIds(channelId: string): Promise<string[]> {
  const { events } = await ledger.read({ channelId, limit: 500 });
  return events.flatMap((e) => (e.type === "route.decided" ? e.payload.messageIds : []));
}

beforeEach(async () => {
  vi.useFakeTimers();
  ledger = new MemoryFlowLedger();
  signals = new FlowSignalBus();
  threads = new Map();
  applied = [];
  msgN = 0;
  model = new FakeModel();
  circuit = new FlowRouterCircuit(model, { failureThreshold: 3, probeIntervalMs: 15_000 });
  await ledger.createChannel({ channel: { id: "g", projectId: "p1", kind: "container", name: "群", memberCap: 8 }, members });
  await ledger.createChannel({ channel: { id: "d", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 }, members: [members[0]!] });
});

afterEach(async () => {
  await service?.stop();
  circuit.dispose();
  vi.useRealTimers();
});

describe("FlowDispatcherService", () => {
  it("batches three quick follow-ups into one model call and one decision", async () => {
    service = build();
    await service.start();
    const ids = [await post("g", "做个登录页"), await post("g", "要有记住我")];
    await vi.advanceTimersByTimeAsync(200);
    ids.push(await post("g", "按钮用蓝色"));
    expect(model.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.batch.map((m) => m.messageId)).toEqual(ids);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ action: "new_thread", messageIds: ids, source: "model", agentId: "a1" });
  });

  it("keeps rapid workspace picks in separate decisions and excludes foreign active threads", async () => {
    threads.set("g", [thread("old", "a1", "running")]);
    service = build();
    await service.start();
    const one = await post("g", "@阿澈 修复 UKPP", { projectId: "finance" });
    const two = await post("g", "@阿澈 修复同类问题", { projectId: "support" });
    await vi.advanceTimersByTimeAsync(600);
    expect(applied).toMatchObject([
      { action: "new_thread", projectId: "finance", messageIds: [one] },
      { action: "new_thread", projectId: "support", messageIds: [two] },
    ]);
  });

  it("hands the channel digest to the model as the summary", async () => {
    await ledger.putMeta("g", FLOW_CHANNEL_DIGEST_KEY, { version: 1, throughSeq: 1, text: "已定的事：\n- 按钮用蓝色", items: {}, source: "model", at: "" }, 0);
    service = build();
    await service.start();
    await post("g", "做个登录页");
    await vi.advanceTimersByTimeAsync(600);
    expect(model.calls[0]!.summary).toContain("按钮用蓝色");
  });

  it("delivers every member's reply to one broadcast message, and opens no extra session", async () => {
    model.answer = () => ({ decisions: [
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "阿澈", replyText: "在", confidence: 0.9 },
      { messageIds: ["m1"], action: "reply", replyKind: "smalltalk", owner: "小北", replyText: "我也在", confidence: 0.9 },
    ] });
    service = build();
    await service.start();
    await post("g", "你们都在吗");
    await vi.advanceTimersByTimeAsync(1_300);
    expect(applied.map((d) => [d.action, d.agentId, d.replyText])).toEqual([["reply", "a1", "在"], ["reply", "a2", "我也在"]]);
  });

  it("routes one broadcast reply to each selected member with no drafted wording", async () => {
    model.answer = () => ({ decisions: [
      { messageIds: ["m1"], action: "reply", owner: "阿澈", confidence: 0.9 },
      { messageIds: ["m1"], action: "reply", owner: "小北", confidence: 0.9 },
    ] });
    service = build(undefined, undefined, true);
    await service.start();
    await post("g", "你们都在吗");
    await vi.advanceTimersByTimeAsync(1_300);
    expect(model.calls[0]?.memberAgent).toBe(true);
    expect(applied.map((d) => [d.action, d.agentId, d.replyText])).toEqual([
      ["reply", "a1", undefined],
      ["reply", "a2", undefined],
    ]);
  });

  it("caps a batch at 1.2s even if messages keep coming", async () => {
    service = build();
    await service.start();
    for (let i = 0; i < 8; i += 1) {
      await post("g", `补充 ${i}`);
      await vi.advanceTimersByTimeAsync(250);
    }
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls.map((c) => c.batch.length)).toEqual([5, 3]);
  });

  it("five different tasks produce several decisions", async () => {
    model.answer = (input) => ({
      decisions: input.batch.map((m, i) => ({ messageIds: [m.messageId], action: "new_thread" as const, role: i % 2 ? "后端" : "前端", confidence: 0.9 })),
    });
    service = build();
    await service.start();
    for (const text of ["登录页", "导出接口", "首页改色", "数据库索引", "埋点"]) await post("g", text);
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(1);
    expect(applied).toHaveLength(5);
    expect(new Set(applied.flatMap((d) => d.messageIds)).size).toBe(5);
  });

  it("fast path does not call the model", async () => {
    threads.set("g", [thread("t1", "a1", "running")]);
    service = build();
    await service.start();
    await post("g", "补一句", { replyToThreadId: "t1" });
    await post("d", "写个脚本");
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(0);
    expect(applied.map((d) => [d.channelId, d.action, d.source])).toEqual(
      expect.arrayContaining([["g", "continue", "fast"], ["d", "new_thread", "fast"]]),
    );
  });

  it("rejects out-of-batch / unknown IDs and never applies them", async () => {
    threads.set("g", [thread("t1", "a1", "running"), thread("t2", "a2", "running")]);
    model.answer = (input) => ({
      decisions: [
        { messageIds: [input.batch[0]!.messageId, "m-foreign"], action: "continue", threadId: "t1", confidence: 1 },
        { messageIds: [input.batch[0]!.messageId], action: "continue", threadId: "t-hijack", confidence: 1 },
      ],
    });
    service = build();
    await service.start();
    const id = await post("g", "看看这个");
    await vi.advanceTimersByTimeAsync(400);
    
    expect(model.calls).toHaveLength(2);
    expect(applied.some((d) => d.messageIds.includes("m-foreign") || d.threadId === "t-hijack")).toBe(false);
    expect(service.status().channels.find((c) => c.channelId === "g")).toMatchObject({ held: 0 });
    expect(applied.length).toBeGreaterThan(0);
    expect(applied.every((d) => d.source === "fallback")).toBe(true);
    expect(applied.flatMap((d) => d.messageIds)).toContain(id);
  });

  it("re-reads and re-decides once when the thread index changes during the model call", async () => {
    threads.set("g", [thread("t1", "a1", "running")]);
    let bumped = false;
    model.onRoute = () => {
      if (!bumped) {
        bumped = true;
        threads.set("g", [thread("t1", "a1", "running", 2)]);
      }
    };
    model.answer = (input) => ({ decisions: [{ messageIds: input.batch.map((m) => m.messageId), action: "continue", threadId: "t1", confidence: 0.9 }] });
    service = build();
    await service.start();
    await post("g", "颜色再浅一点");
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(2);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ action: "continue", threadId: "t1" });
  });

  it("circuit open: rules decide now, held messages come out on the hold deadline", async () => {
    threads.set("g", [thread("t1", "a1", "running"), thread("t2", "a2", "running")]);
    model.fail = true;
    model.probeFails = true;
    service = build();
    await service.start();
    const ids: string[] = [];
    for (let i = 0; i < 3; i += 1) {
      ids.push(await post("g", `任务 ${i}`));
      await vi.advanceTimersByTimeAsync(1_500);
    }
    expect(model.calls).toHaveLength(3);
    expect(circuit.status().state).toBe("open");

    
    const during = await post("g", "又一个任务");
    ids.push(during);
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(3);
    expect(await decidedIds("g")).toContain(during);

    
    const fastId = await post("g", "补充", { replyToThreadId: "t1" });
    await vi.advanceTimersByTimeAsync(400);
    await vi.advanceTimersByTimeAsync(4_000);
    const decided = await decidedIds("g");
    for (const id of ids) expect(decided.filter((x) => x === id)).toHaveLength(1);
    expect(decided.filter((x) => x === fastId)).toHaveLength(1);
    expect(service.status().channels.find((c) => c.channelId === "g")!.held).toBe(0);

    
    expect(circuit.status().prolongedOutage).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(circuit.status().prolongedOutage).toBe(true);
    model.fail = false;
    model.probeFails = false;
    await vi.advanceTimersByTimeAsync(15_000);
    await vi.advanceTimersByTimeAsync(10);
    expect(circuit.status()).toMatchObject({ state: "closed", prolongedOutage: false });

    
    const before = applied.length;
    await service.resync("g");
    await vi.advanceTimersByTimeAsync(2_000);
    expect(applied.length).toBe(before);
  });

  it("a live model failure holds the group message only until the deadline", async () => {
    model.fail = true;
    service = build();
    await service.start();
    const id = await post("g", "帮我看下这个报错");
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(1);
    expect(service.status().channels.find((c) => c.channelId === "g")!.held).toBe(1);
    expect(await decidedIds("g")).not.toContain(id);

    await vi.advanceTimersByTimeAsync(4_000);
    expect(await decidedIds("g")).toContain(id);
    expect(service.status().channels.find((c) => c.channelId === "g")!.held).toBe(0);
  });

  it("direct channel falls back to rules while the circuit is open", async () => {
    threads.set("d", [thread("t9", "a1", "running")]);
    model.fail = true;
    service = build();
    await service.start();
    await post("d", "顺便看看日志");
    await vi.advanceTimersByTimeAsync(400);
    expect(applied).toEqual([expect.objectContaining({ channelId: "d", action: "continue", threadId: "t9", source: "fallback" })]);
  });

  it("re-enqueues undispatched messages after a restart", async () => {
    const done = await post("g", "老消息", { silent: true });
    await makeApplier().apply({ channelId: "g", messageIds: [done], action: "new_thread", confidence: 1, source: "model" });
    applied = [];
    const a = await post("g", "掉在队列里的 1", { silent: true });
    const b = await post("g", "掉在队列里的 2", { silent: true });
    service = build();
    await service.start();
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls).toHaveLength(1);
    expect(model.calls[0]!.batch.map((m) => m.messageId)).toEqual([a, b]);
    expect(applied.flatMap((d) => d.messageIds).sort()).toEqual([a, b].sort());

    await service.stop();
    expect((await ledger.getMeta<{ seq: number }>("g", FLOW_ROUTE_FLOOR_META_KEY))?.value.seq).toBeGreaterThan(0);
    service = build();
    await service.start();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(model.calls).toHaveLength(1);
  });

  it("backfills a missed append from the channel ledger on the next notification", async () => {
    service = build();
    await service.start();
    const missed = await post("g", "没有发出唤醒的消息", { silent: true });
    const observed = await post("g", "下一条消息");
    await vi.advanceTimersByTimeAsync(400);
    expect(await decidedIds("g")).toEqual([missed, observed]);

    await service.resync("g");
    await vi.advanceTimersByTimeAsync(400);
    expect(await decidedIds("g")).toEqual([missed, observed]);
  });

  it("isolates a crashing channel and restarts it with backoff", async () => {
    let crashes = 1;
    service = build(makeApplier((d) => {
      if (d.channelId === "d" && crashes-- > 0) throw new Error("boom");
    }));
    await service.start();
    const g = await post("g", "群里的任务");
    const d = await post("d", "单聊的任务");
    await vi.advanceTimersByTimeAsync(400);
    expect(await decidedIds("g")).toContain(g);
    expect(service.status().channels.find((c) => c.channelId === "d")).toMatchObject({ state: "backoff", lastError: "boom" });
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await decidedIds("d")).toEqual([d]);
    expect(service.status().channels.find((c) => c.channelId === "d")!.restarts).toBe(1);
  });

  it("keeps backing off while a channel keeps crashing instead of retrying every second", async () => {
    const errors: string[] = [];
    service = new FlowDispatcherService({
      ledger,
      signals,
      routingIndex,
      router: circuit,
      applier: { async apply() { throw new Error("read refused"); } },
      listChannels: () => ledger.listChannels("p1"),
      options: { backoffBaseMs: 1_000 },
      onError: (_channelId, error) => errors.push(error instanceof Error ? error.message : String(error)),
    });
    await service.start();
    await post("d", "单聊的任务");
    await vi.advanceTimersByTimeAsync(20_000);
    
    expect(errors.length).toBeGreaterThanOrEqual(3);
    expect(errors.length).toBeLessThanOrEqual(6);
  });

  it("parks a dispatcher whose channel was deleted instead of retrying forever", async () => {
    const errors: Array<{ channelId: string; message: string }> = [];
    service = new FlowDispatcherService({
      ledger,
      signals,
      routingIndex,
      applier: makeApplier(),
      router: circuit,
      listChannels: () => ledger.listChannels("p1"),
      options: { backoffBaseMs: 1_000 },
      onError: (channelId, error) =>
        errors.push({ channelId, message: error instanceof Error ? error.message : String(error) }),
    });
    await service.start();
    const d = await post("d", "单聊的任务");
    
    vi.spyOn(ledger, "getChannel").mockRejectedValue(
      Object.assign(new Error("channel d not found"), { code: "NOT_FOUND" }),
    );
    await vi.advanceTimersByTimeAsync(400);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.channelId).toBe("d");
    expect(errors[0]!.message).toContain("channel is gone");
    expect(service.status().channels.find((c) => c.channelId === "d")).toMatchObject({ state: "idle" });
    
    await vi.advanceTimersByTimeAsync(600_000);
    expect(errors).toHaveLength(1);
    expect(await decidedIds("d")).not.toContain(d);
  });
});

describe("§9.3 互聊跳数", () => {
  
  const agentPost = async (text: string, extra: { hop?: number; mentions?: string[] } = {}): Promise<string> => {
    const messageId = `m${++msgN}`;
    const result = await ledger.append("g", [{
      type: "message.posted",
      actor: { kind: "agent", agentId: "a1" },
      idempotencyKey: `msg:${messageId}`,
      payload: {
        messageId,
        text,
        ...(extra.hop !== undefined ? { hop: extra.hop } : {}),
        ...(extra.mentions?.length ? { options: { mentionAgentIds: extra.mentions } } : {}),
      },
    }]);
    signals.emitAppend({ channelId: "g", projectId: "p1", events: result.events as FlowEvent[] });
    return messageId;
  };

  it("still hands a peer message over while the chain stays inside the cap", async () => {
    service = build();
    await service.start();
    const id = await agentPost("帮我看下接口", { hop: 4, mentions: ["a2"] });
    await vi.advanceTimersByTimeAsync(1_300);
    
    expect(applied.map((d) => [d.action, d.agentId, d.messageIds])).toEqual([["new_thread", "a2", [id]]]);
  });

  it("hands an agent reply to the colleague it @s in the text", async () => {
    service = build();
    await service.start();
    
    const id = await agentPost("新一轮我先起头：一鼓作气。\n\n@小北 你接「气」。", { hop: 1 });
    await vi.advanceTimersByTimeAsync(1_300);
    expect(applied.map((d) => [d.action, d.agentId, d.messageIds])).toEqual([["new_thread", "a2", [id]]]);
  });

  it("stops the chain at the cap and turns it into a question for the user", async () => {
    await ledger.patchChannel("g", { settings: { hop: 2 } });
    service = build();
    await service.start();
    const id = await agentPost("再问一句", { hop: 3, mentions: ["a2"] });
    await vi.advanceTimersByTimeAsync(1_300);
    expect(applied).toEqual([]);
    const { events } = await ledger.read({ channelId: "g", limit: 500 });
    const asked = events.filter((e) => e.type === "message.posted" && e.payload.messageId === `flow_hop_stop_${id}`);
    expect(asked).toHaveLength(1);
    expect(asked[0]!.actor).toEqual({ kind: "system" });
    expect((asked[0] as Extract<FlowEvent, { type: "message.posted" }>).payload.text).toContain("互聊跳数上限（2 跳）");
    expect(await decidedIds("g")).toEqual([]);
  });
});

describe("workspace routing", () => {
  const workspaces = [
    { id: "ws_chatbot", name: "智能客服" },
    { id: "ws_harness", name: "synax-harness" },
  ];

  it("offers every workspace to the router and keeps the one it picks", async () => {
    model.answer = (input) => ({
      decisions: [{ messageIds: input.batch.map((m) => m.messageId), action: "new_thread", role: "前端", workspace: "w1", confidence: 0.9 }],
    });
    service = build(makeApplier(), async () => workspaces);
    await service.start();
    await post("g", "客服那边会话一直不过期");
    await vi.advanceTimersByTimeAsync(400);
    expect(model.calls[0]!.workspaces.map((w) => w.name)).toEqual(["智能客服", "synax-harness"]);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ action: "new_thread", projectId: "ws_chatbot" });
  });

  it("keeps the channel default when no workspace is named", async () => {
    service = build(makeApplier(), async () => workspaces);
    await service.start();
    await post("g", "改个按钮颜色");
    await vi.advanceTimersByTimeAsync(400);
    expect(applied[0]!.projectId).toBeUndefined();
  });

  it("keeps the workspace the user picked instead of asking", async () => {
    model.answer = (input) => ({
      decisions: [{ messageIds: input.batch.map((m) => m.messageId), action: "new_thread", workspaceCandidates: ["w1", "w2"], confidence: 0.6 }],
    });
    service = build(makeApplier(), async () => workspaces);
    await service.start();
    await post("g", "把登录页改成深色", { projectId: "ws_harness" });
    await vi.advanceTimersByTimeAsync(400);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({ action: "new_thread", projectId: "ws_harness" });
  });

  it("asks the user when the model offers several workspaces", async () => {
    model.answer = (input) => ({
      decisions: [{ messageIds: input.batch.map((m) => m.messageId), action: "new_thread", workspaceCandidates: ["w1", "w2"], confidence: 0.6 }],
    });
    service = build(makeApplier(), async () => workspaces);
    await service.start();
    await post("g", "把登录页改成深色");
    await vi.advanceTimersByTimeAsync(400);
    expect(applied).toHaveLength(1);
    expect(applied[0]).toMatchObject({
      action: "clarify",
      candidateProjects: [
        { id: "ws_chatbot", name: "智能客服" },
        { id: "ws_harness", name: "synax-harness" },
      ],
    });
  });
});
