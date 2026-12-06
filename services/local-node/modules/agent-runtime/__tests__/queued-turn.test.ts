import { describe, expect, it, vi } from 'vitest';
import { inputQueueRuntime } from '../input-queue-runtime.js';
import {
  childTakesQueuedTurn,
  nextQueuedChildTurn,
  queuedTurnInput,
  queuedTurnOrigin,
} from '../queued-turn.js';
import type { QueuedInput } from '../input-queue-service.js';
import type { AgentRuntimeStore } from '../session-store.js';

type GateSession = Parameters<typeof childTakesQueuedTurn>[0];
type QueueState = Awaited<ReturnType<typeof inputQueueRuntime.snapshot>>;


function settledChild(patch: Record<string, unknown> = {}): GateSession {
  return {
    id: 'child',
    parentSessionId: 'parent',
    status: 'completed',
    activeRunId: null,
    sessionMetadata: { subagentTask: { state: 'completed' } },
    ...patch,
  } as unknown as GateSession;
}

function queued(patch: Record<string, unknown> = {}): QueuedInput {
  return {
    id: 'inq-1',
    enqueuedAt: '2026-01-01T00:00:00.000Z',
    message: 'Follow up',
    ...patch,
  } as QueuedInput;
}

function queueState(items: QueuedInput[], forceInjectItemId: string | null = null): QueueState {
  return { items, forceInjectItemId, revision: 1 } as QueueState;
}

function storeStub(status = 'completed'): AgentRuntimeStore {
  return {
    tryGetSession: () => settledChild(),
    listRuns: () => [{ status }],
  } as unknown as AgentRuntimeStore;
}

describe('queued turn hand-off', () => {
  it('builds the same turn a direct message would submit', () => {
    const contentParts = [{ type: 'text' as const, text: 'look at this' }];
    const references = [{ kind: 'file' as const, id: 'src/a.ts' }];
    expect(
      queuedTurnInput(queued({ contentParts, references, model: null, reasoningEffort: 'high' })),
    ).toMatchObject({
      message: 'Follow up',
      contentParts,
      references,
      model: undefined,
      reasoningEffort: 'high',
    });
  });

  it('keeps the author of a typed message, and only scaffolding is agent-submitted', () => {
    expect(queuedTurnOrigin(queued())).toBe('user');
    expect(queuedTurnOrigin(queued({ messageSource: 'user' }))).toBe('user');
    expect(queuedTurnOrigin(queued({ messageSource: 'system_injection' }))).toBe('agent');
  });

  it.each([
    ['a root session', { parentSessionId: null }],
    ['a side chat', { sessionMetadata: { subagentKind: 'side-chat' } }],
    ['a running child', { status: 'running' }],
    ['a child waiting for input', { status: 'waiting_input' }],
    ['a child still holding a run', { activeRunId: 'run-1' }],
    ['a stopping child', { sessionMetadata: { runtimeControl: { state: 'stopping' } } }],
    ['a manually stopped child', { sessionMetadata: { manualStop: 'stop' } }],
    [
      'a child with a live supervisor',
      { status: 'running', sessionMetadata: { subagentTask: { state: 'running' } } },
    ],
  ])('refuses %s', (_label, patch) => {
    expect(childTakesQueuedTurn(settledChild(patch), 'completed')).toBe(false);
  });

  it('refuses a child whose last run did not complete cleanly', () => {
    expect(childTakesQueuedTurn(settledChild({ status: 'failed' }), 'failed')).toBe(false);
    expect(childTakesQueuedTurn(settledChild(), 'blocked')).toBe(false);
    expect(childTakesQueuedTurn(settledChild(), undefined)).toBe(false);
  });

  it('accepts a child whose turn settled and whose supervisor left', () => {
    expect(childTakesQueuedTurn(settledChild(), 'completed')).toBe(true);
  });

  it('reads the head item, preferring one the user forced', async () => {
    const snapshot = vi.spyOn(inputQueueRuntime, 'snapshot').mockResolvedValue(
      queueState(
        [queued({ id: 'inq-first', message: 'first' }), queued({ id: 'inq-forced', message: 'forced' })],
        'inq-forced',
      ),
    );
    try {
      const next = await nextQueuedChildTurn('child', storeStub());
      expect(next?.item.id).toBe('inq-forced');
      expect(next?.input).toMatchObject({ message: 'forced' });
      expect(next?.origin).toBe('user');
      expect(snapshot).toHaveBeenCalledWith('child');
    } finally {
      snapshot.mockRestore();
    }
  });

  it('does not read the queue when no supervisor may take a turn', async () => {
    const snapshot = vi.spyOn(inputQueueRuntime, 'snapshot');
    try {
      const runningChild = {
        tryGetSession: () => settledChild({ status: 'running' }),
        listRuns: () => [{ status: 'running' }],
      } as unknown as AgentRuntimeStore;
      expect(await nextQueuedChildTurn('child', runningChild)).toBeNull();
      expect(snapshot).not.toHaveBeenCalled();
    } finally {
      snapshot.mockRestore();
    }
  });

  it('leaves the message queued when the sidecar cannot answer', async () => {
    const snapshot = vi
      .spyOn(inputQueueRuntime, 'snapshot')
      .mockRejectedValue(new Error('queue unavailable'));
    try {
      expect(await nextQueuedChildTurn('child', storeStub())).toBeNull();
    } finally {
      snapshot.mockRestore();
    }
  });
});
