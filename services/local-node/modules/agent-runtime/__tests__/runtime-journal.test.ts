import { afterEach, expect, it, vi } from 'vitest';
const sidecar = vi.hoisted(() => ({
  streamFence: vi.fn(async () => ({ epoch: 1, revision: 0 })),
  authoritativeRecordState: vi.fn(async () => ({ status: 'running', activeRunId: 'r', pendingResumeToken: null, blockedReason: null, updatedAt: 'now' })),
  appendStreamAuthoritative: vi.fn(async (_input: { producerSequence: number }) => 17),
  persistStreamHistory: vi.fn(async () => {}),
  uiSnapshotAuthoritative: vi.fn(),
  replayAuthoritative: vi.fn(),
  sessionTail: vi.fn(),
}));
vi.mock('../sidecar/runtime-facade.js', () => ({ runtimeFacade: sidecar }));
import { runtimeJournal } from '../runtime-journal.js';
import type { RuntimeSessionTailSnapshot } from '../sidecar/runtime-facade.js';
afterEach(() => vi.clearAllMocks());
it('serializes concurrent producer writes and persists history before acknowledging', async () => {
  const chunk = { type: 'message_delta' as const, runId: 'r', stepId: 'step', delta: 'hello' };
  await Promise.all([runtimeJournal.appendDurable('s', 'r', [chunk]), runtimeJournal.appendDurable('s', 'r', [chunk])]);
  expect(sidecar.appendStreamAuthoritative.mock.calls.map(([input]) => input.producerSequence)).toEqual([1, 2]);
  expect(sidecar.persistStreamHistory).toHaveBeenCalledTimes(2);
});
it('propagates a durable append failure rather than producing a Node replay record', async () => {
  sidecar.appendStreamAuthoritative.mockRejectedValueOnce(new Error('Rust offline'));
  await expect(runtimeJournal.appendDurable('failed', 'r', [{ type: 'done', sessionId: 'failed', runId: 'r' }])).rejects.toThrow('Rust offline');
  expect(sidecar.persistStreamHistory).not.toHaveBeenCalled();
});
it('has no synchronous replay backend', () => {
  for (const name of ['append', 'appendBatch', 'read', 'cursor', 'snapshot']) expect(runtimeJournal).not.toHaveProperty(name);
});
it('polls a run tail with advancing cursors and stops when the run finishes', async () => {
  sidecar.sessionTail
    .mockResolvedValueOnce({ runId: 'r', state: 'streaming_text', events: [{ seq: 2, kind: 'message_delta' }], text: { from: 0, to: 3, delta: 'abc' } })
    .mockResolvedValueOnce({ runId: 'r', state: 'finished', events: [{ seq: 3, kind: 'done' }] });
  const seen: RuntimeSessionTailSnapshot[] = [];
  await runtimeJournal.observeSessionTail('s', 'r', undefined, snapshot => { seen.push(snapshot); });
  expect(sidecar.sessionTail.mock.calls).toEqual([
    [{ sessionId: 's', runId: 'r', after: 0, textAfter: 0 }],
    [{ sessionId: 's', runId: 'r', after: 2, textAfter: 3 }],
  ]);
  expect(seen.map(snapshot => snapshot.state)).toEqual(['streaming_text', 'finished']);
});
it('restarts the tail cursors after a reset', async () => {
  sidecar.sessionTail
    .mockResolvedValueOnce({ runId: 'r', state: 'working', events: [{ seq: 7, kind: 'tool_result' }] })
    .mockResolvedValueOnce({ runId: 'r', state: 'working', events: [], reset: true })
    .mockResolvedValueOnce({ runId: 'r', state: 'finished', events: [] });
  const seen: RuntimeSessionTailSnapshot[] = [];
  await runtimeJournal.observeSessionTail('s', 'r', undefined, snapshot => { seen.push(snapshot); });
  
  
  
  expect(sidecar.sessionTail.mock.calls.map(([input]) => [input.after, input.textAfter])).toEqual([[0, 0], [7, 7], [0, 0]]);
  expect(seen[1].reset).toBe(true);
});
