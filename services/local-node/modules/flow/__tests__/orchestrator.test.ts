import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowCard, FlowEvent, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import { FLOW_USER_STOP_REASON } from "../delivery-adapter.js";
import type { FlowRouteDecision } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import { flowRouteKey } from "../decision-applier.js";
import { FLOW_MAX_BATCH_FAILURES, FLOW_SWEEP_BACKOFF_BASE_MS, FlowReconciler, type FlowReconcilerDeps } from "../reconciler.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { createFlowOrchestrator, type FlowOrchestratorHandle } from "../orchestrator.js";
import { FlowThreadRepository, type FlowMailbox, type FlowThreadRecord } from "../thread-repository.js";
import { isUserStopReason } from "../../agent-runtime/auto-resume/contracts.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

const CH = "ch1";
const members: FlowMember[] = [
  { agentId: "a1", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0 },
  { agentId: "a2", name: "小北", role: "后端", hue: 0, joinedSeq: 1 },
];


class CrashableLedger extends MemoryFlowLedger {
  crashOn?: (types: string[]) => boolean;
  override async append(channelId: string, drafts: Parameters<MemoryFlowLedger["append"]>[1]) {
    if (this.crashOn?.(drafts.map((d) => d.type))) {
      this.crashOn = undefined;
      throw new Error("process killed");
    }
    return super.append(channelId, drafts);
  }
}

let ledger: CrashableLedger;
let signals: FlowSignalBus;
let runtime: FakeFlowRuntime;
let repo: FlowThreadRepository;
let orchestrators: FlowOrchestratorHandle[];
let msgN: number;
let errors: string[];

function boot(maxConcurrentRuns = 4, statusPollMs = 0): FlowOrchestratorHandle {
  const orchestrator = createFlowOrchestrator({
    ledger, signals, runtime, maxConcurrentRuns,
    listChannels: async () => [await ledger.getChannel(CH)],
    reconcileIntervalMs: 60_000,
    statusPollMs,
    onError: (scope, error) => { errors.push(`${scope}: ${error instanceof Error ? error.stack : String(error)}`); },
  });
  orchestrators.push(orchestrator);
  return orchestrator;
}

async function post(text: string): Promise<string> {
  const messageId = `m${++msgN}`;
  await ledger.append(CH, [{ type: "message.posted", actor: { kind: "user" }, payload: { messageId, text }, idempotencyKey: `msg:${messageId}` }]);
  return messageId;
}

const decision = (patch: Partial<FlowRouteDecision> & Pick<FlowRouteDecision, "messageIds" | "action">): FlowRouteDecision => ({
  channelId: CH, confidence: 0.9, source: "fast", ...patch,
});

async function events(): Promise<FlowEvent[]> {
  return (await ledger.read({ channelId: CH, after: 0, limit: 500 })).events;
}
const ofType = async <T extends FlowEvent["type"]>(type: T) => (await events()).filter((e) => e.type === type) as Array<Extract<FlowEvent, { type: T }>>;

async function onlyThread(): Promise<FlowThreadRecord> {
  const threads = await repo.listThreads(CH);
  expect(threads).toHaveLength(1);
  return threads[0]!;
}
const mailbox = async (threadId: string): Promise<FlowMailbox> => repo.getMailbox(CH, threadId);
const card = async (cardId: string): Promise<FlowCard> => (await repo.getCard(CH, cardId))!.card;

async function ledgerThread(threadId: string): Promise<FlowThread | undefined> {
  let latest: FlowThread | undefined;
  for (const e of await events())
    if ((e.type === "thread.created" || e.type === "thread.updated") && e.payload.thread.id === threadId) latest = e.payload.thread;
  return latest;
}
async function ledgerCard(cardId: string): Promise<FlowCard | undefined> {
  let latest: FlowCard | undefined;
  for (const e of await events())
    if ((e.type === "card.posted" || e.type === "card.updated") && e.payload.card.cardId === cardId) latest = e.payload.card;
  return latest;
}


const settle = async () => {
  for (let i = 0; i < 200; i += 1) await new Promise((r) => setImmediate(r));
};

beforeEach(async () => {
  ledger = new CrashableLedger();
  signals = new FlowSignalBus();
  runtime = new FakeFlowRuntime();
  repo = new FlowThreadRepository({ ledger, signals });
  orchestrators = [];
  msgN = 0;
  errors = [];
  await ledger.createChannel({ channel: { id: CH, projectId: "p1", kind: "container", name: "群", memberCap: 4 }, members });
});

afterEach(async () => {
  for (const o of orchestrators) await o.stop();
  
  expect(errors).toEqual([]);
});

