





















import type { FlowChannel } from "../../../../packages/contracts/flow.js";
import { FlowLedgerError } from "./flow-ports.js";
import { resolveFlowThreadMode } from "./decision-applier.js";
import {
  classifyRuntimeError,
  describeError,
  flowRequestId,
  FlowRuntimeError,
  type FlowRunInfo,
  type FlowRuntimePort,
  type FlowSessionSnapshot,
} from "./delivery-adapter.js";
import { FlowMailboxService, pendingEntries } from "./mailbox-service.js";
import type { FlowRunGate } from "./run-gate-policy.js";
import type { FlowSessionProjector } from "./session-projector.js";
import type { FlowMailbox, FlowMailItem, FlowThreadRecord, FlowThreadRepository } from "./thread-repository.js";
import type { FlowSessionState } from "./thread-status-policy.js";

export const FLOW_RECONCILE_INTERVAL_MS = 15_000;

export const FLOW_MAX_BATCH_FAILURES = 3;

export const FLOW_SWEEP_BACKOFF_BASE_MS = 2_000;
export const FLOW_SWEEP_BACKOFF_MAX_MS = 5 * 60_000;

export const FLOW_STATUS_POLL_THREADS = 32;
const REPLY_RECOVERY_MS = 60_000;
const WATCHED_STATES = new Set(["running", "queued", "stopping", "waiting_permission", "waiting_input"]);

const RETRY_MARK = ":retry";


const ACCEPTS_TURN: ReadonlySet<FlowSessionState> = new Set(["idle", "completed", "failed"]);

const STOPPED: ReadonlySet<FlowSessionState> = new Set(["paused", "cancelled", "interrupted"]);

export function sessionAccepts(state: FlowSessionState, entries: FlowMailItem[]): boolean {
  if (state === null) return false;
  if (ACCEPTS_TURN.has(state)) return true;
  return STOPPED.has(state) && entries.some((e) => e.wake);
}


export function batchIdOfRequest(requestId: string | undefined): string | null {
  if (!requestId?.startsWith("flow:")) return null;
  const rest = requestId.slice("flow:".length);
  const mark = rest.indexOf(RETRY_MARK);
  return mark === -1 ? rest : rest.slice(0, mark);
}


export function consecutiveBatchFailures(runs: FlowRunInfo[]): { batchId: string | null; failures: number } {
  const newest = runs[0];
  const batchId = batchIdOfRequest(newest?.requestId);
  if (!batchId) return { batchId: null, failures: 0 };
  let failures = 0;
  for (const run of runs) {
    if (batchIdOfRequest(run.requestId) !== batchId || run.status !== "failed") break;
    failures += 1;
  }
  return { batchId, failures };
}

export interface FlowReconcilerDeps {
  repo: FlowThreadRepository;
  runtime: FlowRuntimePort;
  mailbox: FlowMailboxService;
  projector: FlowSessionProjector;
  gate: FlowRunGate;
  
  listChannels: () => Promise<FlowChannel[]>;
  
  resyncChannel?: (channelId: string) => Promise<void>;
  
  publishReply?: (channelId: string, record: FlowThreadRecord) => Promise<boolean>;
  onPollActivity?: () => void;
  onError?: (scope: string, error: unknown) => void;
  
  now?: () => number;
}

export interface FlowReconcileOptions {
  
  force?: boolean;
}

export class FlowReconciler {
  private readonly locks = new Map<string, Promise<void>>();
  





  private readonly sweepFailures = new Map<string, { failures: number; retryAt: number }>();
  private readonly watched = new Map<string, string>();
  private readonly queued = new Map<string, string>();
  private readonly pendingReplies = new Map<string, number>();
  




  private admission: Promise<unknown> = Promise.resolve();

  private admit<T>(task: () => Promise<T>): Promise<T> {
    const run = this.admission.catch(() => undefined).then(task);
    this.admission = run.catch(() => undefined);
    return run;
  }

