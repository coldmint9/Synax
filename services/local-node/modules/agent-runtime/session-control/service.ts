







import { createHash } from 'node:crypto';
import type { AgentRun, AgentSession, ToolCallRecord } from '../contracts.js';
import type { SessionReader } from '../session-query/contracts.js';
import { SessionQueryError } from '../session-query/errors.js';
import {
  sessionStatusOf,
  sessionTitle,
  truncateNullable,
  truncateText,
} from '../session-query/query.js';
import {
  SESSION_WAIT_POLL_MS,
  type SessionControlArgs,
  type SessionControlResult,
  type SessionSendArgs,
  type SessionSendDeliveryOutcome,
  type SessionSendResult,
  type SessionTailQuery,
  type SessionTailResult,
  type SessionTailRun,
  type SessionTailToolCall,
  type SessionWaitQuery,
  type SessionWaitResult,
} from './contracts.js';
import { SessionControlError } from './errors.js';
import { assertSessionControllable, isLiveSession, resolveDelivery } from './policy.js';

const SUMMARY_LIMIT = 200;

export interface SessionCreateInput {
  actorSessionId: string;
  projectId: string;
  prompt: string;
  title?: string;
  model?: string;
}


export interface SessionControlDeps {
  
  reader: SessionReader;
  listRuns(sessionId: string): Promise<AgentRun[]>;
  listToolCalls(sessionId: string): Promise<ToolCallRecord[]>;
  
  inject(sessionId: string, message: string, requestId: string): Promise<boolean>;
  readQueue(sessionId: string): Promise<Array<{ message: string }>>;
  enqueue(sessionId: string, message: string): Promise<void>;
  
  dispatch(sessionId: string): Promise<boolean>;
  stop(target: AgentSession, reason: string): Promise<void>;
  archive(
    target: AgentSession,
    reason: string,
  ): Promise<{ archivedSessionIds: string[]; archivedAt: string }>;
  unarchive(target: AgentSession): Promise<string[]>;
  rename(target: AgentSession, title: string): Promise<void>;
  setPinned(target: AgentSession, pinned: boolean): Promise<void>;
  create(input: SessionCreateInput): Promise<AgentSession>;
  sleep(ms: number, signal?: AbortSignal): Promise<void>;
  now(): number;
}

function tailRun(run: AgentRun): SessionTailRun {
  return {
    id: run.id,
    status: run.status,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    currentStep: run.currentStep,
    model: run.model,
  };
}

function tailToolCall(call: ToolCallRecord): SessionTailToolCall {
  return {
    id: call.id,
    toolId: call.toolId,
    category: call.category,
    status: call.status,
    startedAt: call.startedAt,
    endedAt: call.endedAt,
    inputSummary: truncateText(call.inputSummary || '', SUMMARY_LIMIT),
    outputSummary: truncateNullable(call.outputSummary, SUMMARY_LIMIT),
    error: truncateNullable(call.error, SUMMARY_LIMIT),
  };
}

function compareToolCalls(left: ToolCallRecord, right: ToolCallRecord): number {
  return left.startedAt.localeCompare(right.startedAt) || left.id.localeCompare(right.id);
}







export function provenanceMessage(actor: AgentSession, text: string): string {
  const title = sessionTitle(actor);
  return [`[Message from session ${actor.id}${title ? ` · ${title}` : ''}]`, text.trim()].join('\n');
}

export class SessionControlService {
  constructor(
    private readonly deps: SessionControlDeps,
    private readonly waitPollMs: number = SESSION_WAIT_POLL_MS,
  ) {}

  private async readSession(sessionId: string): Promise<AgentSession> {
    try {
      return await this.deps.reader.getSession(sessionId);
    } catch (error) {
      if (error instanceof SessionQueryError)
        throw new SessionControlError(error.code, error.message, 'failed');
      throw error;
    }
  }

