import { logger } from '../../infrastructure/runtime/logger.js';
import { randomUUID } from 'node:crypto';
import { nowIso } from './runtime-ids.js';
import type { AgentRunStreamChunk } from './contracts.js';
import { invalidateSessionEnvironment } from './session-environment.js';
import { runtimeHistory } from './sidecar/runtime-history.js';
import { runtimeSessionControl } from './sidecar/runtime-session-control.js';
import { coalesceStreamDeltas, streamBatchGroups } from './runtime-stream-projection.js';
import { StreamByteBudget, streamChunkBytes } from './stream-queue.js';
import { runRealtimeEnabled } from './run-realtime-channel.js';


export const DELTA_FLUSH_MS = 40;





const DELTA_FLUSH_MS_REALTIME = 150;

const DELTA_BATCH_BYTES = 4 * 1024;

const DELTA_BATCH_LIMIT = 1024;
const WRITER_BYTES = 4 * 1024 * 1024;
const writerBudget = new StreamByteBudget(64 * 1024 * 1024);
const capacityWaiters = new Set<() => void>();






export function deltaFlushMs(): number {
  const override = Number(process.env.SYNAX_RUN_DURABLE_FLUSH_MS);
  if (Number.isFinite(override) && override >= DELTA_FLUSH_MS && override <= 1000)
    return Math.trunc(override);
  return runRealtimeEnabled() ? DELTA_FLUSH_MS_REALTIME : DELTA_FLUSH_MS;
}


export class RuntimeStreamWriter {
  private pending: AgentRunStreamChunk[] = [];
  private deltaPending: AgentRunStreamChunk[] = [];
  private deltaPendingBytes = 0;
  private deltaTimer?: ReturnType<typeof setTimeout>;
  private writes = new Set<Promise<void>>();
  private writeFailure?: Error;
  private runStatus?: string;
  private partialContent = '';
  private partialThought = '';
  private partialStepId?: string;
  private partialPublished = false;
  private sidecarProducerSequence = 0;
  private readonly sidecarProducerId = `node:${process.pid}:${randomUUID()}`;
  private sidecarTail: Promise<void> = Promise.resolve();
  private sidecarFence?: Promise<{ epoch: number; revision: number }>;
  private sidecarPending = 0;
  private queuedBytes = 0;
  private byteReleases = new Map<AgentRunStreamChunk, () => void>();
  constructor(private readonly sessionId: string, private runId?: string, private readonly current: () => boolean = () => true) {}

  
  async settled(): Promise<void> {
    await Promise.all(this.writes);
    if (this.writeFailure) throw this.writeFailure;
  }

  
  async writeWithBackpressure(chunk: AgentRunStreamChunk, signal?: AbortSignal): Promise<void> {
    const bytes = streamChunkBytes(chunk);
    if (bytes > WRITER_BYTES) throw new Error('Runtime stream event exceeds its byte budget.');
    while (this.queuedBytes + bytes > WRITER_BYTES || writerBudget.used + bytes > writerBudget.capacity || this.sidecarPending >= 120) {
      signal?.throwIfAborted();
      if (this.writeFailure) throw this.writeFailure;
      this.flush();
      await new Promise<void>((resolve, reject) => {
        const wake = () => { capacityWaiters.delete(wake); signal?.removeEventListener('abort', abort); resolve(); };
        const abort = () => { capacityWaiters.delete(wake); signal?.removeEventListener('abort', abort); reject(signal?.reason); };
        capacityWaiters.add(wake); signal?.addEventListener('abort', abort, { once: true });
        if (signal?.aborted) abort();
      });
    }
    signal?.throwIfAborted();
    this.write(chunk);
  }

  private isCurrent(): boolean { return this.current(); }

