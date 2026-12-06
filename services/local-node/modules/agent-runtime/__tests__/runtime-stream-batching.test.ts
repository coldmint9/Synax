import { afterEach, expect, it, vi } from 'vitest';
import type { AgentRunStreamChunk, AgentRunStep } from '../contracts.js';

const transport = vi.hoisted(() => ({
  streamFence: vi.fn(async () => ({ epoch: 4, revision: 2 })),
  authoritativeRecordState: vi.fn(async () => ({
    status: 'running',
    activeRunId: 'r',
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: 'now',
  })),
  appendStreamAuthoritative: vi.fn(
    async (_input: { producerSequence: number; chunks: AgentRunStreamChunk[] }) => 1,
  ),
  persistStreamHistory: vi.fn(async () => {}),
}));
vi.mock('../sidecar/runtime-facade.js', () => ({ runtimeFacade: transport }));
vi.mock('../session-environment.js', () => ({ invalidateSessionEnvironment: vi.fn() }));

import { DELTA_FLUSH_MS, RuntimeStreamWriter, deltaFlushMs } from '../runtime-stream-writer.js';
import { streamChunkBytes } from '../stream-queue.js';

const step = { id: 'step', runId: 'r', sessionId: 's', index: 1 } as AgentRunStep;

afterEach(() => {
  vi.clearAllMocks();
  delete process.env.SYNAX_RUN_DURABLE_FLUSH_MS;
  delete process.env.SYNAX_RUN_REALTIME_CHANNEL;
});

function submitted(): AgentRunStreamChunk[] {
  return transport.appendStreamAuthoritative.mock.calls.flatMap(
    ([input]) => (input as { chunks: AgentRunStreamChunk[] }).chunks,
  );
}

function delta(text: string): AgentRunStreamChunk {
  return { type: 'message_delta', runId: 'r', stepId: step.id, delta: text };
}

function deltas(): AgentRunStreamChunk[] {
  return submitted().filter(chunk => chunk.type === 'message_delta');
}

it('keeps small deltas pending instead of appending every eight frames', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  const chunks = Array.from({ length: 8 }, () => delta('tok '));
  const pending = chunks.reduce((sum, chunk) => sum + streamChunkBytes(chunk), 0);
  expect(pending).toBeLessThan(4 * 1024);

  for (const chunk of chunks) writer.write(chunk);
  await writer.settled();
  
  expect(deltas()).toHaveLength(0);

  writer.flush();
  await writer.settled();
  const frames = deltas();
  expect(frames).toHaveLength(1);
  expect((frames[0] as { delta: string }).delta).toBe('tok '.repeat(8));
});

it('appends as soon as the pending bytes reach the batch budget', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  const chunk = delta('x'.repeat(4 * 1024));
  expect(streamChunkBytes(chunk)).toBeGreaterThanOrEqual(4 * 1024);

  writer.write(chunk);
  await writer.settled();
  expect(deltas()).toHaveLength(1);
});

it('flushes a non-delta frame immediately even with deltas pending', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  writer.write(delta('a'));
  writer.write({ type: 'tool_call', runId: 'r', stepId: step.id, toolCall: {} as never });
  await writer.settled();

  const kinds = submitted().map(chunk => chunk.type);
  expect(kinds).toEqual(['step_started', 'message_delta', 'tool_call']);
});

it('widens the durable window only while the realtime channel is on', () => {
  expect(deltaFlushMs()).toBeGreaterThan(DELTA_FLUSH_MS);
  process.env.SYNAX_RUN_REALTIME_CHANNEL = '0';
  expect(deltaFlushMs()).toBe(DELTA_FLUSH_MS);
  process.env.SYNAX_RUN_DURABLE_FLUSH_MS = '250';
  expect(deltaFlushMs()).toBe(250);
  process.env.SYNAX_RUN_DURABLE_FLUSH_MS = '5';
  expect(deltaFlushMs()).toBe(40);
});
