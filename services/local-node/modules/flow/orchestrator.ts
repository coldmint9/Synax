







import type {
  FlowCardActionRequest,
  FlowCardActionResponse,
  FlowChannel,
  FlowLiveEvent,
  FlowThread,
  FlowThreadControlRequest,
  FlowThreadDetail,
  FlowThreadResult,
} from "../../../../packages/contracts/flow.js";
import { flowChannelSettings } from "../../../../packages/contracts/flow.js";
import { projectActivity } from "./activity-policy.js";
import type { FlowDigestModel } from "./channel-digest-model-adapter.js";
import { FlowChannelDigestService } from "./channel-digest-service.js";
import { FlowProactiveBudget, correlationOfEntries, hopOfEntries, nextAgentHop } from "./collaboration-policy.js";
import { memberSchedulesEvent } from "./member-board-repository.js";
import { findMemberDirectId } from "./channel-service.js";
import { FlowActionError, FlowCardActionService } from "./card-action-service.js";
import { FlowDecisionApplierService } from "./decision-applier.js";
import { createAgentRuntimeFlowPort, createAgentRuntimeFlowMergePort, FlowDeliveryAdapter, type FlowRuntimePort } from "./delivery-adapter.js";
import type { FlowDecisionApplier, FlowLedger, FlowOrchestrator, FlowRoutingIndex, FlowSignals } from "./flow-ports.js";
import { FlowLedgerError } from "./flow-ports.js";
import { batchEntries, batchRangeOf, FlowMailboxService } from "./mailbox-service.js";
import type { FlowMergePort } from "./merge-changes.js";
import { FLOW_RECONCILE_INTERVAL_MS, FlowReconciler, batchIdOfRequest } from "./reconciler.js";





export const FLOW_STATUS_POLL_MS = 1_000;


function defaultStatusPollMs(): number {
  return process.env.NODE_ENV === "test" || process.env.VITEST ? 0 : FLOW_STATUS_POLL_MS;
}
import { delegatedThreadPrefix } from "./work-ledger.js";
import { FlowRunGate, resolveRunCeiling } from "./run-gate-policy.js";
import { FlowSessionProjector, resultCardId } from "./session-projector.js";
import { isSettledThreadStatus } from "./thread-status-policy.js";
import { FlowThreadRepository, type FlowThreadRecord } from "./thread-repository.js";
import { resultKey } from "./thread-result-repository.js";
import { FlowMemberAgentService, type FlowMemberAgentDeps } from "./member-agent-service.js";
import { FlowMemberActivityProjector } from "./member-activity-projector.js";
import { FLOW_MEMBER_SESSION_PREFIX } from "./member-session-service.js";


export interface FlowDispatcherLike {
  start(): Promise<void>;
  stop(): Promise<void>;
  resync(channelId: string): Promise<void>;
}

export interface FlowOrchestratorOptions {
  ledger: FlowLedger;
  signals: FlowSignals;
  
  dispatcher?: FlowDispatcherLike | ((parts: { routingIndex: FlowRoutingIndex; applier: FlowDecisionApplier; members?: FlowMemberAgentService }) => FlowDispatcherLike);
  
  runtime?: FlowRuntimePort;
  
  merge?: FlowMergePort;
  
  listChannels?: () => Promise<FlowChannel[]>;
  
  maxConcurrentRuns?: number;
  reconcileIntervalMs?: number;
  
  statusPollMs?: number;
  
  publishAgentReplies?: boolean;
  defaultProfileId?: string;
  



  memberAgent?: () => boolean;
  directory?: FlowMemberAgentDeps["directory"];
  background?: FlowMemberAgentDeps["background"];
  workspaceDir?: (projectId: string) => string | null;
  workspaceName?: (projectId: string) => string;
  now?: () => string;
  onError?: (scope: string, error: unknown) => void;
  



  digestModel?: FlowDigestModel | null;
}

export interface FlowOrchestratorHandle extends FlowOrchestrator, FlowRoutingIndex {
  readonly applier: FlowDecisionApplier;
  readonly reconciler: FlowReconciler;
  
  readonly members?: FlowMemberAgentService;
  readonly digest: FlowChannelDigestService;
  memberAgentOn(): boolean;
  
