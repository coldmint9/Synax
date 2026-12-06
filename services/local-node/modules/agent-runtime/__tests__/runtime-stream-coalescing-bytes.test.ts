import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, expect, it, vi } from 'vitest';
import type { AgentRunStreamChunk, AgentRunStep } from '../contracts.js';

const transport = vi.hoisted(() => ({
  streamFence: vi.fn(async () => ({ epoch: 4, revision: 2 })),
  authoritativeRecordState: vi.fn(async () => ({
    status: 'running',
    activeRunId: 'r',
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: '2026-11-02T00:00:00.000Z',
  })),
  appendStreamAuthoritative: vi.fn(
    async (_input: { producerSequence: number; chunks: AgentRunStreamChunk[] }) => 1,
  ),
  persistStreamHistory: vi.fn(async () => {}),
}));
vi.mock('../sidecar/runtime-facade.js', () => ({ runtimeFacade: transport }));
vi.mock('../session-environment.js', () => ({ invalidateSessionEnvironment: vi.fn() }));

import { RuntimeStreamWriter } from '../runtime-stream-writer.js';

const step = { id: 'step', runId: 'r', sessionId: 's', index: 1 } as AgentRunStep;

const DATA_ROOT = mkdtempSync(join(tmpdir(), 'synax-coalescing-'));

afterAll(() => {
  rmSync(DATA_ROOT, { recursive: true, force: true });
});
afterEach(() => {
  vi.clearAllMocks();
});






function eventsBytes(sessionId: string, frames: AgentRunStreamChunk[]): number {
  const directory = join(DATA_ROOT, 'runtime-sidecar', 'jsonl', 'sessions', sessionId, 'events-v2', '000000');
  mkdirSync(directory, { recursive: true });
  const state = {
    status: 'running',
    activeRunId: 'r',
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: '2026-11-02T00:00:00.000Z',
  };
  const path = join(directory, 'evts.000000');
  writeFileSync(path, frames.map(chunk => `${JSON.stringify({ schema: 1, chunk, state })}\n`).join(''));
  return statSync(path).size;
}

it('writes at least 35% fewer events-v2 bytes for the same 1000 small deltas', async () => {
  const raw: AgentRunStreamChunk[] = Array.from({ length: 1000 }, (_, index) => ({
    type: 'message_delta',
    runId: 'r',
    stepId: step.id,
    delta: String.fromCharCode(97 + (index % 26)),
    outputTokens: index + 1,
  }));
  
  const before = eventsBytes('before-coalescing', raw);
  const writer = new RuntimeStreamWriter('s', 'r');
  writer.write({ type: 'step_started', step });
  for (const chunk of raw) writer.write(chunk);
  writer.flush();
  await writer.settled();
  const frames = transport.appendStreamAuthoritative.mock.calls
    .flatMap(([input]) => (input as { chunks: AgentRunStreamChunk[] }).chunks)
    .filter(chunk => chunk.type === 'message_delta');
  const after = eventsBytes('after-coalescing', frames);
  
  expect(frames.length).toBeGreaterThan(0);
  expect(frames.length).toBeLessThanOrEqual(125);
  expect(frames.every(chunk => ((chunk as { coalescedCount?: number }).coalescedCount ?? 0) > 0)).toBe(true);
  expect(frames.map(chunk => (chunk as { delta: string }).delta).join('')).toBe(
    raw.map(chunk => (chunk as { delta: string }).delta).join(''),
  );
  expect(1 - after / before).toBeGreaterThanOrEqual(0.35);
});