describe("new_thread", () => {
  it("lets several members answer one group message in the room without opening sessions", async () => {
    const o = boot();
    await o.start();
    const messageId = await post("你们一起回答我");
    await o.applier.apply(decision({ messageIds: [messageId], action: "reply", replyKind: "smalltalk", agentId: "a1", replyText: "我在" }));
    await o.applier.apply(decision({ messageIds: [messageId], action: "reply", replyKind: "smalltalk", agentId: "a2", replyText: "我也在" }));

    expect(await repo.listThreads(CH)).toHaveLength(0);
    expect(runtime.submits).toHaveLength(0);
    const replies = (await ofType("message.posted")).filter((event) => event.actor.kind === "agent");
    expect(replies.map((event) => [event.actor.kind === "agent" ? event.actor.agentId : "", event.payload.text])).toEqual([["a1", "我在"], ["a2", "我也在"]]);
    expect((await ofType("route.decided")).filter((event) => event.payload.messageIds.includes(messageId))).toHaveLength(2);
  });

  it("pre-allocates the session id in metadata, creates the session with the flow marker, then publishes and delivers", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("做一个登录页");
    
    runtime.createError = new Error("sidecar hiccup");
    const route = decision({ messageIds: [m1], action: "new_thread", role: "前端" });
    await expect(o.applier.apply(route)).rejects.toThrow();
    const pending = await onlyThread();
    expect(pending.view.rootSessionId).toMatch(/^ars_flow_/);
    expect(pending.sessionCreated).toBe(false);
    expect(runtime.sessions.size).toBe(0);
    expect(await ofType("thread.created")).toHaveLength(0);
    expect(await ofType("route.decided")).toHaveLength(0);
    expect(errors).toEqual([expect.stringContaining("sidecar hiccup")]);
    errors.length = 0;

    
    runtime.createError = undefined;
    await o.applier.apply(route);
    const record = await onlyThread();
    expect(record.view.rootSessionId).toBe(pending.view.rootSessionId);
    const session = runtime.only();
    expect(session.id).toBe(record.view.rootSessionId);
    expect(session.input.metadata).toMatchObject({
      flow: {
        channelId: CH,
        threadId: record.view.id,
        agentId: "a1",
        assembly: { stance: "owner", intent: "single-unit" },
      },
    });
    expect(session.input.profileId).toBe("synax");
    expect(await ofType("thread.created")).toHaveLength(1);
    const [receipt] = await ofType("route.decided");
    expect(receipt!.payload).toMatchObject({ messageIds: [m1], action: "new_thread", threadId: record.view.id, agentId: "a1", label: "阿澈 接手" });
    expect(runtime.submits).toHaveLength(1);
    expect(runtime.submits[0]).toMatchObject({ requestId: `flow:${record.view.id}:1-1`, options: { origin: "user", mode: "turn" } });
    expect(runtime.submits[0]!.message).toContain("做一个登录页");

    
    await o.applier.apply(route);
    expect(await ofType("route.decided")).toHaveLength(1);
    expect(await ofType("thread.created")).toHaveLength(1);
    expect(runtime.submits).toHaveLength(1);
    expect(runtime.sessions.size).toBe(1);
  });
});

describe("§14.9 crash recovery", () => {
  it("crash after writing inflight, before submitting: the restart submits exactly once", async () => {
    const o1 = boot();
    await o1.start();
    const m1 = await post("任务一");
    
    runtime.beforeSubmit = () => { throw new Error("process killed"); };
    await o1.applier.apply(decision({ messageIds: [m1], action: "new_thread" })).catch(() => undefined);
    await o1.stop();
    const record = await onlyThread();
    const box = await mailbox(record.view.id);
    expect(box.inflight).toMatchObject({ batchId: `${record.view.id}:1-1`, requestId: `flow:${record.view.id}:1-1` });
    expect(runtime.submits).toHaveLength(0);

    runtime.beforeSubmit = undefined;
    const o2 = boot();
    await o2.start();
    expect(runtime.submits).toHaveLength(1);
    expect(runtime.submits[0]!.requestId).toBe(`flow:${record.view.id}:1-1`);
    const after = await mailbox(record.view.id);
    expect(after.inflight).toBeNull();
    expect(after.deliveredThrough).toBe(1);
    expect(await ofType("delivery.accepted")).toHaveLength(1);

    await o2.reconcileNow();
    await o2.reconcileNow();
    expect(runtime.submits).toHaveLength(1);
  });

  it("crash after the run was admitted, before the receipt: no second submission, cursor advances", async () => {
    const o1 = boot();
    await o1.start();
    const m1 = await post("任务一");
    ledger.crashOn = (types) => types.includes("delivery.accepted");
    await o1.applier.apply(decision({ messageIds: [m1], action: "new_thread" })).catch(() => undefined);
    await o1.stop();
    const record = await onlyThread();
    expect(runtime.only().runs).toHaveLength(1);
    expect((await mailbox(record.view.id)).inflight).not.toBeNull();
    expect(await ofType("delivery.accepted")).toHaveLength(0);

    const o2 = boot();
    await o2.start();
    expect(runtime.only().runs).toHaveLength(1);
    expect(runtime.submits).toHaveLength(1);
    const after = await mailbox(record.view.id);
    expect(after.inflight).toBeNull();
    expect(after.deliveredThrough).toBe(1);
    const accepted = await ofType("delivery.accepted");
    expect(accepted).toHaveLength(1);
    expect(accepted[0]!.payload).toMatchObject({ batchId: `${record.view.id}:1-1`, runId: runtime.only().runs[0]!.runId, messageIds: [m1] });
  });

  it("blocks after 3 unknown outcomes and a retry reuses the same batch id", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    runtime.beforeSubmit = () => { throw new Error("socket timeout"); };
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" })).catch(() => undefined);
    const record = await onlyThread();
    await o.reconcileNow();
    await o.reconcileNow();
    const box = await mailbox(record.view.id);
    expect(box.inflight).toBeNull();
    expect(box.blocked).toMatchObject({ batchId: `${record.view.id}:1-1` });
    expect((await ledgerThread(record.view.id))?.status).toBe("blocked");
    await o.reconcileNow();
    expect(runtime.submits).toHaveLength(0);

    runtime.beforeSubmit = undefined;
    const progress = await card(`progress:${record.view.id}`).catch(() => undefined);
    expect(progress).toBeUndefined();
    await repo.upsertCard(CH, { cardId: `progress:${record.view.id}`, kind: "progress", threadId: record.view.id, state: "open", data: { title: "x" } } as never);
    const c = await card(`progress:${record.view.id}`);
    await o.handleCardAction(CH, c.cardId, { action: "retry", expectedRevision: c.revision, actionId: "retry-1" });
    expect(runtime.submits).toHaveLength(1);
    expect(runtime.submits[0]!.requestId).toBe(`flow:${record.view.id}:1-1`);
    expect((await mailbox(record.view.id)).deliveredThrough).toBe(1);
  });
});

