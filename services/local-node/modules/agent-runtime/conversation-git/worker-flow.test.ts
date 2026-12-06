import { describe, expect, it, vi } from 'vitest';
import { advanceMergeWorker } from './worker-flow.js';
import type { ConversationGitSnapshot } from './contracts.js';

function fixture(status = 'draft') {
  const state = { task: { id: 'task' }, execution: { status: 'running' }, mr: {
    status, currentStep: 0, candidateOid: 'candidate', candidateTree: 'tree', steps: [{ status: 'pending' }],
  } } as unknown as ConversationGitSnapshot;
  const flow = {
    snapshot: async () => structuredClone(state),
    action: vi.fn(async (action: string) => {
      if (action === 'prepare') state.mr.status = 'conflicted';
      if (action === 'continue' || action === 'resume') state.mr.status = 'ready';
      if (action === 'finalize') state.mr.status = 'merged';
    }),
    packet: vi.fn(async () => ({ totalFiles: 1, files: [], mrVersion: 1, target: 'integration', source: 'feature', nextOffset: null })),
    waiting: vi.fn(async () => {}),
  };
  return { state, flow };
}

describe('automatic merge progression', () => {
  it('prepares once and returns only the conflict decision', async () => {
    const { flow } = fixture();
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'conflicts', packet: { totalFiles: 1 } });
    expect(flow.action.mock.calls.map(([action]) => action)).toEqual(['prepare']);
  });
  it('continues staged resolutions and applies the clean candidate without a verification stage', async () => {
    const { flow } = fixture('conflicted'); flow.packet.mockResolvedValue({ totalFiles: 0, files: [], mrVersion: 1, target: 'integration', source: 'feature', nextOffset: null });
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'done', status: 'merged' });
    expect(flow.action.mock.calls.map(([action]) => action)).toEqual(['continue', 'finalize']);
  });
  it('applies a ready candidate directly', async () => {
    const { flow } = fixture('ready');
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'done', status: 'merged' });
    expect(flow.action.mock.calls.map(([action]) => action)).toEqual(['finalize']);
  });
  it('recovers an interrupted candidate once and then applies it', async () => {
    const { flow } = fixture('interrupted');
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'done', status: 'merged' });
    expect(flow.action.mock.calls.map(([action]) => action)).toEqual(['resume', 'finalize']);
  });
  it('waits while the execution is stopped', async () => {
    const { state, flow } = fixture('ready'); state.execution!.status = 'paused';
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'waiting' });
    expect(flow.action).not.toHaveBeenCalled();
  });
  it('detects a reentrant action that only changes version counters', async () => {
    const { state, flow } = fixture('draft');
    flow.action.mockImplementation(async () => { state.mr.version++; });
    expect(await advanceMergeWorker(flow)).toMatchObject({ decision: 'waiting', reason: expect.stringContaining('did not advance') });
    expect(flow.action).toHaveBeenCalledOnce();
  });
});
