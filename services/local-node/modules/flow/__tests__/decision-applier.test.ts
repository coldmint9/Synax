import { describe, expect, it } from "vitest";
import type { FlowChannel, FlowEvent, FlowMember, FlowThread } from "../../../../../packages/contracts/flow.js";
import {
  FlowDecisionApplierService,
  findPostedMessages,
  resolveFlowThreadMode,
  resolveNewThreadProjectId,
} from "../decision-applier.js";
import { flowAssemblyFromText } from "../capability-assembly.js";
import { FlowChannelService } from "../channel-service.js";
import { FlowWorkLedger } from "../work-ledger.js";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FlowLedgerError, type FlowRouteDecision } from "../flow-ports.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FlowMailboxService } from "../mailbox-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FlowReconciler } from "../reconciler.js";
import { FlowRunGate } from "../run-gate-policy.js";
import type { FlowSessionProjector } from "../session-projector.js";
import { FlowThreadRepository } from "../thread-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

describe("resolveNewThreadProjectId", () => {
  const message = (projectId?: string) => ({ payload: projectId ? { projectId } : {} });

  it("prefers the workspace the user picked for the message", () => {
    expect(resolveNewThreadProjectId({ projectId: "ws_router" }, [message("ws_picked")], "ws_default")).toBe("ws_picked");
  });

  it("uses the workspace the router read out of the message", () => {
    expect(resolveNewThreadProjectId({ projectId: "ws_router" }, [message()], "ws_default")).toBe("ws_router");
  });

  it("falls back to the channel default", () => {
    expect(resolveNewThreadProjectId({}, [message()], "ws_default")).toBe("ws_default");
  });
});

type LookupLedger = Parameters<typeof findPostedMessages>[0];






function fakeLedger(options: {
  total: number;
  trimTo?: number;
  at?: Record<number, string>;
  refuseAbove?: number;
}): { ledger: LookupLedger; calls: Array<{ before?: number; limit?: number }> } {
  const calls: Array<{ before?: number; limit?: number }> = [];
  const read = async (query: { before?: number; limit?: number }) => {
    calls.push(query);
    if (options.refuseAbove !== undefined && (query.limit ?? 0) > options.refuseAbove)
      throw new FlowLedgerError("control response exceeds frame budget", "PAYLOAD_TOO_LARGE");
    const end = Math.min((query.before ?? options.total + 1) - 1, options.total);
    const asked = Math.min(query.limit ?? 50, options.trimTo ?? Number.MAX_SAFE_INTEGER);
    const from = Math.max(1, end - asked + 1);
    const events: FlowEvent[] = [];
    for (let seq = from; seq <= end; seq += 1) {
      const messageId = options.at?.[seq];
      events.push({
        seq,
        channelId: "ch",
        at: "2026-11-16T00:00:00Z",
        type: messageId ? "message.posted" : "thread.updated",
        actor: { kind: "system" },
        payload: messageId ? { messageId, text: `内容 ${messageId}` } : {},
      } as unknown as FlowEvent);
    }
    return { events, headSeq: options.total, floorSeq: 1 };
  };
  return {
    ledger: {
      getChannel: async () => ({ id: "ch", headSeq: options.total }) as unknown as FlowChannel,
      read,
    } as unknown as LookupLedger,
    calls,
  };
}

describe("findPostedMessages", () => {
  it("walks back across short pages until it finds the message", async () => {
    const { ledger, calls } = fakeLedger({ total: 500, trimTo: 2, at: { 3: "m_target" } });
    const found = await findPostedMessages(ledger, "ch", ["m_target"]);
    expect(found.map((event) => event.payload.messageId)).toEqual(["m_target"]);
    
    expect(calls.length).toBeGreaterThan(1);
    expect(calls[0]!.before).toBe(501);
    expect(calls[1]!.before).toBeLessThan(501);
  });

  it("stops as soon as every wanted id is found", async () => {
    const { ledger, calls } = fakeLedger({ total: 500, trimTo: 50, at: { 500: "m_new" } });
    await findPostedMessages(ledger, "ch", ["m_new"]);
    expect(calls).toHaveLength(1);
  });

  it("halves the page when the transport refuses an oversized reply", async () => {
    const { ledger, calls } = fakeLedger({ total: 500, trimTo: 200, at: { 10: "m_deep" }, refuseAbove: 25 });
    const found = await findPostedMessages(ledger, "ch", ["m_deep"]);
    expect(found.map((event) => event.payload.messageId)).toEqual(["m_deep"]);
    expect(calls.some((call) => call.limit === 25)).toBe(true);
  });

  it("rethrows a failure that is not about the reply size", async () => {
    const ledger = {
      getChannel: async () => ({ id: "ch", headSeq: 5 }) as unknown as FlowChannel,
      read: async () => {
        throw new FlowLedgerError("runtime sidecar is not configured", "UNAVAILABLE");
      },
    } as unknown as LookupLedger;
    await expect(findPostedMessages(ledger, "ch", ["m1"])).rejects.toMatchObject({ code: "UNAVAILABLE" });
  });

  it("gives up at the scan cap instead of walking the whole log", async () => {
    const { ledger, calls } = fakeLedger({ total: 500, trimTo: 10, at: { 3: "m_old" } });
    const found = await findPostedMessages(ledger, "ch", ["m_old"], { scanLimit: 20 });
    expect(found).toEqual([]);
    expect(calls.length).toBeLessThanOrEqual(3);
  });
});