async function startThread(o: FlowOrchestratorHandle): Promise<FlowThreadRecord> {
  const m1 = await post("任务一");
  await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
  return onlyThread();
}

describe("§7.2 merged delivery", () => {
  it("three messages while the session is busy produce one turn, delivered when it completes", async () => {
    const o = boot();
    await o.start();
    const record = await startThread(o);
    const sessionId = record.view.rootSessionId;
    expect(runtime.only().status).toBe("running");

    const ids: string[] = [];
    for (const text of ["补充：按钮要蓝色", "再加 loading", "还有错误提示"]) {
      const id = await post(text);
      ids.push(id);
      await o.applier.apply(decision({ messageIds: [id], action: "continue", threadId: record.view.id }));
    }
    expect(runtime.submits).toHaveLength(1);
    expect((await mailbox(record.view.id)).entries).toHaveLength(4);

    runtime.finish(sessionId, "completed");
    await settle();
    expect(runtime.submits).toHaveLength(2);
    const turn = runtime.submits[1]!;
    expect(turn.requestId).toBe(`flow:${record.view.id}:2-4`);
    for (const text of ["补充：按钮要蓝色", "再加 loading", "还有错误提示"]) expect(turn.message).toContain(text);
    expect((await mailbox(record.view.id)).deliveredThrough).toBe(4);
    const accepted = await ofType("delivery.accepted");
    expect(accepted.at(-1)!.payload.messageIds).toEqual(ids);
  });

  it("a paused session keeps mail until resumed; stopFirst stops through the user stop entry", async () => {
    const o = boot();
    await o.start();
    const record = await startThread(o);
    const sessionId = record.view.rootSessionId;
    runtime.set(sessionId, { status: "interrupted" });
    const m2 = await post("顺便看下样式");
    await o.applier.apply(decision({ messageIds: [m2], action: "continue", threadId: record.view.id }));
    expect(runtime.submits).toHaveLength(1);

    runtime.set(sessionId, { status: "running" });
    const m3 = await post("停，方向错了，改成暗色主题");
    await o.applier.apply(decision({ messageIds: [m3], action: "continue", threadId: record.view.id, stopFirst: true }));
    const stops = runtime.sessions.get(sessionId)!.stops;
    expect(stops).toEqual([{ mode: "interrupted", reason: FLOW_USER_STOP_REASON }]);
    expect(isUserStopReason(stops[0]!.reason)).toBe(true);
    
    expect(runtime.submits).toHaveLength(2);
    expect(runtime.submits[1]!.requestId).toBe(`flow:${record.view.id}:2-3`);

    
    await o.applier.apply(decision({ messageIds: [m3], action: "continue", threadId: record.view.id, stopFirst: true }));
    expect(runtime.sessions.get(sessionId)!.stops).toHaveLength(1);
  });

  it("agent and user text never share a turn", async () => {
    const o = boot();
    await o.start();
    const record = await startThread(o);
    await ledger.append(CH, [{ type: "message.posted", actor: { kind: "agent", agentId: "a2" }, payload: { messageId: "env1", text: "接口好了" } }]);
    const m3 = await post("用户补充");
    await o.applier.apply(decision({ messageIds: ["env1", m3], action: "continue", threadId: record.view.id }));
    runtime.finish(record.view.rootSessionId);
    await settle();
    expect(runtime.submits[1]).toMatchObject({ requestId: `flow:${record.view.id}:2-2`, options: { origin: "agent" } });
    runtime.finish(record.view.rootSessionId);
    await settle();
    expect(runtime.submits[2]).toMatchObject({ requestId: `flow:${record.view.id}:3-3`, options: { origin: "user" } });
  });
});

describe("§8 run gate", () => {
  it("a thread beyond the limit shows queued and starts when a slot frees up", async () => {
    const o = boot(1);
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", role: "前端" }));
    const m2 = await post("任务二");
    await o.applier.apply(decision({ messageIds: [m2], action: "new_thread", role: "后端" }));
    const threads = await repo.listThreads(CH);
    const [first, second] = [threads.find((t) => t.prompt === "任务一")!, threads.find((t) => t.prompt === "任务二")!];
    expect(runtime.submits.map((s) => s.sessionId)).toEqual([first.view.rootSessionId]);
    expect((await repo.getThread(CH, second.view.id))!.view.status).toBe("queued");
    expect((await ledgerThread(second.view.id))?.status).toBe("queued");
    expect((await ledgerThread(first.view.id))?.status).toBe("running");

    runtime.finish(first.view.rootSessionId);
    await settle();
    
    expect(runtime.submits.map((s) => s.sessionId)).toEqual([first.view.rootSessionId, second.view.rootSessionId]);
    expect((await ledgerThread(second.view.id))?.status).toBe("running");
  });
});