  private async readTarget(
    sessionId: string,
    actor: AgentSession,
    action: SessionControlArgs['action'] | 'send',
  ): Promise<AgentSession> {
    const target = await this.readSession(sessionId);
    assertSessionControllable({ actor, target, action });
    return target;
  }

  
  async tail(query: SessionTailQuery): Promise<SessionTailResult> {
    const session = await this.readSession(query.sessionId);
    if (session.sessionMetadata?.deletedAt)
      throw new SessionControlError('SESSION_NOT_FOUND', `Session ${session.id} was not found.`, 'failed');
    const [runs, calls] = await Promise.all([
      this.deps.listRuns(session.id),
      this.deps.listToolCalls(session.id),
    ]);
    const newestFirst = [...runs].sort(
      (left, right) => right.startedAt.localeCompare(left.startedAt) || right.id.localeCompare(left.id),
    );
    
    
    const requested = query.runId
      ? (newestFirst.find((candidate) => candidate.id === query.runId) ?? null)
      : null;
    if (query.runId && !requested)
      throw new SessionControlError(
        'RUN_NOT_FOUND',
        `Run ${query.runId} was not found in session ${session.id}.`,
        'failed',
      );
    const run =
      requested ??
      newestFirst.find((candidate) => candidate.id === session.activeRunId) ??
      newestFirst[0] ??
      null;
    const scoped = (run ? calls.filter((call) => call.runId === run.id) : calls).sort(compareToolCalls);
    const cursorIndex = query.after ? scoped.findIndex((call) => call.id === query.after) : -1;
    const window = cursorIndex >= 0 ? scoped.slice(cursorIndex + 1) : scoped;
    const page = window.slice(-query.limit);
    return {
      sessionId: session.id,
      title: sessionTitle(session),
      projectId: session.projectId,
      status: sessionStatusOf(session),
      activeRunId: session.activeRunId,
      run: run ? tailRun(run) : null,
      toolCalls: page.map(tailToolCall),
      totalCount: scoped.length,
      truncated: window.length > page.length,
      nextAfter: page.length ? page[page.length - 1].id : (query.after ?? null),
    };
  }

  
  async wait(query: SessionWaitQuery, signal?: AbortSignal): Promise<SessionWaitResult> {
    const ids = [...new Set(query.sessionIds)];
    const settledStates = query.settled ? new Set(query.settled) : null;
    const isSettled = (session: AgentSession) =>
      settledStates ? settledStates.has(sessionStatusOf(session)) : !isLiveSession(session);
    const startedAt = this.deps.now();
    const deadline = startedAt + query.timeoutMs;
    let snapshot = await this.snapshotWait(ids, isSettled);
    while (snapshot.items.some((item) => !item.settled)) {
      const remaining = deadline - this.deps.now();
      if (remaining <= 0) break;
      await this.deps.sleep(Math.min(remaining, this.waitPollMs), signal);
      snapshot = await this.snapshotWait(ids, isSettled);
    }
    return {
      items: snapshot.items,
      missing: snapshot.missing,
      timedOut: snapshot.items.some((item) => !item.settled),
      waitedMs: Math.max(0, this.deps.now() - startedAt),
    };
  }

