

















import type { FlowActivityCounts, FlowActivityPoint, FlowLiveEvent, FlowMemberWorkStatus, FlowWorkStage } from "../../../../packages/contracts/flow.js";
import { currentActivity, projectActivity } from "./activity-policy.js";
import type { FlowRuntimePort, FlowSessionSnapshot } from "./delivery-adapter.js";
import type { FlowSignals } from "./flow-ports.js";
import { FLOW_LIVE_POINTS } from "./session-projector.js";


const WORKING: ReadonlySet<string> = new Set(["queued", "running", "stopping"]);

const WAITING: ReadonlySet<string> = new Set(["waiting_permission", "waiting_input"]);

type MemberWorkEvent = Extract<FlowLiveEvent, { type: "live.work" }>;
type MemberIdentity = Omit<FlowMemberActivityInput, "session">;

interface ObservedWork {
  sessionId: string;
  runId: string;
  controller: AbortController;
  stage?: FlowWorkStage;
}

export function memberWorkStatus(session: Pick<FlowSessionSnapshot, "status"> | null | undefined): FlowMemberWorkStatus {
  const status = session?.status ?? null;
  if (status && WORKING.has(status)) return "working";
  if (status && WAITING.has(status)) return "waiting";
  return "idle";
}

export interface FlowMemberActivityDeps {
  runtime: FlowRuntimePort;
  signals: FlowSignals;
  now?: () => string;
}

export interface FlowMemberActivityInput {
  channelId: string;
  agentId: string;
  sessionId: string;
  
  session: FlowSessionSnapshot | null;
}

export class FlowMemberActivityProjector {
  private readonly now: () => string;
  
  private readonly live = new Map<string, Map<string, MemberWorkEvent>>();
  
  private readonly keys = new Map<string, string>();
  private readonly observed = new Map<string, ObservedWork>();
  private stopped = false;

  constructor(private readonly deps: FlowMemberActivityDeps) {
    this.now = deps.now ?? (() => new Date().toISOString());
  }

  liveValues(channelId: string): FlowLiveEvent[] {
    return [...(this.live.get(channelId)?.values() ?? [])];
  }

  start(): void {
    this.stopped = false;
  }

  stop(): void {
    this.stopped = true;
    for (const work of this.observed.values()) work.controller.abort();
    this.observed.clear();
  }

  trackRun(identity: MemberIdentity, runId: string): void {
    const { channelId, agentId, sessionId } = identity;
    const slot = `${channelId}|${agentId}`;
    const previous = this.observed.get(slot);
    if (this.stopped || (previous?.sessionId === sessionId && previous.runId === runId)) return;
    previous?.controller.abort();
    const work: ObservedWork = { sessionId, runId, controller: new AbortController() };
    this.observed.set(slot, work);
    this.publish({ ...identity, type: "live.work", status: "working", since: this.now() });
    void this.deps.runtime.observeWorkStages?.(sessionId, runId, work.controller.signal, (stage) => {
      if (work.controller.signal.aborted || stage === work.stage) return;
      work.stage = stage;
      const current = this.previous(channelId, agentId);
      if (current?.sessionId === sessionId && current.status === "working") {
        this.publish({ ...current, stage });
      }
    }).catch(() => undefined);
  }

  




  async project(input: FlowMemberActivityInput): Promise<void> {
    if (this.stopped) return;
    const { channelId, agentId, sessionId, session } = input;
    const slot = `${channelId}|${agentId}`;
    const status = memberWorkStatus(input.session);
    if (status === "working" && session?.activeRunId) this.trackRun({ channelId, agentId, sessionId }, session.activeRunId);
    const observed = this.observed.get(slot);
    if (observed && observed.sessionId !== sessionId) return;
    const previous = this.previous(channelId, agentId);
    
    if (status === "idle" && !previous) return;
    if (status === "idle" && observed?.sessionId === sessionId) {
      observed.controller.abort();
      this.observed.delete(slot);
    }
    
    const since =
      status !== "idle"
        ? (previous?.sessionId === sessionId ? previous.since : undefined) ?? this.now()
        : undefined;
    let activity: string | undefined;
    let points: FlowActivityPoint[] | undefined;
    let counts: FlowActivityCounts | undefined;
    if (status !== "idle") {
      const [calls, steps] = await Promise.all([
        this.deps.runtime.readToolCalls(sessionId).catch(() => []),
        this.deps.runtime.readSteps(sessionId).catch(() => []),
      ]);
      const projected = projectActivity(calls, FLOW_LIVE_POINTS);
      if (projected.points.length) points = projected.points;
      if (projected.counts.all) counts = projected.counts;
      activity =
        currentActivity(projected.points) ??
        projected.points[projected.points.length - 1]?.text ??
        steps.find((step) => step.state === "now")?.text;
    }
    if (this.stopped || (status !== "idle" && this.observed.get(slot) !== observed)) return;
    this.publish({
      type: "live.work",
      channelId,
      agentId,
      sessionId,
      status,
      ...(activity ? { activity } : {}),
      ...(points ? { points } : {}),
      ...(counts ? { counts } : {}),
      ...(since ? { since } : {}),
      ...(status === "working" && observed?.stage ? { stage: observed.stage } : {}),
    });
  }

  








  settle(channelId: string, agentId: string): void {
    if (this.stopped) return;
    const slot = `${channelId}|${agentId}`;
    this.observed.get(slot)?.controller.abort();
    this.observed.delete(slot);
    this.publish({
      type: "live.work",
      channelId,
      agentId,
      sessionId: this.previous(channelId, agentId)?.sessionId ?? "",
      status: "idle",
    });
  }

  private publish(event: MemberWorkEvent): void {
    const { channelId, agentId, sessionId, status, activity, counts, points, since, stage } = event;
    const key = JSON.stringify([
      sessionId,
      status,
      since ?? null,
      stage ?? null,
      activity ?? null,
      points?.map((point) => [point.id, point.state, point.text]) ?? null,
      counts ?? null,
    ]);
    const slot = `${channelId}|${agentId}`;
    if (this.keys.get(slot) === key) return;
    this.keys.set(slot, key);
    let values = this.live.get(channelId);
    if (!values) this.live.set(channelId, (values = new Map()));
    values.set(agentId, event);
    this.deps.signals.emitLive(event);
  }

  



  forget(channelId: string, agentId: string): void {
    const slot = `${channelId}|${agentId}`;
    this.observed.get(slot)?.controller.abort();
    this.observed.delete(slot);
    this.keys.delete(slot);
    const values = this.live.get(channelId);
    if (!values?.delete(agentId)) return;
    this.deps.signals.emitLive({ type: "live.work", channelId, agentId, sessionId: "", status: "idle" });
  }

  private previous(channelId: string, agentId: string): MemberWorkEvent | undefined {
    return this.live.get(channelId)?.get(agentId);
  }
}