describe("§14.9 lost bus events", () => {
  it("one reconcile pass brings thread, cards and session back in line", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    const sessionId = record.view.rootSessionId;
    expect((await ledgerCard(`progress:${record.view.id}`))?.state).toBe("open");
    const progressPosted = (await ofType("card.posted")).find((event) => event.payload.card.cardId === `progress:${record.view.id}`);
    expect(progressPosted?.actor).toMatchObject({ kind: "agent", agentId: record.view.ownerAgentId });

    await settle();
    runtime.deliverEvents = false;
    runtime.set(sessionId, {
      status: "waiting_permission",
      permissions: [{ id: "perm1", reason: "运行 npm install", command: "npm install" }],
      steps: [{ text: "装依赖", state: "now" }, { text: "写页面", state: "todo" }],
      toolCalls: [
        { id: "tc2", toolId: "bash", category: "shell", status: "blocked", startedAt: "2026-11-13T10:00:02.000Z", inputRef: { command: "npm install" } },
        { id: "tc1", toolId: "file.read", category: "read", status: "completed", startedAt: "2026-11-13T10:00:01.000Z", inputRef: { path: "package.json" } },
        { id: "tc0", toolId: "task.create", category: "task", status: "completed", startedAt: "2026-11-13T10:00:00.000Z", inputRef: {} },
      ],
    });
    await settle();
    expect(await ledgerCard(`approval:${record.view.id}:perm1`)).toBeUndefined();

    await o.reconcileNow();
    expect((await ledgerThread(record.view.id))).toMatchObject({ status: "waiting", steps: [{ text: "装依赖", state: "now" }, { text: "写页面", state: "todo" }] });
    expect(await ledgerCard(`approval:${record.view.id}:perm1`)).toMatchObject({ kind: "approval", state: "open", data: { command: "npm install", interactionId: "perm1" } });
    
    expect(o.liveValues(CH)).toEqual([{
      type: "live.card", channelId: CH, cardId: `progress:${record.view.id}`, percent: 0,
      points: [
        { id: "tc1", at: "2026-11-13T10:00:01.000Z", kind: "read", text: "file.read package.json", state: "done" },
        { id: "tc2", at: "2026-11-13T10:00:02.000Z", kind: "exec", text: "npm install", state: "failed" },
      ],
      counts: { all: 2, writes: 1, risky: 0, failed: 1 },
    }]);

    
    runtime.replies.set(sessionId, "## 登录页\n\n- **按钮**改好了\n- 测试通过");
    runtime.set(sessionId, { permissions: [], status: "completed", resultSummary: "登录页完成\n细节", steps: [{ text: "装依赖", state: "done" }, { text: "写页面", state: "done" }] });
    runtime.sessions.get(sessionId)!.runs.at(-1)!.status = "completed";
    await o.reconcileNow();
    expect(await ledgerThread(record.view.id)).toMatchObject({ status: "completed", brief: "登录页完成" });
    expect(await ledgerCard(`approval:${record.view.id}:perm1`)).toMatchObject({ state: "resolved" });
    expect(await ledgerCard(`progress:${record.view.id}`)).toMatchObject({ state: "resolved", resolution: "completed" });
    const runId = runtime.sessions.get(sessionId)!.runs.at(-1)!.runId;
    expect(await ledgerCard(`result:${record.view.id}:${runId}`)).toBeUndefined();

    
    await o.reconcileNow();
    const count = (await events()).length;
    await o.reconcileNow();
    await o.reconcileNow();
    expect((await events()).length).toBe(count);
  });
});