  reconcileNow(): Promise<void>;
}

const RECENT_COMPLETED = 10;

const DETAIL_POINTS = 50;

async function defaultListChannels(ledger: FlowLedger): Promise<FlowChannel[]> {
  const { listWorkspaceProjects } = await import("../project-workspace.js");
  const projects = listWorkspaceProjects();
  return (await Promise.all(projects.map((p) => ledger.listChannels(p.id)))).flat();
}

export function createFlowOrchestrator(options: FlowOrchestratorOptions): FlowOrchestratorHandle {
  const { ledger, signals } = options;
  const runtime = options.runtime ?? createAgentRuntimeFlowPort();
  const onError = options.onError ?? (() => undefined);
  const listChannels = options.listChannels ?? (() => defaultListChannels(ledger));
  const repo = new FlowThreadRepository({ ledger, signals });
  const delivery = new FlowDeliveryAdapter(runtime);
  const mailbox = new FlowMailboxService({ repo, delivery, ...(options.now ? { now: options.now } : {}) });
  const gate = new FlowRunGate(() => runtime.listFlowRunSlots(), {
    limitFor: async (channelId) => flowChannelSettings(await ledger.getChannel(channelId)).concurrency,
    ceiling: resolveRunCeiling(options.maxConcurrentRuns),
  });
  const projector = new FlowSessionProjector({ repo, runtime, signals, ...(options.now ? { now: options.now } : {}) });
  
  const activity = new FlowMemberActivityProjector({ runtime, signals, ...(options.now ? { now: options.now } : {}) });
  const publishAgentReplies = options.publishAgentReplies ?? (process.env.NODE_ENV !== "test" && !process.env.VITEST);

  const reconciler = new FlowReconciler({
    repo, runtime, mailbox, projector, gate, listChannels, onError,
    resyncChannel: async (channelId) => { await dispatcher?.resync(channelId); },
    ...(publishAgentReplies ? { publishReply: publishAgentReply } : {}),
    onPollActivity: scheduleStatusCheck,
  });
  const applier = new FlowDecisionApplierService({
    repo, runtime, mailbox, reconciler,
    ...(options.defaultProfileId ? { defaultProfileId: options.defaultProfileId } : {}),
    ...(options.now ? { now: options.now } : {}),
  });
  const cards = new FlowCardActionService({
    repo, runtime, mailbox, reconciler, applier,
    merge: options.merge ?? createAgentRuntimeFlowMergePort(),
    memberAsk: { answer: async (channelId, card, request) => (await members?.answerAsk(channelId, card, request)) ?? false },
  });
  const digest = new FlowChannelDigestService({
    repo, model: options.digestModel ?? null, onError,
    ...(options.now ? { now: options.now } : {}),
  });
  const memberAgentOn = () => Boolean(options.memberAgent?.());
  const members = options.memberAgent?.()
    ? new FlowMemberAgentService({
        repo, runtime, delivery, mailbox, reconciler,
        ...(options.directory ? { directory: options.directory } : {}),
        ...(options.background ? { background: options.background } : {}),
        activity,
        maintenanceChanged: scheduleMemberSweep,
        schedulesChanged(source, agentId) {
          void (async () => {
            const room = await ledger.getChannel(source);
            const direct = room.kind === "direct" ? source : await findMemberDirectId(ledger, agentId);
            if (direct) signals.emitLive(await memberSchedulesEvent(ledger, source, agentId, direct));
          })().catch((error) => onError(`member schedules ${agentId}`, error));
        },
        defaultProfileId: options.defaultProfileId ?? "synax",
        ...(options.workspaceDir ? { workspaceDir: options.workspaceDir } : {}),
        ...(options.workspaceName ? { workspaceName: options.workspaceName } : {}),
        ...(options.now ? { now: options.now } : {}),
        onError,
      })
    : undefined;
  if (members) applier.attachMembers(members, memberAgentOn);

  const bySession = new Map<string, { channelId: string; threadId: string }>();
  const byThread = new Map<string, { channelId: string; sessionId: string }>();

  function indexThread(channelId: string, thread: FlowThread): void {
    const previous = byThread.get(thread.id);
    if (previous && previous.sessionId !== thread.rootSessionId) bySession.delete(previous.sessionId);
    byThread.set(thread.id, { channelId, sessionId: thread.rootSessionId });
    bySession.set(thread.rootSessionId, { channelId, threadId: thread.id });
  }

  const routingIndex: FlowRoutingIndex = {
    async threadIndex(channelId: string): Promise<FlowThread[]> {
      const [local, links] = await Promise.all([
        repo.listThreads(channelId), ledger.listMeta<string>(channelId, delegatedThreadPrefix),
      ]);
      const linked = new Map(links.map(({ key, value }) => [key.slice(delegatedThreadPrefix.length), value]));
      const delegated = await Promise.all([...new Set(linked.values())].map(async (home) =>
        (await repo.listThreads(home)).filter((r) => linked.get(r.view.id) === home)));
      const views = [...local, ...delegated.flat()].map((r) => r.view);
      const active = views.filter((t) => t.status !== "completed");
      const done = views
        .filter((t) => t.status === "completed")
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, RECENT_COMPLETED);
      return [...active, ...done];
    },
  };
  const dispatcher = typeof options.dispatcher === "function" ? options.dispatcher({ routingIndex, applier, ...(members ? { members } : {}) }) : options.dispatcher;

  async function locate(threadId: string): Promise<{ channelId: string; record: FlowThreadRecord }> {
    const target = byThread.get(threadId);
    if (target) {
      const record = await repo.getThread(target.channelId, threadId);
      if (record) return { channelId: target.channelId, record };
    }
    for (const channel of await listChannels()) {
      const record = await repo.getThread(channel.id, threadId);
      if (record) {
        indexThread(channel.id, record.view);
        return { channelId: channel.id, record };
      }
    }
    throw new FlowActionError(`Thread ${threadId} not found.`, "NOT_FOUND");
  }

  async function indexSessions(): Promise<void> {
    for (const channel of await listChannels())
      for (const record of await repo.listThreads(channel.id))
        indexThread(channel.id, record.view);
  }

  async function detail(channelId: string, threadId: string, resultRunId?: string): Promise<FlowThreadDetail> {
    const record = await repo.getThread(channelId, threadId);
    if (!record) throw new FlowActionError(`Thread ${threadId} not found.`, "NOT_FOUND");
    const [box, calls, results, referencedResult] = await Promise.all([
      repo.getMailbox(channelId, threadId),
      runtime.readToolCalls(record.view.rootSessionId).catch(() => []),
      record.memberAgent && !resultRunId ? runtime.listRuns(record.view.rootSessionId).catch(() => []) : [],
      resultRunId ? repo.read<FlowThreadResult>(channelId, resultKey(threadId, resultRunId)) : null,
    ]);
    const mail: FlowThreadDetail["activity"] = box.entries
      .slice(-20)
      .map((e) => ({ at: e.at, text: `${e.index <= box.deliveredThrough ? "已送达" : "待送达"}：${e.text}` }));
    const points = projectActivity(calls, DETAIL_POINTS).points.map(({ at, text, kind, state }) => ({ at, text, kind, state }));
    const activity = [...mail, ...points].sort((a, b) => a.at.localeCompare(b.at));
    const runId = resultRunId ?? results.find((run) => run.status === "completed" || run.status === "failed")?.runId;
    const resultCard = runId ? (await repo.getCard(channelId, resultCardId(threadId, runId)))?.card : undefined;
    return {
      thread: record.view, activity,
      ...(referencedResult ? { resultSessionId: referencedResult.sessionId } : {}),
      ...(resultCard?.kind === "result" ? { resultCard } : {}),
    };
  }

  let statusTimer: ReturnType<typeof setTimeout> | undefined;
  let polling: Promise<void> | undefined;
  let unsubscribe: (() => void) | undefined;
  let unsubscribeAppend: (() => void) | undefined;
  let running = false;
  let sweeping: Promise<void> | undefined;
  type ChannelTimer = { timer: ReturnType<typeof setTimeout>; dueAt: number };
  const digestTimers = new Map<string, ChannelTimer>();
  const memberTimers = new Map<string, ChannelTimer>();
  const channelJobs = new Set<Promise<void>>();
  const memberThreadPasses = new Map<string, Promise<void>>();
  const maintenanceInterval = options.reconcileIntervalMs ?? FLOW_RECONCILE_INTERVAL_MS;

  function scheduleChannelJob(
    timers: Map<string, ChannelTimer>,
    channelId: string,
    job: (channel: FlowChannel) => Promise<number | undefined>,
    delay: number,
  ): void {
    if (!running) return;
    const dueAt = Date.now() + delay;
    const existing = timers.get(channelId);
    if (existing && existing.dueAt <= dueAt) return;
    if (existing) clearTimeout(existing.timer);
    const timer = setTimeout(() => {
      timers.delete(channelId);
      const task = ledger.getChannel(channelId).then(job).then((next) => {
        if (next !== undefined) scheduleChannelJob(timers, channelId, job, next);
      }).catch((error) => {
        if (error instanceof FlowLedgerError && error.code === "NOT_FOUND") return;
        onError(`channel maintenance ${channelId}`, error);
        scheduleChannelJob(timers, channelId, job, maintenanceInterval);
      }).finally(() => channelJobs.delete(task));
      channelJobs.add(task);
    }, Math.min(delay, 2_147_483_647));
    timer.unref?.();
    timers.set(channelId, { timer, dueAt });
  }

  function scheduleMemberSweep(channelId: string, delay = maintenanceInterval): void {
    if (!members) return;
    scheduleChannelJob(memberTimers, channelId, async (channel) => memberAgentOn()
      ? (await members.sweep([channel], maintenanceInterval)).get(channelId) : undefined, delay);
  }

  function scheduleDigest(channelId: string): void {
    scheduleChannelJob(digestTimers, channelId, async (channel) => {
      await digest.refresh(channel);
      return digest.needsRefresh(channel) ? maintenanceInterval : undefined;
    }, maintenanceInterval);
  }

  function scheduleStatusCheck(): void {
    const interval = options.statusPollMs ?? defaultStatusPollMs();
    if (!running || interval <= 0 || statusTimer || polling || !reconciler.hasPollWork()) return;
    statusTimer = setTimeout(() => {
      statusTimer = undefined;
      polling = reconciler.pollUnfinished(afterMemberThread)
        .finally(() => {
          polling = undefined;
          scheduleStatusCheck();
        });
    }, interval);
    statusTimer.unref?.();
  }

  function afterMemberThread(channelId: string, threadId: string): Promise<void> {
    if (!members) return Promise.resolve();
    const existing = memberThreadPasses.get(threadId);
    if (existing) return existing;
    const pass = members.afterThreadReconciled(channelId, threadId).catch((error) => {
      reconciler.recheckAfterError(channelId, threadId);
      onError(`member thread ${threadId}`, error);
    }).finally(() => memberThreadPasses.delete(threadId));
    memberThreadPasses.set(threadId, pass);
    return pass;
  }

  

  const proactiveBudget = new FlowProactiveBudget();
  
  const mergedUpdates = new Map<string, {
    channelId: string;
    threadId: string;
    windowEnd: number;
    hop: number;
    correlationId?: string;
    previousReplyRunId?: string;
    updates: Array<{ agentId: string; runId: string; text: string }>;
  }>();
  const mergeTimers = new Map<string, ReturnType<typeof setTimeout>>();

  
  const flushMergedUpdates = async (key: string): Promise<void> => {
    const timer = mergeTimers.get(key);
    if (timer) clearTimeout(timer);
    mergeTimers.delete(key);
    const bucket = mergedUpdates.get(key);
    if (!bucket || bucket.updates.length === 0) return;
    mergedUpdates.delete(key);
    const members = await repo.ledger.listMembers(bucket.channelId).catch(() => []);
    const nameOf = (agentId: string) => members.find((member) => member.agentId === agentId)?.name ?? agentId;
    const body = bucket.updates
      .map((update, i) => {
        const text = update.text.length > 400 ? `${update.text.slice(0, 400)}…` : update.text;
        return `${i + 1}. ${nameOf(update.agentId)}：${text}`;
      })
      .join("\n\n");
    const speakers = new Set(bucket.updates.map((update) => update.agentId));
    const actor = speakers.size === 1
      ? { kind: "agent" as const, agentId: bucket.updates[0]!.agentId }
      : { kind: "system" as const };
    await repo.append(bucket.channelId, [{
      type: "message.posted",
      actor,
      payload: {
        messageId: `flow_merged_${bucket.threadId}_${bucket.windowEnd}`,
        text: `已合并 ${bucket.updates.length} 条成员主动更新（主动消息预算已用完）：\n\n${body}`,
        to: { threadId: bucket.threadId },
        hop: bucket.hop,
        ...(bucket.correlationId ? { correlationId: bucket.correlationId } : {}),
        mergedCount: bucket.updates.length,
      },
      idempotencyKey: `flow-merged:${bucket.threadId}:${bucket.windowEnd}`,
    }]);
    const reply = bucket.updates.at(-1);
    if (reply) await repo.updateThread(bucket.channelId, bucket.threadId, (record) =>
      record.publishedReplyRunId === bucket.previousReplyRunId ? { ...record, publishedReplyRunId: reply.runId } : undefined);
  };

  async function publishAgentReply(channelId: string, thread: FlowThreadRecord): Promise<boolean> {
    if (memberAgentOn()) return false;
    const { id: threadId, rootSessionId: sessionId, ownerAgentId: agentId } = thread.view;
    const runs = await runtime.listRuns(sessionId);
    const latest = runs[0];
    if (!latest || latest.status !== "completed") return true;
    if (thread.publishedReplyRunId === latest.runId) return false;
    const key = `${channelId}:${threadId}`;
    if (mergedUpdates.get(key)?.updates.some((update) => update.runId === latest.runId)) return false;
    const text = (await runtime.readReply(sessionId, latest.runId))?.trim();
    if (!text) return true;
    
    const [mailbox, channel] = await Promise.all([repo.getMailbox(channelId, threadId), ledger.getChannel(channelId)]);
    const range = batchRangeOf(batchIdOfRequest(latest.requestId) ?? "");
    const entries = range ? batchEntries(mailbox, range) : [];
    const hop = nextAgentHop(hopOfEntries(entries));
    const correlationId = correlationOfEntries(entries) ?? latest.runId;
    if (!proactiveBudget.take(key, flowChannelSettings(channel).budget)) {
      
      const merged = mergedUpdates.get(key) ?? {
        channelId,
        threadId,
        windowEnd: Date.now() + (proactiveBudget.retryInMs(key) || 60_000),
        hop,
        correlationId,
        previousReplyRunId: thread.publishedReplyRunId,
        updates: [],
      };
      merged.updates.push({ agentId, runId: latest.runId, text });
      merged.hop = Math.max(merged.hop, hop);
      mergedUpdates.set(key, merged);
      if (!mergeTimers.has(key)) {
        
        const timer = setTimeout(() => {
          void flushMergedUpdates(key).catch((error) => onError(`merged updates ${threadId}`, error));
        }, Math.max(1_000, proactiveBudget.retryInMs(key)));
        timer.unref?.();
        mergeTimers.set(key, timer);
      }
      return false;
    } else {
      await repo.append(channelId, [{
        type: "message.posted",
        actor: { kind: "agent", agentId },
        payload: {
          messageId: `flow_reply_${threadId}_${latest.runId}`,
          text,
          to: { threadId },
          hop,
          ...(correlationId ? { correlationId } : {}),
        },
        idempotencyKey: `flow-reply:${threadId}:${latest.runId}`,
      }]).catch((error) => {
        if (!(error instanceof FlowLedgerError && error.code === "IDEMPOTENCY_CONFLICT")) throw error;
      });
    }
    await repo.updateThread(channelId, threadId, (current) => ({ ...current, publishedReplyRunId: latest.runId }));
    return false;
  }

  const reconcileNow = async (): Promise<void> => {
    if (sweeping) return sweeping;
    sweeping = (async () => {
      await indexSessions();
      await reconciler.reconcileAll({ unfinishedOnly: true });
      const channels = await listChannels();
      void digest.sweep(channels);
      if (members) {
        for (const channel of channels)
          for (const record of await repo.listThreads(channel.id))
            if (record.memberAgent) await afterMemberThread(channel.id, record.view.id);
        if (memberAgentOn()) {
          for (const [channelId, delay] of await members.sweep(channels, maintenanceInterval)) scheduleMemberSweep(channelId, delay);
        }
      }
    })().finally(() => { sweeping = undefined; });
    return sweeping;
  };

  return {
    applier,
    reconciler,
    ...(members ? { members } : {}),
    digest,
    memberAgentOn,
    reconcileNow,
    threadIndex: routingIndex.threadIndex,

    async start() {
      if (running) return;
      running = true;
      activity.start();
      unsubscribeAppend = signals.onAppend(({ channelId, events }) => {
        scheduleDigest(channelId);
        for (const event of events) {
          if (event.type === "thread.created" || event.type === "thread.updated") {
            const { thread } = event.payload;
            indexThread(channelId, thread);
            if (thread.handoffs?.some((handoff) => handoff.state === "offered")) scheduleMemberSweep(channelId);
          } else if (event.type === "member.joined" || event.type === "member.updated" || event.type === "member.left") {
            scheduleMemberSweep(channelId);
          }
        }
      });
      unsubscribe = projector.watch(async (sessionId) => {
        if (!running) return;
        if (members && sessionId.startsWith(FLOW_MEMBER_SESSION_PREFIX)) {
          await members.onMemberSession(sessionId);
          return;
        }
        const target = bySession.get(sessionId);
        if (!target) return;
        
        const current = await repo.getThread(target.channelId, target.threadId);
        if (current && current.view.rootSessionId !== sessionId) return;
        await reconciler.reconcileThread(target.channelId, target.threadId);
        if (current?.memberAgent) await afterMemberThread(target.channelId, target.threadId);
        
        await reconciler.reconcileQueued();
      }, (sessionId, error) => onError(`session ${sessionId}`, error));
      
      await indexSessions();
      await reconciler.reconcileAll();
      await dispatcher?.start();
      const channels = await listChannels();
      for (const channel of channels) {
        scheduleDigest(channel.id);
        scheduleMemberSweep(channel.id);
      }
      if (members) {
        for (const [threadId, { channelId }] of byThread)
          await afterMemberThread(channelId, threadId);
      }
    },

    async stop() {
      running = false;
      activity.stop();
      if (statusTimer) clearTimeout(statusTimer);
      statusTimer = undefined;
      for (const timers of [memberTimers, digestTimers]) {
        for (const { timer } of timers.values()) clearTimeout(timer);
        timers.clear();
      }
      unsubscribe?.();
      unsubscribe = undefined;
      unsubscribeAppend?.();
      unsubscribeAppend = undefined;
      await polling;
      await Promise.all(channelJobs);
      await Promise.all(memberThreadPasses.values());
      
      await Promise.all([...mergedUpdates.keys()].map((key) => flushMergedUpdates(key))).catch(() => undefined);
      await dispatcher?.stop();
      await sweeping?.catch(() => undefined);
      await digest.idle();
    },

    handleCardAction(channelId: string, cardId: string, request: FlowCardActionRequest): Promise<FlowCardActionResponse> {
      return cards.handle(channelId, cardId, request);
    },

    async controlThread(threadId: string, request: FlowThreadControlRequest): Promise<FlowThreadDetail> {
      const { channelId } = await locate(threadId);
      await applier.applyControl(channelId, threadId, request.control, `act:${request.actionId}`);
      return detail(channelId, threadId);
    },

    



    async discardChannelWork(channelId: string): Promise<number> {
      const records = (await repo.listThreads(channelId)).filter((record) => !isSettledThreadStatus(record.view.status));
      let stopped = 0;
      for (const record of records) {
        const threadId = record.view.id;
        
        try {
          await applier.applyControl(channelId, threadId, "stop", `dissolve:${channelId}:${threadId}`);
          stopped += 1;
        } catch (error) {
          onError(`dissolve stop ${threadId}`, error);
        }
      }
      return stopped;
    },

    async threadDetail(threadId: string, resultRunId?: string): Promise<FlowThreadDetail> {
      const { channelId } = await locate(threadId);
      return detail(channelId, threadId, resultRunId);
    },

    liveValues(channelId: string): FlowLiveEvent[] {
      return [...projector.liveValues(channelId), ...activity.liveValues(channelId)];
    },
  };
}
