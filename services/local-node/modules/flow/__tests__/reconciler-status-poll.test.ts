import { describe, expect, it, vi } from "vitest";
import type { FlowMember } from "../../../../../packages/contracts/flow.js";
import { FlowDeliveryAdapter } from "../delivery-adapter.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FlowMailboxService } from "../mailbox-service.js";
import { MemoryFlowLedger } from "../memory-ledger.js";
import { FLOW_STATUS_POLL_THREADS, FlowReconciler } from "../reconciler.js";
import { FlowRunGate } from "../run-gate-policy.js";
import type { FlowSessionProjector } from "../session-projector.js";
import { FlowThreadRepository, type FlowThreadRecord } from "../thread-repository.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";

type Status = FlowThreadRecord["view"]["status"];

function record(threadId: string, status: Status = "running"): FlowThreadRecord {
  return {
    publishedRevision: 1,
    projectId: "p1",
    profileId: "synax",
    prompt: "做点事",
    sessionCreated: true,
    appliedKeys: [],
    view: {
      id: threadId,
      channelId: "ch_1",
      projectId: "p1",
      ownerAgentId: "a1",
      rootSessionId: `s_${threadId}`,
      title: threadId,
      brief: threadId,
      status,
      revision: 1,
      createdAt: "2026-11-16T00:00:00.000Z",
      updatedAt: "2026-11-16T00:00:00.000Z",
    },
  };
}

async function harness(records: readonly FlowThreadRecord[]) {
  const ledger = new MemoryFlowLedger();
  const runtime = new FakeFlowRuntime();
  const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
  const mailbox = new FlowMailboxService({ repo, delivery: new FlowDeliveryAdapter(runtime) });
  const gate = new FlowRunGate(() => runtime.listFlowRunSlots(), { limitFor: async () => 3 });
  const channel = await ledger.createChannel({
    channel: { id: "ch_1", projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
    members: [],
  });
  const listChannels = vi.fn(async () => [channel]);
  const listThreads = vi.spyOn(repo, "listThreads");
  const resyncChannel = vi.fn(async () => undefined);
  const visits: string[] = [];
  const reconciler = new FlowReconciler({
    repo, runtime, mailbox, gate, listChannels, resyncChannel,
    projector: { project: async ({ record: current }) => { visits.push(current.view.id); } } as FlowSessionProjector,
  });
  for (const current of records) {
    await repo.createThread(channel.id, current);
    const sessionId = current.view.rootSessionId;
    await runtime.createSession({ sessionId, projectId: "p1", profileId: "synax", prompt: "做点事", metadata: {} });
    runtime.set(sessionId, { status: current.view.status === "running" ? "running" : "completed" });
  }
  await reconciler.reconcileAll();
  visits.length = 0;
  listChannels.mockClear();
  listThreads.mockClear();
  resyncChannel.mockClear();
  return { reconciler, visits, listChannels, listThreads, resyncChannel };
}

describe("bounded status poll", () => {
  it("reads active threads directly and skips historical channel and thread scans", async () => {
    const done = Array.from({ length: FLOW_STATUS_POLL_THREADS * 2 }, (_, i) => record(`done_${i}`, "completed"));
    const { reconciler, visits, listChannels, listThreads, resyncChannel } = await harness([...done, record("live")]);
    await reconciler.pollUnfinished();
    expect(visits).toEqual(["live"]);
    expect(listChannels).not.toHaveBeenCalled();
    expect(listThreads).not.toHaveBeenCalled();
    expect(resyncChannel).not.toHaveBeenCalled();
  });

  it("caps one tick and rotates the remainder over later ticks", async () => {
    const ids = Array.from({ length: FLOW_STATUS_POLL_THREADS + 2 }, (_, i) => `t${String(i).padStart(2, "0")}`);
    const { reconciler, visits } = await harness(ids.map((id) => record(id)));
    await reconciler.pollUnfinished();
    expect(visits).toEqual(ids.slice(0, FLOW_STATUS_POLL_THREADS));
    await reconciler.pollUnfinished();
    expect(visits.slice(FLOW_STATUS_POLL_THREADS, FLOW_STATUS_POLL_THREADS + 2)).toEqual(ids.slice(-2));
  });

  it("leaves the explicit full recovery path unbounded", async () => {
    const { reconciler, visits } = await harness([record("t1"), record("t2"), record("t3")]);
    await reconciler.reconcileAll({ unfinishedOnly: true });
    expect(visits).toEqual(["t1", "t2", "t3"]);
  });
});





describe("workflow mode when the missing session is created", () => {
  const CH = "ch_mode";

  async function createSessionFor(member: FlowMember, viewMode?: "chat" | "goal" | "super") {
    const ledger = new MemoryFlowLedger();
    const runtime = new FakeFlowRuntime();
    const repo = new FlowThreadRepository({ ledger, signals: new FlowSignalBus() });
    const mailbox = new FlowMailboxService({ repo, delivery: new FlowDeliveryAdapter(runtime) });
    const gate = new FlowRunGate(() => runtime.listFlowRunSlots(), { limitFor: async () => 3 });
    const reconciler = new FlowReconciler({
      repo,
      runtime,
      mailbox,
      gate,
      projector: { project: async () => undefined } as unknown as FlowSessionProjector,
      listChannels: async () => [await ledger.getChannel(CH)],
    });
    await ledger.createChannel({
      channel: { id: CH, projectId: "p1", kind: "container", name: "排障群", memberCap: 8 },
      members: [member],
    });
    const pending = record("t1");
    await repo.createThread(CH, {
      ...pending,
      sessionCreated: false,
      ...(viewMode ? { view: { ...pending.view, mode: viewMode } } : {}),
    });
    await reconciler.reconcileThread(CH, "t1");
    return runtime.sessions.get(pending.view.rootSessionId)?.input.mode;
  }

  const member = (mode?: FlowMember["mode"]): FlowMember => ({
    agentId: "a1", name: "阿澈", role: "前端", hue: 0, joinedSeq: 0, ...(mode ? { mode } : {}),
  });

  it("keeps the mode the thread recorded", async () => {
    expect(await createSessionFor(member(), "goal")).toBe("goal");
  });

  it("opens a thread from before modes existed as chat", async () => {
    expect(await createSessionFor(member())).toBe("chat");
  });

  it("keeps the mode the owner pins over the one on the thread", async () => {
    expect(await createSessionFor(member("super"), "goal")).toBe("super");
  });
});