describe("resolveFlowThreadMode", () => {
  const member = (mode?: FlowMember["mode"]): FlowMember => ({
    agentId: "a1", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0, ...(mode ? { mode } : {}),
  });

  it("keeps the mode a member pins, whatever routing asked for", () => {
    expect(resolveFlowThreadMode(member("goal"), "super")).toBe("goal");
    expect(resolveFlowThreadMode(member("super"), "chat")).toBe("super");
    expect(resolveFlowThreadMode(member("super"), "deep")).toBe("super");
  });

  it("takes routing's ask for an auto member and falls back to chat", () => {
    expect(resolveFlowThreadMode(member(), "goal")).toBe("goal");
    expect(resolveFlowThreadMode(member("auto"), "super")).toBe("super");
    expect(resolveFlowThreadMode(member(), undefined)).toBe("chat");
    expect(resolveFlowThreadMode(member(), "deep")).toBe("chat");
    
    expect(resolveFlowThreadMode(null, "goal")).toBe("goal");
    expect(resolveFlowThreadMode(null)).toBe("chat");
  });

  it("lets stance assembly beat a router ask for auto members, but not a hire-time pin", () => {
    const start = flowAssemblyFromText("做到测绿为止，复现消失再收");
    const review = flowAssemblyFromText("帮我看看这次改动有没有风险");
    expect(resolveFlowThreadMode(member(), "chat", start)).toBe("goal");
    expect(resolveFlowThreadMode(member(), "goal", review)).toBe("chat");
    expect(resolveFlowThreadMode(member("super"), "chat", start)).toBe("super");
    expect(resolveFlowThreadMode(member(), "goal", start, "member")).toBe("chat");
  });
});






