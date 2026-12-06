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

import { RuntimeStreamWriter, recordRuntimeStream } from '../runtime-stream-writer.js';
import {
  coalesceStreamDeltas,
  MAX_COALESCED_DELTA_BYTES,
} from '../runtime-stream-projection.js';

const step = { id: 'step', runId: 'r', sessionId: 's', index: 1 } as AgentRunStep;
const nextStep = { id: 'step-2', runId: 'r', sessionId: 's', index: 2 } as AgentRunStep;

afterEach(() => {
  vi.clearAllMocks();
});


function submitted(): AgentRunStreamChunk[] {
  return transport.appendStreamAuthoritative.mock.calls.flatMap(
    ([input]) => (input as { chunks: AgentRunStreamChunk[] }).chunks,
  );
}

function thought(index: number): AgentRunStreamChunk {
  return {
    type: 'thought_delta',
    runId: 'r',
    stepId: step.id,
    delta: `think ${index} `,
    thinkingTokens: (index + 1) * 5,
  };
}

it('writes eight same-step thought deltas as one event with the same text and tokens', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  const raw = Array.from({ length: 8 }, (_, index) => thought(index));
  for (const chunk of raw) writer.write(chunk);
  writer.flush();
  await writer.settled();
  const deltas = submitted().filter(chunk => chunk.type === 'thought_delta');
  expect(deltas).toEqual([
    expect.objectContaining({
      type: 'thought_delta',
      runId: 'r',
      stepId: step.id,
      delta: raw.map(chunk => (chunk as { delta: string }).delta).join(''),
      thinkingTokens: 40,
      coalescedCount: 8,
    }),
  ]);
  expect((deltas[0] as { delta: string }).delta).toBe(
    'think 0 think 1 think 2 think 3 think 4 think 5 think 6 think 7 ',
  );
});

it('never folds across steps or delta kinds', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  writer.write({ type: 'thought_delta', runId: 'r', stepId: step.id, delta: 'a', thinkingTokens: 1 });
  writer.write({ type: 'thought_delta', runId: 'r', stepId: step.id, delta: 'b', thinkingTokens: 2 });
  writer.write({ type: 'message_delta', runId: 'r', stepId: step.id, delta: 'c', outputTokens: 3 });
  writer.write({ type: 'message_delta', runId: 'r', stepId: step.id, delta: 'd', outputTokens: 4 });
  writer.write({ type: 'thought_delta', runId: 'r', stepId: nextStep.id, delta: 'e', thinkingTokens: 5 });
  writer.flush();
  await writer.settled();
  expect(submitted().filter(chunk => chunk.type !== 'step_started')).toEqual([
    expect.objectContaining({ stepId: step.id, type: 'thought_delta', delta: 'ab', thinkingTokens: 2, coalescedCount: 2 }),
    expect.objectContaining({ stepId: step.id, type: 'message_delta', delta: 'cd', outputTokens: 4, coalescedCount: 2 }),
    expect.objectContaining({ stepId: nextStep.id, type: 'thought_delta', delta: 'e', thinkingTokens: 5 }),
  ]);
  expect(
    submitted().filter(chunk => !('coalescedCount' in chunk) || chunk.coalescedCount === undefined),
  ).toHaveLength(2);
});

it('does not fold across authoritative batches', async () => {
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  for (let index = 0; index < 4; index++) writer.write(thought(index));
  writer.flush();
  for (let index = 4; index < 8; index++) writer.write(thought(index));
  writer.flush();
  await writer.settled();
  const deltas = submitted().filter(chunk => chunk.type === 'thought_delta') as Array<{
    delta: string;
    thinkingTokens?: number;
    coalescedCount?: number;
  }>;
  expect(deltas.map(chunk => chunk.delta)).toEqual([
    'think 0 think 1 think 2 think 3 ',
    'think 4 think 5 think 6 think 7 ',
  ]);
  expect(deltas.map(chunk => chunk.coalescedCount)).toEqual([4, 4]);
  expect(deltas.map(chunk => chunk.thinkingTokens)).toEqual([20, 40]);
});

it('keeps non-delta frames and lone deltas as single-source frames', () => {
  const frames = coalesceStreamDeltas([
    { type: 'step_started', step },
    { type: 'message_delta', runId: 'r', stepId: step.id, delta: 'only' },
    { type: 'tool_call', runId: 'r', stepId: step.id, toolCall: {} as never },
  ]);
  expect(frames.map(frame => frame.chunk.type)).toEqual(['step_started', 'message_delta', 'tool_call']);
  expect(frames.every(frame => frame.sources.length === 1)).toBe(true);
  expect(frames[1].chunk).toEqual({ type: 'message_delta', runId: 'r', stepId: step.id, delta: 'only' });
});

it('keeps a folded frame inside the single-append text budget', () => {
  const head = 'x'.repeat(MAX_COALESCED_DELTA_BYTES);
  const frames = coalesceStreamDeltas([
    { type: 'message_delta', runId: 'r', stepId: step.id, delta: head },
    { type: 'message_delta', runId: 'r', stepId: step.id, delta: 'tail' },
  ]);
  expect(frames).toHaveLength(2);
  expect(frames.map(frame => (frame.chunk as { delta: string }).delta)).toEqual([head, 'tail']);
});

it('still delivers every live frame while persisting the fold', async () => {
  async function* source(): AsyncGenerator<AgentRunStreamChunk> {
    yield { type: 'step_started', step };
    for (let index = 0; index < 8; index++) yield thought(index);
  }
  const delivered: AgentRunStreamChunk[] = [];
  for await (const chunk of recordRuntimeStream('s', source())) delivered.push(chunk);
  
  expect(delivered).toHaveLength(9);
  expect(delivered.filter(chunk => chunk.type === 'thought_delta')).toHaveLength(8);
  
  expect(submitted().filter(chunk => chunk.type === 'thought_delta')).toHaveLength(1);
});