describe("§14.9 card actions", () => {
  it("the same approval action twice takes effect once; a stale revision is refused", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, { status: "waiting_permission", permissions: [{ id: "perm1", reason: "rm -rf build" }] });
    await settle();
    const cardId = `approval:${record.view.id}:perm1`;
    const c = await card(cardId);

    const request = { action: "allow" as const, expectedRevision: c.revision, actionId: "act-1" };
    const [a, b] = await Promise.all([o.handleCardAction(CH, cardId, request), o.handleCardAction(CH, cardId, request)]);
    const again = await o.handleCardAction(CH, cardId, request);
    expect(runtime.permissionReplies).toEqual([{ sessionId: record.view.rootSessionId, id: "perm1", reply: "once" }]);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(again.duplicate).toBe(true);
    expect(again.card).toMatchObject({ state: "resolved", resolution: "allow" });
    expect((await ofType("card.updated")).filter((e) => e.payload.card.cardId === cardId && e.payload.card.state === "resolved")).toHaveLength(1);

    await expect(o.handleCardAction(CH, cardId, { action: "deny", expectedRevision: c.revision, actionId: "act-2" })).rejects.toMatchObject({ code: "REVISION_CONFLICT" });
    await expect(o.handleCardAction(CH, cardId, { action: "deny", expectedRevision: c.revision, actionId: "act-1" })).rejects.toMatchObject({ code: "IDEMPOTENCY_CONFLICT" });
    expect(runtime.permissionReplies).toHaveLength(1);
  });

  it("answering one of several approvals keeps its siblings open while the run continues", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, {
      status: "waiting_permission",
      permissions: [{ id: "perm1", reason: "git status" }, { id: "perm2", reason: "rg token" }],
    });
    await settle();
    const first = await card(`approval:${record.view.id}:perm1`);
    await o.handleCardAction(CH, first.cardId, { action: "allow", expectedRevision: first.revision, actionId: "act-1" });
    await o.reconcileNow();
    
    expect(await ledgerCard(`approval:${record.view.id}:perm2`)).toMatchObject({ state: "open" });
  });

  it("an approval whose run already ended resolves as expired, not allowed", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, { status: "waiting_permission", permissions: [{ id: "perm1", reason: "rm -rf build" }] });
    await settle();
    const c = await card(`approval:${record.view.id}:perm1`);
    runtime.expiredPermissions.add("perm1");
    const result = await o.handleCardAction(CH, c.cardId, { action: "allow", expectedRevision: c.revision, actionId: "act-1" });
    expect(result.card).toMatchObject({ state: "resolved", resolution: "expired" });
    expect(runtime.permissionReplies).toHaveLength(0);
  });

  it("typing never approves: a continue does not touch a pending permission", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, { status: "waiting_permission", permissions: [{ id: "perm1", reason: "rm -rf build" }] });
    const m2 = await post("可以");
    await o.applier.apply(decision({ messageIds: [m2], action: "continue", threadId: record.view.id }));
    await o.reconcileNow();
    expect(runtime.permissionReplies).toHaveLength(0);
    expect(runtime.submits).toHaveLength(1);
    expect((await mailbox(record.view.id)).deliveredThrough).toBe(1);
  });

  it("a choice card answers the interaction with the picked option value", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, {
      status: "waiting_input",
      interactions: [{ id: "int1", kind: "clarification", revision: 2, title: "选主题",
        questions: [{ id: "theme", type: "single_select", label: "用哪个主题？", options: [{ value: "light", label: "浅色" }, { value: "dark", label: "暗色" }] }] }],
    });
    await settle();
    const cardId = `interaction:${record.view.id}:int1`;
    const c = await card(cardId);
    expect(c).toMatchObject({ kind: "choice", data: { question: "用哪个主题？", options: ["浅色", "暗色"] } });
    await o.handleCardAction(CH, cardId, { action: "pick", option: 1, expectedRevision: c.revision, actionId: "p1" });
    await o.handleCardAction(CH, cardId, { action: "pick", option: 1, expectedRevision: c.revision, actionId: "p1" });
    expect(runtime.interactionReplies).toEqual([{ sessionId: record.view.rootSessionId, id: "int1", reply: { revision: 2, action: "submit", answers: { theme: "dark" } } }]);
  });

  it("an ask with several questions carries them all and answers them in one submit", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, {
      status: "waiting_input",
      interactions: [{ id: "int2", kind: "clarification", revision: 1, title: "群组解散",
        questions: [
          { id: "history", type: "single_select", label: "历史怎么处理？", required: true, options: [{ value: "hard", label: "彻底删除" }, { value: "archive", label: "归档隐藏" }] },
          { id: "scope", type: "single_select", label: "入口范围？", required: true, options: [{ value: "group", label: "只做群组" }] },
        ] }],
    });
    await settle();
    const cardId = `interaction:${record.view.id}:int2`;
    const c = await card(cardId);
    
    expect(c.data).toMatchObject({ question: "历史怎么处理？", options: ["彻底删除", "归档隐藏"] });
    expect((c.data as { questions?: unknown[] }).questions).toHaveLength(2);
    await o.handleCardAction(CH, cardId, {
      action: "answer",
      answers: { history: "archive", scope: "group" },
      expectedRevision: c.revision,
      actionId: "a1",
    });
    expect(runtime.interactionReplies).toEqual([{
      sessionId: record.view.rootSessionId,
      id: "int2",
      reply: { revision: 1, action: "submit", answers: { history: "archive", scope: "group" } },
    }]);
    expect(runtime.sessions.get(record.view.rootSessionId)?.interactions).toHaveLength(0);
  });

  it("a runtime refusal of the answer stays a readable rejection, not a generic 500", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, {
      status: "waiting_input",
      interactions: [{ id: "int3", kind: "clarification", revision: 1, title: "群组解散",
        questions: [{ id: "history", type: "single_select", label: "历史怎么处理？", options: [{ value: "hard", label: "彻底删除" }] }] }],
    });
    await settle();
    const cardId = `interaction:${record.view.id}:int3`;
    const c = await card(cardId);
    runtime.replyInteraction = async () => {
      throw Object.assign(new Error("Answer required: 群里还有在办事项时，解散怎么处理？"), { code: "VALIDATION_ERROR" });
    };
    await expect(
      o.handleCardAction(CH, cardId, { action: "answer", answers: { history: "hard" }, expectedRevision: c.revision, actionId: "a2" }),
    ).rejects.toMatchObject({ code: "VALIDATION", message: expect.stringContaining("Answer required") });
  });

  it("skipping an ask lifts the whole form so the run is not left waiting", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.set(record.view.rootSessionId, {
      status: "waiting_input",
      interactions: [{ id: "int4", kind: "clarification", revision: 3, title: "群里跑错工作区",
        questions: [
          { id: "kind", type: "single_select", label: "你看到的是哪一种？", required: true, options: [{ value: "thread", label: "群聊新线程" }] },
          { id: "example", type: "textarea", label: "一个具体例子最好", required: true },
        ] }],
    });
    await settle();
    const cardId = `interaction:${record.view.id}:int4`;
    const c = await card(cardId);
    expect((c.data as { questions?: unknown[] }).questions).toHaveLength(2);
    await o.handleCardAction(CH, cardId, { action: "skip", expectedRevision: c.revision, actionId: "k1" });
    expect(runtime.interactionReplies).toEqual([{
      sessionId: record.view.rootSessionId,
      id: "int4",
      reply: { revision: 3, action: "skip" },
    }]);
    const settled = await card(cardId);
    expect(settled).toMatchObject({ state: "resolved", resolution: "skip" });
  });
});

