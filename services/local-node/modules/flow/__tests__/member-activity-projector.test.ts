






import { describe, expect, it, vi } from "vitest";
import type { FlowLiveEvent, FlowWorkStage } from "../../../../../packages/contracts/flow.js";
import { FlowSignalBus } from "../flow-signals.js";
import { FlowMemberActivityProjector, memberWorkStatus } from "../member-activity-projector.js";
import { FakeFlowRuntime } from "./fake-flow-runtime.js";
import type { FlowRuntimePort } from "../delivery-adapter.js";

const CH = "ch1";
const SESSION = "ars_flow_member_hash_1";

async function boot() {
  const runtime: FakeFlowRuntime & Pick<FlowRuntimePort, "observeWorkStages"> = new FakeFlowRuntime();
  await runtime.createSession({ sessionId: SESSION, projectId: "p1", profileId: "synax", prompt: "工作", metadata: { flow: { channelId: CH, agentId: "fe", role: "member" } } });
  const signals = new FlowSignalBus();
  const live: FlowLiveEvent[] = [];
  signals.onLive((event) => live.push(event));
  const projector = new FlowMemberActivityProjector({ runtime, signals, now: () => "2026-11-16T10:00:00.000Z" });
  return { runtime, signals, projector, live };
}

const work = (live: FlowLiveEvent[]) => live.filter((event) => event.type === "live.work");

describe("memberWorkStatus", () => {
  it("把会话状态分成工作中、等用户、空闲", () => {
    expect(memberWorkStatus({ status: "running" })).toBe("working");
    expect(memberWorkStatus({ status: "queued" })).toBe("working");
    expect(memberWorkStatus({ status: "waiting_permission" })).toBe("waiting");
    expect(memberWorkStatus({ status: "waiting_input" })).toBe("waiting");
    expect(memberWorkStatus({ status: "completed" })).toBe("idle");
    expect(memberWorkStatus(null)).toBe("idle");
  });
});