  write(chunk: AgentRunStreamChunk): void {
    if (!this.isCurrent()) { this.abandon(); return; }
    if (this.writeFailure) throw this.writeFailure;
    const bytes = streamChunkBytes(chunk);
    if (this.queuedBytes + bytes > WRITER_BYTES || this.byteReleases.has(chunk)) throw new Error('Runtime stream byte budget is full.');
    const release = writerBudget.tryAcquire(bytes);
    if (!release) throw new Error('Global Runtime stream byte budget is full.');
    this.queuedBytes += bytes;
    this.byteReleases.set(chunk, () => {
      this.queuedBytes -= bytes; release();
      for (const wake of [...capacityWaiters]) wake();
    });
    try { this.acceptChunk(chunk, bytes); }
    catch (error) { this.releaseChunk(chunk); throw error; }
  }

  private acceptChunk(chunk: AgentRunStreamChunk, bytes: number): void {
    if ('run' in chunk && chunk.run) this.runStatus = chunk.run.status;
    const isDelta = chunk.type === 'message_delta' || chunk.type === 'thought_delta';
    if (chunk.type === 'step_started' || !isDelta) this.flush();
    if (chunk.type === 'step_started') {
      this.partialStepId = chunk.step.id;
      this.partialContent = '';
      this.partialThought = '';
      this.partialPublished = false;
    }
    if ('stepId' in chunk && chunk.stepId === this.partialStepId) {
      if (chunk.type === 'message_delta') this.partialContent += chunk.delta;
      if (chunk.type === 'thought_delta') this.partialThought += chunk.delta;
      if (chunk.type === 'retry_status' && ['waiting', 'group_wait'].includes(chunk.retry.phase)) { this.partialContent = ''; this.partialThought = ''; }
    }
    if (chunk.type === 'message' && chunk.message.role === 'assistant' && chunk.message.stepId === this.partialStepId)
      this.partialPublished = true;
    const commit: AgentRunStreamChunk[] = [];
    if (!this.runId) {
      if ('run' in chunk && chunk.run) this.runId = chunk.run.id;
      else if ('runId' in chunk) this.runId = chunk.runId;
      else if (chunk.type === 'step_started') this.runId = chunk.step.runId;
      if (!this.runId) { if (this.pending.length >= 64) throw new Error("Run identity was not established before the bounded stream queue filled."); this.pending.push(chunk); return; }
      commit.push(...this.pending);
      this.pending = [];
    }
    if (isDelta) {
      if (commit.length) {
        this.commit(commit);
        commit.length = 0;
      }
      this.deltaPending.push(chunk);
      this.deltaPendingBytes += bytes;
      
      if (this.deltaPendingBytes >= DELTA_BATCH_BYTES || this.deltaPending.length >= DELTA_BATCH_LIMIT)
        this.flush();
      else if (!this.deltaTimer) {
        this.deltaTimer = setTimeout(() => {
          this.deltaTimer = undefined;
          try { this.flush(); } catch (error) {
            this.writeFailure = error instanceof Error ? error : new Error(String(error));
          }
        }, deltaFlushMs());
      }
    } else {
      commit.push(chunk);
      this.commit(commit);
    }
    
    if (chunk.type === 'tool_result' && chunk.toolCall && (chunk.toolCall as { mutability?: string }).mutability === 'write') {
      invalidateSessionEnvironment(this.sessionId);
    }
  }

  
  private commit(chunks: AgentRunStreamChunk[]): void {
    const runId = this.runId;
    if (!runId || chunks.length === 0) return;
    try {
      if (this.writeFailure) throw this.writeFailure;
      
      const frames = coalesceStreamDeltas(chunks);
      const sources = new Map<AgentRunStreamChunk, AgentRunStreamChunk[]>(
        frames.map(frame => [frame.chunk, frame.sources]),
      );
      const groups = streamBatchGroups(frames.map(frame => frame.chunk));
      if (this.sidecarPending + groups.length > 128) throw new Error('Runtime sidecar stream queue is full.');
      
      for (const group of groups)
        this.enqueueSidecar(runId, group, group.flatMap(chunk => sources.get(chunk) ?? [chunk]));
    } catch (error) { for (const chunk of chunks) this.releaseChunk(chunk); throw error; }
  }