describe("clarify, reply and control", () => {
  it("clarify posts a choice card; picking routes the message as a continue", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const target = await onlyThread();
    const m2 = await post("这个也改一下");
    const clarify = decision({ messageIds: [m2], action: "clarify", candidateThreadIds: [target.view.id] });
    await o.applier.apply(clarify);
    const cardId = `clarify:${flowRouteKey(clarify)}`;
    const c = await card(cardId);
    expect(c).toMatchObject({ kind: "choice", data: { options: ["任务一"], messageIds: [m2], candidateThreadIds: [target.view.id] } });
    await o.handleCardAction(CH, cardId, { action: "pick", option: 0, expectedRevision: c.revision, actionId: "c1" });
    expect((await mailbox(target.view.id)).entries.map((e) => e.messageId)).toEqual([m1, m2]);
    expect((await ofType("route.decided")).map((e) => e.payload.action)).toEqual(["new_thread", "clarify", "continue"]);
  });

  it("asks which workspace and opens the work where the user picked", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("把登录页改成深色");
    const clarify = decision({
      messageIds: [m1],
      action: "clarify",
      agentId: "a1",
      pendingMode: "goal",
      candidateProjects: [{ id: "ws_chatbot", name: "智能客服" }, { id: "ws_harness", name: "synax-harness" }],
    });
    await o.applier.apply(clarify);
    const cardId = `workspace:${flowRouteKey(clarify)}`;
    const c = await card(cardId);
    expect(c).toMatchObject({
      kind: "choice",
      data: {
        options: ["智能客服", "synax-harness"],
        candidateProjectIds: ["ws_chatbot", "ws_harness"],
        messageIds: [m1],
        route: { agentId: "a1", mode: "goal" },
      },
    });
    await o.handleCardAction(CH, cardId, { action: "pick", option: 0, expectedRevision: c.revision, actionId: "w1" });
    const thread = await onlyThread();
    expect(thread.view.projectId).toBe("ws_chatbot");
    expect(thread.view.ownerAgentId).toBe("a1");
    expect(thread.view.mode).toBe("goal");
    expect((await ofType("route.decided")).map((e) => e.payload.action)).toEqual(["clarify", "new_thread"]);
  });

  it("status digest replies with a digest card and creates no session", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("进度怎么样了");
    await o.applier.apply(decision({ messageIds: [m1], action: "reply", replyKind: "status_digest" }));
    expect(runtime.sessions.size).toBe(0);
    expect((await ofType("card.posted"))[0]!.payload.card).toMatchObject({ kind: "digest" });
    expect((await ofType("route.decided"))[0]!.payload.label).toBe("已回答");
  });

  it("stop control uses the user stop reason and is idempotent per actionId", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    await o.controlThread(record.view.id, { control: "stop", actionId: "s1" });
    await o.controlThread(record.view.id, { control: "stop", actionId: "s1" });
    const session = runtime.sessions.get(record.view.rootSessionId)!;
    expect(session.stops).toEqual([{ mode: "interrupted", reason: FLOW_USER_STOP_REASON }]);
    expect((await o.threadDetail(record.view.id)).thread.status).toBe("stopped");

    const resumed = await o.controlThread(record.view.id, { control: "resume", actionId: "r1" });
    expect(runtime.submits.at(-1)).toMatchObject({ message: null, options: { origin: "user", mode: "continue" } });
    expect(resumed.thread.status).toBe("running");
  });

  it("routing index lists active threads plus the latest completed", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    expect((await o.threadIndex(CH)).map((t) => t.status)).toEqual(["running"]);
  });
});

describe("强制解散前的清场", () => {
  it("stops every in-flight thread through the user stop entry and reports how many it stopped", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();

    expect(await o.discardChannelWork(CH)).toBe(1);
    const session = runtime.sessions.get(record.view.rootSessionId)!;
    expect(session.stops).toEqual([{ mode: "interrupted", reason: FLOW_USER_STOP_REASON }]);
    expect((await o.threadDetail(record.view.id)).thread.status).toBe("stopped");

    
    expect(await o.discardChannelWork(CH)).toBe(0);
    expect(session.stops).toHaveLength(1);
  });

  it("reports a session the runtime refuses to stop instead of failing the whole dissolve", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));

    runtime.stopError = new Error("sidecar gone");
    expect(await o.discardChannelWork(CH)).toBe(0);
    expect(errors).toEqual([expect.stringContaining("sidecar gone")]);
    
    runtime.stopError = undefined;
    runtime.sessions.clear();
    expect(await o.discardChannelWork(CH)).toBe(1);
    errors.length = 0;
  });
});

describe("§14.6 failing batch", () => {
  it("retries a batch that failed the session, and stops after 3 consecutive failures", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    const sessionId = record.view.rootSessionId;
    for (let i = 1; i < FLOW_MAX_BATCH_FAILURES; i += 1) {
      runtime.finish(sessionId, "failed", "model crashed");
      await settle();
      expect(runtime.submits).toHaveLength(1 + i);
      expect(runtime.submits.at(-1)).toMatchObject({ message: null, options: { mode: "continue" } });
    }
    runtime.finish(sessionId, "failed", "model crashed");
    await settle();
    await o.reconcileNow();
    expect(runtime.submits).toHaveLength(FLOW_MAX_BATCH_FAILURES);
    const view = await ledgerThread(record.view.id);
    expect(view?.status).toBe("failed");
    expect(view?.reason).toContain("已停止自动重试");
  });

  it("a session deleted after delivery is marked failed instead of recreated", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    runtime.sessions.delete(record.view.rootSessionId);
    await o.reconcileNow();
    expect(runtime.sessions.size).toBe(0);
    const view = await ledgerThread(record.view.id);
    expect(view?.status).toBe("failed");
    expect(view?.reason).toContain("会话已不存在");
    
    const m2 = await post("继续");
    await o.applier.apply(decision({ messageIds: [m2], action: "continue", threadId: record.view.id }));
    expect(runtime.sessions.size).toBe(0);
    expect((await mailbox(record.view.id)).blocked?.reason).toContain("会话已不存在");
    expect((await ledgerThread(record.view.id))?.status).toBe("blocked");
  });
});