describe("FlowMemberActivityProjector", () => {
  it("publishes run start and completion without a stage observer", async () => {
    const { projector, live } = await boot();
    const member = { channelId: CH, agentId: "fe", sessionId: SESSION };
    projector.trackRun(member, "r1");
    expect(work(live).at(-1)).toMatchObject({ agentId: "fe", status: "working" });
    await projector.project({ ...member, session: { id: SESSION, status: "completed" } });
    expect(work(live).at(-1)).toMatchObject({ agentId: "fe", status: "idle" });
  });

  it("keeps only the latest stage and clears it between member runs", async () => {
    const { runtime, projector, live } = await boot();
    const readers: Array<{ signal: AbortSignal; onStage: (stage: FlowWorkStage) => void }> = [];
    runtime.observeWorkStages = vi.fn(async (_sessionId, _runId, signal, onStage) => {
      readers.push({ signal, onStage });
    });
    const member = { channelId: CH, agentId: "fe", sessionId: SESSION };
    const running = { id: SESSION, status: "running" as const, activeRunId: "r1" };
    await projector.project({ ...member, session: running });
    expect(work(live).at(-1)).not.toHaveProperty("stage");

    const first = readers[0]!;
    first.onStage("analyzing");
    const emitted = live.length;
    first.onStage("analyzing");
    expect(live).toHaveLength(emitted);
    first.onStage("reading");
    first.onStage("replying");
    await projector.project({ ...member, session: running });
    expect(work(live).at(-1)).toMatchObject({ stage: "replying" });
    expect(readers).toHaveLength(1);

    projector.trackRun(member, "r2");
    expect(first.signal.aborted).toBe(true);
    first.onStage("editing");
    expect(work(live).at(-1)).not.toHaveProperty("stage");
    readers[1]!.onStage("searching");
    expect(work(live).at(-1)).toMatchObject({ stage: "searching" });
    await projector.project({ ...member, session: { id: SESSION, status: "completed" } });
    expect(readers[1]!.signal.aborted).toBe(true);
    expect(work(live).at(-1)).toMatchObject({ status: "idle" });
    expect(work(live).at(-1)).not.toHaveProperty("stage");
  });

  it("运行中的成员会话：状态、当前动作、动作点和计数都来自真实记录", async () => {
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, {
      status: "running",
      steps: [{ text: "跑测试", state: "now" }],
      toolCalls: [
        { id: "c1", toolId: "rg", category: "read", status: "completed", startedAt: "2026-11-16T09:59:00.000Z", inputSummary: "SessionAgeLabel" },
        { id: "c2", toolId: "bash", category: "shell", status: "running", startedAt: "2026-11-16T09:59:30.000Z", inputSummary: "npx vitest run SessionAgeLabel" },
      ],
    });

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });

    const [event] = work(live);
    expect(event).toMatchObject({
      type: "live.work",
      channelId: CH,
      agentId: "fe",
      sessionId: SESSION,
      status: "working",
      
      activity: "npx vitest run SessionAgeLabel",
      counts: { all: 2, writes: 1, risky: 0, failed: 0 },
      since: "2026-11-16T10:00:00.000Z",
    });
    expect(event && event.type === "live.work" ? event.points?.map((p) => [p.id, p.state]) : null).toEqual([
      ["c1", "done"],
      ["c2", "running"],
    ]);
    expect(projector.liveValues(CH)).toEqual([event]);
  });

  it("画面没变就不重复发事件（每一步唤醒只读一次，不刷屏）", async () => {
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, {
      status: "running",
      toolCalls: [{ id: "c1", toolId: "bash", category: "shell", status: "running", startedAt: "2026-11-16T09:59:30.000Z", inputSummary: "npm test" }],
    });
    const session = { id: SESSION, status: "running" as const };

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session });

    expect(work(live)).toHaveLength(1);
  });

  it("没有工具调用时，动作取会话自己标成进行中的那一步", async () => {
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, { status: "running", steps: [{ text: "改 SessionTreeItem", state: "now" }] });

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });

    expect(work(live)[0]).toMatchObject({ status: "working", activity: "改 SessionTreeItem" });
  });

  it("等用户时是 waiting，会话结束后发出 idle 墓碑", async () => {
    const { projector, live } = await boot();

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "waiting_permission" } });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "completed" } });

    expect(work(live).map((event) => event.type === "live.work" ? event.status : null)).toEqual(["waiting", "idle"]);
    
    expect(projector.liveValues(CH)).toHaveLength(1);
  });

  it("从未工作过的会话不发任何事件", async () => {
    const { projector, live } = await boot();

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "idle" } });

    expect(live).toEqual([]);
    expect(projector.liveValues(CH)).toEqual([]);
  });

  it("同一次工作跨步骤保留开始时间", async () => {
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, { status: "running" });

    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "waiting_input" } });

    expect(work(live).map((event) => (event.type === "live.work" ? event.since : null))).toEqual([
      "2026-11-16T10:00:00.000Z",
      "2026-11-16T10:00:00.000Z",
    ]);
  });

  it("下一轮工作重新计时：上一轮的回复不会消掉新一轮的占位", async () => {
    
    const runtime = new FakeFlowRuntime();
    await runtime.createSession({ sessionId: SESSION, projectId: "p1", profileId: "synax", prompt: "工作", metadata: { flow: { channelId: CH, agentId: "fe", role: "member" } } });
    const signals = new FlowSignalBus();
    const live: FlowLiveEvent[] = [];
    signals.onLive((event) => live.push(event));
    let clock = "2026-11-16T10:00:00.000Z";
    const projector = new FlowMemberActivityProjector({ runtime, signals, now: () => clock });

    runtime.set(SESSION, { status: "running" });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "completed" } });

    clock = "2026-11-16T10:20:00.000Z";
    runtime.set(SESSION, { status: "running" });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });

    expect(work(live).map((event) => (event.type === "live.work" ? [event.status, event.since ?? null] : null))).toEqual([
      ["working", "2026-11-16T10:00:00.000Z"],
      ["idle", null],
      ["working", "2026-11-16T10:20:00.000Z"],
    ]);
  });

  it("成员离开或会话消失：forget 清掉这一格并广播 idle", async () => {
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, { status: "running" });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });

    projector.forget(CH, "fe");

    expect(work(live).map((event) => event.type === "live.work" ? event.status : null)).toEqual(["working", "idle"]);
    expect(projector.liveValues(CH)).toEqual([]);
  });

  it("settle 立刻发 idle 并进快照；同一个 agent 重复 settle 不再发第二条", async () => {
    
    
    const { runtime, projector, live } = await boot();
    runtime.set(SESSION, { status: "running" });
    await projector.project({ channelId: CH, agentId: "fe", sessionId: SESSION, session: { id: SESSION, status: "running" } });
    expect(work(live).at(-1)).toMatchObject({ status: "working", sessionId: SESSION });

    projector.settle(CH, "fe");

    expect(work(live).at(-1)).toMatchObject({ type: "live.work", channelId: CH, agentId: "fe", sessionId: SESSION, status: "idle" });
    expect(work(live).at(-1)).not.toHaveProperty("activity");
    
    expect(work(projector.liveValues(CH))).toEqual([work(live).at(-1)]);

    
    
    projector.settle(CH, "fe");
    projector.settle(CH, "fe");
    expect(work(live)).toHaveLength(2);
    expect(work(projector.liveValues(CH))).toHaveLength(1);
  });

  it("从未工作过的成员也能 settle：重启后巡检只看得到被挡住的批次", async () => {
    const { projector, live } = await boot();

    
    
    projector.settle(CH, "fe");

    expect(work(live).map((event) => (event.type === "live.work" ? [event.agentId, event.status, event.sessionId] : null))).toEqual([["fe", "idle", ""]]);
    expect(work(projector.liveValues(CH))).toHaveLength(1);
    projector.settle(CH, "fe");
    expect(work(live)).toHaveLength(1);
  });
});