describe("FlowDecisionApplierService", () => {
  const CH = "ch_mode";
  const members: FlowMember[] = [
    { agentId: "auto", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0 },
    { agentId: "pinned", name: "老砚", role: "后端", hue: 0, mode: "super", joinedSeq: 1 },
  ];

  async function harness() {
    const ledger = new MemoryFlowLedger();
    const runtime = new FakeFlowRuntime();
    const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
    const mailbox = new FlowMailboxService({ repo, delivery: new FlowDeliveryAdapter(runtime) });
    const gate = new FlowRunGate(() => runtime.listFlowRunSlots(), { limitFor: async () => 3 });
    const projector = { project: async () => undefined } as unknown as FlowSessionProjector;
    const reconciler = new FlowReconciler({
      repo, runtime, mailbox, projector, gate,
      listChannels: async () => [await ledger.getChannel(CH)],
    });
    const applier = new FlowDecisionApplierService({ repo, runtime, mailbox, reconciler });
    await ledger.createChannel({
      channel: { id: CH, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
      members,
    });
    let seq = 0;

    
    const open = async (agentId: string, routeMode?: string) => {
      const messageId = `m${++seq}`;
      await ledger.append(CH, [{
        type: "message.posted",
        actor: { kind: "user" },
        payload: { messageId, text: "把登录页改成深色" },
        idempotencyKey: `msg:${messageId}`,
      }]);
      const decision = {
        channelId: CH, messageIds: [messageId], action: "new_thread", agentId, confidence: 0.9, source: "model",
        ...(routeMode ? { mode: routeMode } : {}),
      } as FlowRouteDecision;
      await applier.apply(decision);
      const threads = await repo.listThreads(CH);
      expect(threads).toHaveLength(1);
      const record = threads[0]!;
      return { record, session: runtime.sessions.get(record.view.rootSessionId)! };
    };

    return { open, applier, ledger, repo, runtime };
  }

  it("records a user's targeted waiver once and delivers the reassessment to the delegated executor", async () => {
    const { open, applier, ledger, repo, runtime } = await harness();
    const { record, session } = await open("auto");
    const threadId = record.view.id;
    const direct = "origin";
    await ledger.createChannel({ channel: { id: direct, projectId: "p1", kind: "direct", name: "项目经理", memberCap: 1 }, members: [members[0]!] });
    await new FlowWorkLedger(repo).linkDelegatedThread(direct, threadId, CH);
    await repo.updateThread(CH, threadId, (r) => ({ ...r, acceptance: [
      { id: "visual", label: "三种宽度截图" }, { id: "regression", label: "回归测试" },
    ] }));
    const service = new FlowChannelService({ ledger, signals: new FlowSignalBus() });
    const { messageId } = await service.postMessage(direct, { clientMessageId: "skip-user", replyToThreadId: threadId, text: "跳过验收 三种宽度截图" });
    const decision: FlowRouteDecision = { channelId: direct, threadId, action: "continue", messageIds: [messageId], source: "fast", confidence: 1 };
    runtime.finish(session.id, "completed");
    await applier.apply(decision);
    await applier.apply(decision);

    expect((await repo.getThread(CH, threadId))?.acceptance).toEqual([
      { id: "visual", label: "三种宽度截图", waivedByMessageId: messageId }, { id: "regression", label: "回归测试" },
    ]);
    expect(session.runs).toHaveLength(2);
    expect(session.runs[1]!.message).toContain("重新提交结构化结果");
    const events = (await ledger.read({ channelId: direct, after: 0 })).events;
    expect(events.filter(event => event.type === "route.decided")).toMatchObject([
      { payload: { messageIds: [messageId], threadId, deliveryTarget: "executor" } },
    ]);
  });

  it("does not infer a waiver from agent text, a guessed thread, a quoted command, or an ambiguous name", async () => {
    const { open, applier, ledger, repo } = await harness();
    const { record } = await open("auto");
    const threadId = record.view.id;
    const acceptance = [{ id: "wide", label: "截图" }, { id: "narrow", label: "截图" }];
    await repo.updateThread(CH, threadId, (r) => ({ ...r, acceptance }));
    for (const [messageId, text, replyToThreadId, actor] of [
      ["agent", "跳过验收 wide", threadId, { kind: "agent", agentId: "auto" }],
      ["guess", "跳过验收 wide", undefined, { kind: "user" }],
      ["wrong", "跳过验收 wide", "other", { kind: "user" }],
      ["quote", "如果我说跳过验收 wide，会怎么样？", threadId, { kind: "user" }],
      ["name", "跳过验收 截图", threadId, { kind: "user" }],
    ] as const) {
      await ledger.append(CH, [{ type: "message.posted", actor, payload: { messageId, text, replyToThreadId }, idempotencyKey: `msg:${messageId}` }]);
      await applier.apply({ channelId: CH, threadId, action: "continue", messageIds: [messageId], source: "fast", confidence: 1 });
    }
    expect((await repo.getThread(CH, threadId))?.acceptance).toEqual(acceptance);
    expect((await repo.getMailbox(CH, threadId)).entries.some((entry) => entry.messageId === "name")).toBe(false);
    const events = (await ledger.read({ channelId: CH, after: 0 })).events;
    expect(events.some((event) => event.type === "message.posted" && event.actor.kind === "system" &&
      event.payload.text.includes("本次没有新增跳过的验收项"))).toBe(true);
  });

  it("opens in the goal mode routing asked for, and records it on the thread", async () => {
    const { open } = await harness();
    const { record, session } = await open("auto", "goal");
    expect(record.view.mode).toBe("goal");
    expect(session.input.mode).toBe("goal");
    expect(session.input.config?.mode).toBe("goal");
  });

  it("opens as chat when routing asked for no mode", async () => {
    const { open } = await harness();
    const { record, session } = await open("auto");
    expect(record.view.mode).toBe("chat");
    expect(session.input.mode).toBe("chat");
  });

  it("ignores routing's mode for a member that pins its own", async () => {
    const { open } = await harness();
    const { record, session } = await open("pinned", "goal");
    expect(record.view.mode).toBe("super");
    expect(session.input.mode).toBe("super");
  });

  it("opens as chat when routing's mode word is not a mode", async () => {
    const { open } = await harness();
    const { record, session } = await open("auto", "deep");
    expect(record.view.mode).toBe("chat");
    expect(session.input.mode).toBe("chat");
  });
});