describe("sweep backoff", () => {
  it("a thread whose pass keeps throwing is skipped by sweeps until its backoff expires", async () => {
    const o = boot();
    await o.start();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread" }));
    const record = await onlyThread();
    const sessionId = record.view.rootSessionId;
    await o.stop();
    
    runtime.deliverEvents = false;
    await settle();

    let reads = 0;
    const getSession = runtime.getSession.bind(runtime);
    runtime.getSession = async (id) => {
      if (id !== sessionId) return getSession(id);
      reads += 1;
      throw Object.assign(new Error("Corrupt storage record"), { code: "INVALID_COMMAND" });
    };
    let clock = 1_000_000;
    const sweepErrors: string[] = [];
    
    const wired = (o.reconciler as unknown as { deps: FlowReconcilerDeps }).deps;
    const reconciler = new FlowReconciler({
      ...wired,
      onError: (scope) => { sweepErrors.push(scope); },
      now: () => clock,
    });

    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(reads).toBe(1);
    
    clock += FLOW_SWEEP_BACKOFF_BASE_MS - 1;
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(reads).toBe(1);
    clock += 1;
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(reads).toBe(2);
    
    clock += FLOW_SWEEP_BACKOFF_BASE_MS;
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(reads).toBe(2);
    clock += FLOW_SWEEP_BACKOFF_BASE_MS;
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(reads).toBe(3);
    expect(sweepErrors).toEqual(Array(3).fill(`thread ${record.view.id}`));

    
    runtime.getSession = getSession;
    await reconciler.reconcileThread(CH, record.view.id);
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(sweepErrors).toHaveLength(3);
  });
});

describe("settled threads", () => {
  it("recovers a missed completion then stops polling settled work", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const o = boot(4, 1_000);
    try {
      await o.start();
      const record = await startThread(o);
      await settle();
      runtime.deliverEvents = false;
      runtime.finish(record.view.rootSessionId);
      expect(o.reconciler.hasPollWork()).toBe(true);

      await vi.advanceTimersByTimeAsync(1_000);
      expect((await ledgerThread(record.view.id))?.status).toBe("completed");
      expect(o.reconciler.hasPollWork()).toBe(false);

      const getSession = vi.spyOn(runtime, "getSession");
      const listRuns = vi.spyOn(runtime, "listRuns");
      const listMeta = vi.spyOn(ledger, "listMeta");
      await vi.advanceTimersByTimeAsync(5_000);
      expect(getSession).not.toHaveBeenCalled();
      expect(listRuns).not.toHaveBeenCalled();
      expect(listMeta).not.toHaveBeenCalled();
    } finally {
      await o.stop();
      vi.useRealTimers();
    }
  });
});

describe("employee configuration", () => {
  it("creates the employee's session with its own model, skills and MCP servers", async () => {
    await ledger.putMember(CH, {
      agentId: "a2", name: "小北", role: "后端", hue: 1, joinedSeq: 1,
      model: "custom-api:1/deepseek-flash", reasoningEffort: "low",
      skillIds: ["s1"], mcpServerIds: ["m1"],
    });
    const o = boot();
    await o.start();
    const id = await post("把接口鉴权加上");
    await o.applier.apply(decision({ messageIds: [id], action: "new_thread", agentId: "a2", role: "后端" }));
    const record = await onlyThread();
    
    expect({ owner: record.view.ownerAgentId, config: record.sessionConfig }).toEqual({
      owner: "a2",
      config: expect.objectContaining({
        model: "custom-api:1/deepseek-flash",
        reasoningEffort: "low",
        skillIds: ["s1"],
        mcpServerIds: ["m1"],
        
        permissionTier: "unrestricted",
      }),
    });
    
    await ledger.putMember(CH, { agentId: "a2", name: "小北", role: "后端", hue: 1, joinedSeq: 1, model: "other/model" });
    expect((await onlyThread()).sessionConfig).toMatchObject({ model: "custom-api:1/deepseek-flash" });
  });
});

describe("smalltalk never goes unanswered", () => {
  it("posts the routed answer as the chosen member, once", async () => {
    const o = boot();
    const m1 = await post("hello");
    const route = decision({ messageIds: [m1], action: "reply", replyKind: "smalltalk", replyText: "你好，有什么要办的？", agentId: "a2" });
    await o.applier.apply(route);
    await o.applier.apply(route);
    const replies = (await ofType("message.posted")).filter((e) => e.actor.kind === "agent");
    expect(replies).toHaveLength(1);
    expect(replies[0]!.actor).toEqual({ kind: "agent", agentId: "a2" });
    expect(replies[0]!.payload.text).toBe("你好，有什么要办的？");
    const [receipt] = await ofType("route.decided");
    expect(receipt!.payload).toMatchObject({ messageIds: [m1], agentId: "a2", label: "小北 回复" });
    expect(runtime.sessions.size).toBe(0);
  });

  it("without an answer to post, a member takes the message as work", async () => {
    const o = boot();
    const m1 = await post("hello");
    await o.applier.apply(decision({ messageIds: [m1], action: "reply", replyKind: "smalltalk" }));
    const record = await onlyThread();
    expect(record.sessionCreated).toBe(true);
    const [receipt] = await ofType("route.decided");
    expect(receipt!.payload).toMatchObject({ messageIds: [m1], action: "new_thread", threadId: record.view.id });
  });
});