  constructor(private readonly deps: FlowReconcilerDeps) {}

  
  private exclusive<T>(threadId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.locks.get(threadId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const tail = run.then(() => undefined, () => undefined);
    this.locks.set(threadId, tail);
    void tail.then(() => {
      if (this.locks.get(threadId) === tail) this.locks.delete(threadId);
    });
    return run;
  }

  reconcileThread(channelId: string, threadId: string, options: FlowReconcileOptions = {}): Promise<void> {
    return this.exclusive(threadId, async () => {
      try {
        await this.pass(channelId, threadId, options);
        this.sweepFailures.delete(threadId);
      } catch (error) {
        this.recheckAfterError(channelId, threadId);
        throw error;
      }
    });
  }

  
  async reconcileAll(options: { unfinishedOnly?: boolean } = {}): Promise<void> {
    const channels = await this.deps.listChannels();
    for (const channel of channels) {
      try {
        if (this.deps.resyncChannel) await this.deps.resyncChannel(channel.id);
        const threads = await this.deps.repo.listThreads(channel.id);
        for (const record of threads) {
          const threadId = record.view.id;
          if (this.backingOff(threadId)) continue;
          try {
            if (options.unfinishedOnly && (await this.isSettled(channel.id, record))) continue;
            await this.reconcileThread(channel.id, threadId);
          } catch (error) {
            this.deps.onError?.(`thread ${threadId}`, error);
          }
        }
      } catch (error) {
        
        this.deps.onError?.(`channel ${channel.id}`, error);
      }
    }
  }

  hasPollWork(): boolean {
    return this.watched.size > 0;
  }

  recheckAfterError(channelId: string, threadId: string): void {
    this.recordSweepFailure(threadId);
    this.watched.set(threadId, channelId);
    this.deps.onPollActivity?.();
  }

  
  async pollUnfinished(afterThread?: (channelId: string, threadId: string) => Promise<void>): Promise<void> {
    const targets: Array<[string, string]> = [];
    for (const target of this.watched) {
      targets.push(target);
      if (targets.length >= FLOW_STATUS_POLL_THREADS) break;
    }
    for (const [threadId, channelId] of targets) {
      if (!this.watched.delete(threadId)) continue;
      this.watched.set(threadId, channelId);
      if (this.locks.has(threadId) || this.backingOff(threadId)) continue;
      try {
        await this.reconcileThread(channelId, threadId);
        await afterThread?.(channelId, threadId);
      } catch (error) {
        this.deps.onError?.(`thread ${threadId}`, error);
      }
    }
  }

  private backingOff(threadId: string): boolean {
    const state = this.sweepFailures.get(threadId);
    return !!state && (this.deps.now ?? Date.now)() < state.retryAt;
  }

  private recordSweepFailure(threadId: string): void {
    const failures = (this.sweepFailures.get(threadId)?.failures ?? 0) + 1;
    const delay = Math.min(FLOW_SWEEP_BACKOFF_BASE_MS * 2 ** (failures - 1), FLOW_SWEEP_BACKOFF_MAX_MS);
    this.sweepFailures.set(threadId, { failures, retryAt: (this.deps.now ?? Date.now)() + delay });
  }

  
  private async isSettled(channelId: string, record: FlowThreadRecord): Promise<boolean> {
    if (this.watched.has(record.view.id) || record.view.status !== "completed" || record.publishedRevision < record.view.revision) return false;
    const box = await this.deps.repo.getMailbox(channelId, record.view.id);
    if (box.inflight || box.blocked || pendingEntries(box).length > 0) return false;
    if (!record.memberAgent) return !this.deps.publishReply || Boolean(record.publishedReplyRunId);
    const [latest] = await this.deps.runtime.listRuns(record.view.rootSessionId);
    return !latest || record.memberAgent.settledRuns.includes(latest.runId);
  }

  
  async reconcileQueued(): Promise<void> {
    for (const [threadId, channelId] of this.queued) {
      if (this.locks.has(threadId) || this.backingOff(threadId)) continue;
      await this.reconcileThread(channelId, threadId).catch((error) => this.deps.onError?.(`thread ${threadId}`, error));
    }
  }

  

  private async pass(channelId: string, threadId: string, options: FlowReconcileOptions): Promise<void> {
    let record = await this.deps.repo.getThread(channelId, threadId).catch((error) => {
      if (error instanceof FlowLedgerError && error.code === "NOT_FOUND") return null;
      throw error;
    });
    if (!record) {
      this.watched.delete(threadId);
      this.queued.delete(threadId);
      this.pendingReplies.delete(threadId);
      return;
    }
    const sessionId = record.view.rootSessionId;
    let session = await this.deps.runtime.getSession(sessionId);

    if (!session) {
      record = await this.ensureSession(channelId, record);
      session = await this.deps.runtime.getSession(sessionId);
    } else if (!record.sessionCreated) {
      record = (await this.deps.repo.updateThread(channelId, threadId, (r) => (r.sessionCreated ? undefined : { ...r, sessionCreated: true }))) ?? record;
    }
    
    if (session || record.sessionError) await this.deps.repo.publishThread(channelId, threadId);

    let failureNote: string | undefined;
    if (session) {
      await this.admit(() => this.deps.mailbox.pump(channelId, threadId, {
        sessionId, ownerAgentId: record!.view.ownerAgentId,
        canStart: async (_batch, entries) => {
          const current = (await this.deps.runtime.getSession(sessionId))?.status ?? null;
          if (options.force && current !== null && (ACCEPTS_TURN.has(current) || STOPPED.has(current))) return true;
          if (!sessionAccepts(current, entries)) return false;
          return !(await this.deps.gate.state(channelId)).full;
        },
      }));
      session = (await this.deps.runtime.getSession(sessionId)) ?? session;
      failureNote = await this.admit(() => this.retryFailedBatch(channelId, record!, session!));
      session = (await this.deps.runtime.getSession(sessionId)) ?? session;
    }

    const mailbox = await this.deps.repo.getMailbox(channelId, threadId);
    const hasPending = pendingEntries(mailbox).length > 0;
    const gateFull = hasPending && (await this.deps.gate.state(channelId)).full;
    const fresh = (await this.deps.repo.getThread(channelId, threadId)) ?? record;
    const sessionLost = !session && fresh.sessionError ? fresh.sessionError : undefined;
    await this.deps.projector.project({
      channelId, record: fresh, session, mailbox, gateFull,
      ...(failureNote ? { failureNote } : {}),
      ...(sessionLost ? { sessionLost } : {}),
    });
    const replyPending = session?.status === "completed" && session.swarm !== "running" && !fresh.memberAgent
      && await this.deps.publishReply?.(channelId, fresh);
    const now = (this.deps.now ?? Date.now)();
    if (replyPending && !this.pendingReplies.has(threadId)) this.pendingReplies.set(threadId, now + REPLY_RECOVERY_MS);
    if (!replyPending) this.pendingReplies.delete(threadId);
    const waitingForSlot = hasPending && !mailbox.blocked && !mailbox.inflight && gateFull;
    if (waitingForSlot) this.queued.set(threadId, channelId);
    else this.queued.delete(threadId);
    if (waitingForSlot || mailbox.inflight || (hasPending && !mailbox.blocked && !STOPPED.has(session?.status ?? null))
      || session?.swarm === "running" || WATCHED_STATES.has(session?.status ?? "")
      || (this.pendingReplies.get(threadId) ?? 0) > now) {
      this.watched.set(threadId, channelId);
      this.deps.onPollActivity?.();
    } else {
      this.watched.delete(threadId);
    }
  }

  
  private async ensureSession(channelId: string, record: FlowThreadRecord): Promise<FlowThreadRecord> {
    const threadId = record.view.id;
    if (record.sessionError) {
      await this.deps.mailbox.block(channelId, threadId, record.sessionError);
      return record;
    }
    const mailbox = await this.deps.repo.getMailbox(channelId, threadId);
    
    const continuing = record.view.sessionChain?.some((l) => l.sessionId === record.view.rootSessionId && l.state === "preparing");
    if (!continuing && (record.sessionCreated || mailbox.deliveredThrough > 0)) {
      
      const reason = "会话已不存在（可能被删除或归档），无法继续送达。";
      return this.markSessionError(channelId, record, reason);
    }
    try {
      
      
      const owner = (await this.deps.repo.ledger.listMembers(channelId)).find((m) => m.agentId === record.view.ownerAgentId);
      await this.deps.runtime.createSession({
        sessionId: record.view.rootSessionId,
        projectId: record.projectId,
        profileId: record.profileId,
        prompt: record.prompt,
        mode: resolveFlowThreadMode(owner, record.view.mode),
        metadata: { flow: {
          channelId, threadId, agentId: record.view.ownerAgentId,
          ...(record.assembly ? { assembly: record.assembly } : {}),
          ...(record.memberAgent?.marker ?? {}),
        } },
        ...(record.memberAgent?.workDir ? { workDir: record.memberAgent.workDir } : {}),
        
        ...(record.sessionConfig ? { config: record.sessionConfig } : {}),
      });
      return (await this.deps.repo.updateThread(channelId, threadId, (r) => (r.sessionCreated ? undefined : { ...r, sessionCreated: true }))) ?? record;
    } catch (error) {
      if ((error instanceof FlowRuntimeError && error.definite) || classifyRuntimeError(error) === "definite")
        return this.markSessionError(channelId, record, `无法创建会话：${describeError(error)}`);
      
      this.deps.onError?.(`create session ${record.view.rootSessionId}`, error);
      return record;
    }
  }

  private async markSessionError(channelId: string, record: FlowThreadRecord, reason: string): Promise<FlowThreadRecord> {
    const next = (await this.deps.repo.updateThread(channelId, record.view.id, (r) => (r.sessionError ? undefined : { ...r, sessionError: reason }))) ?? record;
    await this.deps.mailbox.block(channelId, record.view.id, next.sessionError ?? reason);
    return next;
  }

  





  private async retryFailedBatch(channelId: string, record: FlowThreadRecord, session: FlowSessionSnapshot): Promise<string | undefined> {
    if (session.status !== "failed") return undefined;
    const mailbox: FlowMailbox = await this.deps.repo.getMailbox(channelId, record.view.id);
    if (mailbox.inflight || mailbox.blocked || pendingEntries(mailbox).length) return undefined;
    const runs = await this.deps.runtime.listRuns(record.view.rootSessionId);
    const { batchId, failures } = consecutiveBatchFailures(runs);
    if (!batchId || failures === 0) return undefined;
    if (failures >= FLOW_MAX_BATCH_FAILURES)
      return `同一批内容连续 ${failures} 次导致会话失败，已停止自动重试。${session.blockedReason ? `原因：${session.blockedReason}` : ""}`.trim();
    if ((await this.deps.gate.state(channelId)).full) return undefined;
    const origin = originOfBatch(mailbox, batchId);
    try {
      await this.deps.runtime.submit(record.view.rootSessionId, null, `${flowRequestId(batchId)}${RETRY_MARK}${failures}`, {
        origin,
        mode: "continue",
      });
    } catch (error) {
      if (classifyRuntimeError(error) !== "busy") this.deps.onError?.(`retry ${batchId}`, error);
    }
    return undefined;
  }
}


function originOfBatch(mailbox: FlowMailbox, batchId: string): FlowMailItem["origin"] {
  const range = batchId.slice(batchId.lastIndexOf(":") + 1);
  const from = Number.parseInt(range.split("-")[0] ?? "", 10);
  return mailbox.entries.find((e) => e.index === from)?.origin ?? "agent";
}