  private async snapshotWait(
    ids: readonly string[],
    isSettled: (session: AgentSession) => boolean,
  ): Promise<{ items: SessionWaitResult['items']; missing: string[] }> {
    const settled = await Promise.allSettled(ids.map((id) => this.deps.reader.getSession(id)));
    const items: SessionWaitResult['items'] = [];
    const missing: string[] = [];
    for (const [index, result] of settled.entries()) {
      if (result.status === 'fulfilled') {
        if (result.value.sessionMetadata?.deletedAt) {
          missing.push(ids[index]);
          continue;
        }
        const status = sessionStatusOf(result.value);
        items.push({
          id: result.value.id,
          title: sessionTitle(result.value),
          status,
          activeRunId: result.value.activeRunId,
          settled: isSettled(result.value),
        });
        continue;
      }
      if (
        result.reason instanceof SessionQueryError &&
        result.reason.code === 'SESSION_NOT_FOUND'
      ) {
        missing.push(ids[index]);
        continue;
      }
      throw result.reason;
    }
    if (!items.length)
      throw new SessionControlError(
        'SESSION_NOT_FOUND',
        ids.length === 1
          ? `Session ${ids[0]} was not found.`
          : 'None of the requested sessions were found.',
        'failed',
      );
    return { items, missing };
  }

  
  async send(args: SessionSendArgs, actorSessionId: string): Promise<SessionSendResult> {
    const actor = await this.readSession(actorSessionId);
    const target = await this.readTarget(args.sessionId, actor, 'send');
    const message = provenanceMessage(actor, args.text);
    const path = resolveDelivery(target, args.delivery);
    const base = {
      sessionId: target.id,
      title: sessionTitle(target),
      status: sessionStatusOf(target),
      activeRunId: target.activeRunId,
      messageChars: message.length,
    };
    if (path === 'inject') {
      const requestId = `session-send:${actor.id}:${target.id}:${createHash('sha256').update(message).digest('hex')}`;
      const accepted = await this.deps.inject(target.id, message, requestId);
      if (!accepted)
        throw new SessionControlError(
          'TARGET_NOT_RUNNING',
          `The run of session ${target.id} ended before the message arrived; retry with delivery auto or queue.`,
        );
      return { ...base, delivery: 'injected', queueSize: (await this.deps.readQueue(target.id)).length, duplicate: false };
    }
    
    
    const duplicate = (await this.deps.readQueue(target.id)).some((item) => item.message === message);
    let delivery: SessionSendDeliveryOutcome = 'queued';
    if (!duplicate) {
      await this.deps.enqueue(target.id, message);
      delivery = (await this.deps.dispatch(target.id)) ? 'dispatched' : 'queued';
    }
    return { ...base, delivery, queueSize: (await this.deps.readQueue(target.id)).length, duplicate };
  }

  
  async control(args: SessionControlArgs, actorSessionId: string): Promise<SessionControlResult> {
    const actor = await this.readSession(actorSessionId);
    if (args.action === 'create') return this.create(args, actor);
    if (!args.sessionId)
      throw new SessionControlError('SESSION_NOT_FOUND', `sessionId is required for action ${args.action}.`, 'failed');
    const target = await this.readTarget(args.sessionId, actor, args.action);
    switch (args.action) {
      case 'stop': {
        const reason = args.reason ?? `Stopped by session ${actor.id}.`;
        
        if (isLiveSession(target)) await this.deps.stop(target, reason);
        const after = await this.readSession(target.id);
        return {
          action: 'stop',
          sessionId: after.id,
          status: sessionStatusOf(after),
          activeRunId: after.activeRunId,
          reason,
        };
      }
      case 'archive': {
        const archived = await this.deps.archive(
          target,
          args.reason ?? `Archived by session ${actor.id}.`,
        );
        return { action: 'archive', sessionId: target.id, ...archived };
      }
      case 'unarchive':
        return {
          action: 'unarchive',
          sessionId: target.id,
          restoredSessionIds: await this.deps.unarchive(target),
        };
      case 'rename': {
        const title = args.title?.trim();
        
        
        if (!title) throw new Error('title is required for action rename.');
        await this.deps.rename(target, title);
        return { action: 'rename', sessionId: target.id, title };
      }
      case 'pin':
      case 'unpin': {
        const pinned = args.action === 'pin';
        await this.deps.setPinned(target, pinned);
        return { action: args.action, sessionId: target.id, pinned };
      }
      default: {
        
        const unreachable: never = args.action;
        throw new Error(`Unknown session control action: ${String(unreachable)}.`);
      }
    }
  }

  private async create(
    args: SessionControlArgs,
    actor: AgentSession,
  ): Promise<Extract<SessionControlResult, { action: 'create' }>> {
    const prompt = args.prompt?.trim();
    if (!prompt)
      throw new SessionControlError('CREATE_REJECTED', 'prompt is required for action create.', 'failed');
    let session: AgentSession;
    try {
      session = await this.deps.create({
        actorSessionId: actor.id,
        projectId: args.projectId ?? actor.projectId,
        prompt,
        title: args.title?.trim() || undefined,
        model: args.model,
      });
    } catch (error) {
      if (error instanceof SessionControlError) throw error;
      const code = (error as { code?: unknown } | null)?.code;
      throw new SessionControlError(
        'CREATE_REJECTED',
        `The conversation could not be created: ${code ? `${String(code)}: ` : ''}${error instanceof Error ? error.message : String(error)}`,
        'failed',
      );
    }
    return {
      action: 'create',
      sessionId: session.id,
      title: sessionTitle(session),
      projectId: session.projectId,
      status: sessionStatusOf(session),
      activeRunId: session.activeRunId,
    };
  }
}
