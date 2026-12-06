import { decodeRuntimePayload } from '../../../../packages/runtime-protocol/stream.js';
import { randomUUID } from 'node:crypto';
import { normalizeAgentSessionStatus } from './session-projection.js';
import type { AgentRunStreamChunk, AgentSession } from './contracts.js';
import { AgentValidationError } from './runtime-errors.js';
import { runtimeHistory } from './sidecar/runtime-history.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';
import { type RuntimeSessionTailSnapshot } from './sidecar/runtime-facade.js';
import { streamBatchGroups } from './runtime-stream-projection.js';


const SESSION_TAIL_TEXT_POLL_MS = 50;
const SESSION_TAIL_IDLE_POLL_MS = 500;

function sessionTailSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise(resolve => {
    const timer = setTimeout(done, ms);
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    signal?.addEventListener('abort', done, { once: true });
  });
}

const durableProducerId = `runtime-journal:${process.pid}:${randomUUID()}`;
export interface RuntimeStreamRecord {
  sequence: number;
  sessionId: string;
  runId: string;
  chunk: AgentRunStreamChunk;
  state: Pick<AgentSession, 'status' | 'activeRunId' | 'pendingResumeToken' | 'blockedReason' | 'updatedAt'>;
}





function isReplayWindowExpired(error: unknown): error is { retainedFrom: number } {
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'ReplayWindowExpired' &&
    typeof (error as { retainedFrom?: unknown }).retainedFrom === 'number'
  );
}

async function readAuthoritative(sessionId: string, after: number, limit: number, runId?: string): Promise<RuntimeStreamRecord[]> {
  if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 256) throw new AgentValidationError('Invalid stream cursor.');
  const records: RuntimeStreamRecord[] = [];
  let position = after;
  for (let page = 0; page < 64; page++) {
    let events: Awaited<ReturnType<typeof runtimeSessionControl.replayAuthoritative>>;
    try {
      events = await runtimeSessionControl.replayAuthoritative(sessionId, position);
    } catch (error) {
      if (!isReplayWindowExpired(error)) throw error;
      position = Math.max(position, error.retainedFrom - 1);
      continue;
    }
    if (!events.length) break;
    if (events.at(-1)!.sequence <= position) throw new AgentValidationError('Runtime replay cursor did not advance.');
    position = events.at(-1)!.sequence;
    for (const event of events) {
      if (runId && event.runId !== runId) continue;
      try {
        const payload = decodeRuntimePayload(event.payload);
        records.push({ sequence: event.sequence, sessionId, runId: event.runId, chunk: payload.chunk as AgentRunStreamChunk, state: { ...payload.state, status: normalizeAgentSessionStatus(payload.state.status) } });
        if (records.length === limit) return records;
      } catch (error) {
        throw new AgentValidationError(`Invalid sidecar stream payload: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (records.length) break;
  }
  return records;
}


class RuntimeJournal {
  private readonly producerSequences = new Map<string, number>();
  private readonly pending = new Map<string, Promise<void>>();
  private readonly waiters = new Map<string, Set<() => void>>();

  async appendDurable(sessionId: string, runId: string, chunks: AgentRunStreamChunk[]): Promise<void> {
    if (!chunks.length) return;
    const write = (this.pending.get(sessionId) ?? Promise.resolve()).then(async () => {
      const fence = await runtimeSessionControl.streamFence(sessionId, runId);
      for (const group of streamBatchGroups(chunks)) {
        const sequence = (this.producerSequences.get(sessionId) ?? 0) + 1;
        this.producerSequences.set(sessionId, sequence);
        const through = await runtimeSessionControl.appendStreamAuthoritative({
        sessionId, runId, producerId: durableProducerId, producerSequence: sequence,
        ...fence, chunks: group, state: await runtimeSessionControl.authoritativeRecordState(sessionId),
      });
        await runtimeHistory.persistStreamHistory(sessionId, group, through, { defer: true });
      }
      this.notifyCommitted(sessionId);
    });
    this.pending.set(sessionId, write);
    try { await write; }
    finally { if (this.pending.get(sessionId) === write) this.pending.delete(sessionId); }
  }

  async readDurable(sessionId: string, after = 0, limit = 256, runId?: string): Promise<RuntimeStreamRecord[]> {
    return readAuthoritative(sessionId, after, limit, runId);
  }

  
  async observeSessionTail(
    sessionId: string,
    runId: string,
    signal: AbortSignal | undefined,
    onSnapshot: (snapshot: RuntimeSessionTailSnapshot) => void | Promise<void>,
    options: { minPollMs?: number; after?: number; resumeExpired?: boolean } = {},
  ): Promise<void> {
    let after = options.after ?? 0;
    let textAfter = after;
    while (!signal?.aborted) {
      let snapshot: RuntimeSessionTailSnapshot;
      try { snapshot = await runtimeSessionControl.sessionTail({ sessionId, runId, after, textAfter }); }
      catch (error) { if (signal?.aborted) return; throw error; }
      if (signal?.aborted) return;
      if (snapshot.reset) {
        after = options.resumeExpired ? snapshot.resumeAfter ?? 0 : 0;
        textAfter = after;
      } else {
        const last = snapshot.events.at(-1);
        if (last) after = Math.max(after, last.seq);
        
        
        
        
        if (snapshot.text) textAfter = Math.max(textAfter, snapshot.text.to);
        else if (last) textAfter = Math.max(textAfter, last.seq);
      }
      await onSnapshot(snapshot);
      
      if (snapshot.reset && options.resumeExpired && snapshot.resumeAfter !== undefined) continue;
      if (snapshot.state === 'finished') return;
      const cadence = snapshot.state === 'streaming_text' ? SESSION_TAIL_TEXT_POLL_MS : SESSION_TAIL_IDLE_POLL_MS;
      await sessionTailSleep(Math.max(cadence, options.minPollMs ?? 0), signal);
    }
  }

  async snapshotDurable(sessionId: string) {
    return runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
  }

  notifyCommitted(sessionId: string): void { for (const wake of [...(this.waiters.get(sessionId) ?? [])]) wake(); }

  async *observe(sessionId: string, after = 0, signal?: AbortSignal): AsyncGenerator<RuntimeStreamRecord> {
    let cursor = after;
    while (!signal?.aborted) {
      const records = await this.readDurable(sessionId, cursor);
      for (const record of records) { if (signal?.aborted) return; cursor = record.sequence; yield record; }
      if (!records.length) await this.wait(sessionId, signal);
    }
  }

  wait(sessionId: string, signal?: AbortSignal, ms = 150): Promise<void> {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const waiters = this.waiters.get(sessionId) ?? new Set<() => void>();
      const wake = () => { clearTimeout(timer); signal?.removeEventListener('abort', wake); waiters.delete(wake); if (!waiters.size) this.waiters.delete(sessionId); resolve(); };
      waiters.add(wake); this.waiters.set(sessionId, waiters); const timer = setTimeout(wake, ms); signal?.addEventListener('abort', wake, { once: true });
    });
  }

 }

export const runtimeJournal = new RuntimeJournal();