describe("§9.3 collaboration limits", () => {
  
  const bootReplying = async (): Promise<FlowOrchestratorHandle> => {
    const orchestrator = createFlowOrchestrator({
      ledger, signals, runtime,
      publishAgentReplies: true,
      listChannels: async () => [await ledger.getChannel(CH)],
      reconcileIntervalMs: 60_000,
      onError: (scope, error) => { errors.push(`${scope}: ${error instanceof Error ? error.stack : String(error)}`); },
    });
    orchestrators.push(orchestrator);
    await orchestrator.start();
    return orchestrator;
  };

  const agentReplies = async () => (await ofType("message.posted"))
    .filter((event) => event.actor.kind === "agent" && event.payload.messageId.startsWith("flow_reply_"));

  it("delivers a late transcript as one room reply without creating a result card", async () => {
    const o = await bootReplying();
    const record = await startThread(o);
    await settle();
    runtime.deliverEvents = false;
    runtime.finish(record.view.rootSessionId);
    await o.reconciler.pollUnfinished();
    expect(await agentReplies()).toHaveLength(0);
    expect(o.reconciler.hasPollWork()).toBe(true);

    runtime.replies.set(record.view.rootSessionId, "- 改了按钮\n- 测试通过");
    await o.reconciler.pollUnfinished();
    await o.reconciler.pollUnfinished();
    expect((await agentReplies()).map(({ payload }) => payload.text)).toEqual(["- 改了按钮\n- 测试通过"]);
    expect((await ofType("card.posted")).some(({ payload }) => payload.card.kind === "result")).toBe(false);
    expect(o.reconciler.hasPollWork()).toBe(false);

    await o.stop();
    await bootReplying();
    expect(await agentReplies()).toHaveLength(1);
  });

  it("adds one hop to the batch each agent reply answers", async () => {
    const o = await bootReplying();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", role: "前端" }));
    const record = await onlyThread();
    runtime.replies.set(record.view.rootSessionId, "第一轮结论");
    runtime.finish(record.view.rootSessionId);
    await settle();
    
    expect((await agentReplies()).map((event) => event.payload.hop)).toEqual([1]);

    
    await ledger.append(CH, [{
      type: "message.posted",
      actor: { kind: "agent", agentId: "a2" },
      payload: { messageId: "m_peer", text: "问阿澈一件事", hop: 2, correlationId: "chain-1" },
      idempotencyKey: "msg:m_peer",
    }]);
    await o.applier.apply(decision({ messageIds: ["m_peer"], action: "continue", threadId: record.view.id }));
    runtime.replies.set(record.view.rootSessionId, "第二轮结论");
    runtime.finish(record.view.rootSessionId);
    await settle();
    const second = (await agentReplies())[1];
    expect(second?.payload.hop).toBe(3);
    expect(second?.payload.correlationId).toBe("chain-1");
  });

  it("posts the reply even when the runtime bus misses the finished session", async () => {
    const o = await bootReplying();
    const m1 = await post("@阿澈 你先起头，然后指定下一个人接");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", agentId: "a1" }));
    const record = await onlyThread();
    
    runtime.deliverEvents = false;
    runtime.replies.set(record.view.rootSessionId, "新一轮我先起头：一鼓作气。\n\n@小北 你接「气」。");
    runtime.finish(record.view.rootSessionId);
    await o.reconciler.reconcileAll({ unfinishedOnly: true });
    await settle();
    const [reply] = await agentReplies();
    expect(reply?.payload).toMatchObject({ text: "新一轮我先起头：一鼓作气。\n\n@小北 你接「气」。", hop: 1 });
    expect(reply?.actor).toEqual({ kind: "agent", agentId: "a1" });
  });

  it("merges proactive replies once the minute's budget is spent", async () => {
    await ledger.patchChannel(CH, { settings: { budget: 1 } });
    const o = await bootReplying();
    const m1 = await post("任务一");
    await o.applier.apply(decision({ messageIds: [m1], action: "new_thread", role: "前端" }));
    const record = await onlyThread();
    runtime.replies.set(record.view.rootSessionId, "第一条更新");
    runtime.finish(record.view.rootSessionId);
    await settle();
    expect(await agentReplies()).toHaveLength(1);

    const m2 = await post("再说一句");
    await o.applier.apply(decision({ messageIds: [m2], action: "continue", threadId: record.view.id }));
    runtime.replies.set(record.view.rootSessionId, "第二条更新");
    runtime.finish(record.view.rootSessionId);
    await settle();
    
    expect(await agentReplies()).toHaveLength(1);

    await o.stop();
    const merged = (await ofType("message.posted")).filter((event) => event.payload.messageId.startsWith("flow_merged_"));
    expect(merged).toHaveLength(1);
    expect(merged[0]!.payload.mergedCount).toBe(1);
    expect(merged[0]!.payload.text).toContain("已合并 1 条");
    expect(merged[0]!.payload.text).toContain("第二条更新");
  });
});