  private enqueueSidecar(runId: string, chunks: AgentRunStreamChunk[], releases: AgentRunStreamChunk[] = chunks): void {
    if (this.sidecarPending >= 128) {
      throw new Error('Runtime sidecar stream queue is full.');
    }
    const producerSequence = ++this.sidecarProducerSequence;
    this.sidecarPending++;
    const write = this.sidecarTail.then(async () => {
      if (this.writeFailure) throw this.writeFailure;
      if (!this.isCurrent()) return;
      this.sidecarFence ??= runtimeSessionControl.streamFence(this.sessionId, runId);
      const fence = await this.sidecarFence;
      const state = await runtimeSessionControl.authoritativeRecordState(this.sessionId);
      const input = { sessionId: this.sessionId, runId, producerId: this.sidecarProducerId,
        producerSequence, ...fence, chunks, state };
      const through = await runtimeSessionControl.appendStreamAuthoritative(input);
      await runtimeHistory.persistStreamHistory(this.sessionId, chunks, through, { defer: true });
    }).catch(error => {
      this.writeFailure = error instanceof Error ? error : new Error(String(error));
      logger.error({ sessionId: this.sessionId, runId, error: this.writeFailure.message }, '[runtime-sidecar] authoritative stream stopped');
    }).finally(() => {
      this.sidecarPending--; this.writes.delete(write);
      for (const chunk of releases) this.releaseChunk(chunk);
      for (const wake of [...capacityWaiters]) wake();
    });
    this.sidecarTail = write;
    
    this.writes.add(write);
  }

  async prepareFinish(): Promise<void> {
    await this.settled();
  }

  finish(): void {
    if (!this.isCurrent()) { this.abandon(); return; }
    if (!this.runId || !this.partialStepId || (!this.partialContent && !this.partialThought) || this.partialPublished ||
        !['interrupted', 'cancelled', 'failed'].includes(this.runStatus ?? '')) return;
    this.write({
      type: 'message',
      message: {
        id: `msg_partial_${this.runId}_${this.partialStepId}`, sessionId: this.sessionId, runId: this.runId,
        stepId: this.partialStepId, role: 'assistant', content: this.partialContent,
        createdAt: nowIso(), metadata: { source: 'runtime_partial', partial: true, runId: this.runId, stepId: this.partialStepId, thought: this.partialThought },
      },
    });
  }

  abandon(): void {
    for (const chunk of [...this.pending, ...this.deltaPending]) this.releaseChunk(chunk);
    this.pending = [];
    this.deltaPending = [];
    this.deltaPendingBytes = 0;
    if (this.deltaTimer) clearTimeout(this.deltaTimer);
    this.deltaTimer = undefined;
  }

  private releaseChunk(chunk: AgentRunStreamChunk): void {
    const release = this.byteReleases.get(chunk);
    this.byteReleases.delete(chunk); release?.();
  }

  flush(): void {
    if (!this.isCurrent()) { this.abandon(); return; }
    if (this.deltaTimer) {
      clearTimeout(this.deltaTimer);
      this.deltaTimer = undefined;
    }
    if (this.deltaPending.length) {
      const deltas = this.deltaPending;
      this.deltaPending = [];
      this.deltaPendingBytes = 0;
      this.commit(deltas);
    }
  }
}

export async function* recordRuntimeStream(sessionId: string, source: AsyncGenerator<AgentRunStreamChunk>): AsyncGenerator<AgentRunStreamChunk> {
  const writer = new RuntimeStreamWriter(sessionId);
  try { for await (const chunk of source) { await writer.writeWithBackpressure(chunk); yield chunk; } }
  finally { writer.flush(); await writer.settled(); await writer.prepareFinish(); writer.finish(); await writer.settled(); }
}
