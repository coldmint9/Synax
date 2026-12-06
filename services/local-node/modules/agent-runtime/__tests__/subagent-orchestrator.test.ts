import { afterEach, describe, expect, it, vi } from 'vitest';
import { currentExecutionContext, runWithExecutionContext } from '../../../infrastructure/runtime/execution-context.js';
import { flushDiagnosticLogs } from '../../../infrastructure/runtime/buffered-log-writer.js';
import { runCoordinator } from '../run-coordinator.js';
import { runtimeFacade } from '../sidecar/runtime-facade.js';
import { runtimeBus } from '../runtime-bus.js';
import { assertSessionEngineTurn } from '../session-engine-route.js';
import {
  getSubagentLiveness,
  SUBAGENT_SHUTDOWN_TIMEOUT_MS,
  SUBAGENT_PROGRESS_TIMEOUT_MS,
  waitForChildSessions,
  runBatch,
  runChildToCompletion,
  type SubagentSpec,
} from '../subagent-orchestrator.js';
import { subagentBlocksParent } from '../subagent-control-broker.js';
import { inputQueueRuntime } from '../input-queue-runtime.js';





const engineTurn = vi.hoisted(() => ({ assert: vi.fn(async () => {}) }));

vi.mock('../session-engine-route.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../session-engine-route.js')>();
  return { ...actual, assertSessionEngineTurn: engineTurn.assert };
});

describe('subagent liveness', () => {
  const now = Date.parse('2026-10-05T00:00:00.000Z');

  it('distinguishes a live lease, an expired lease, waiting, and terminal sessions', () => {
    expect(getSubagentLiveness('running', {
      state: 'running',
      leaseExpiresAt: '2026-10-05T00:00:30.000Z',
    }, now)).toBe('healthy');
    expect(getSubagentLiveness('running', {
      state: 'running',
      leaseExpiresAt: '2026-10-04T23:59:30.000Z',
    }, now)).toBe('stale');
    expect(getSubagentLiveness('running', { state: 'waiting', phase: 'waiting' }, now)).toBe('waiting');
    expect(getSubagentLiveness('completed', { state: 'completed' }, now)).toBe('completed');
  });

  it('does not let a live heartbeat hide stalled execution', () => {
    expect(getSubagentLiveness('running', {
      lastHeartbeatAt: new Date(now).toISOString(),
      leaseExpiresAt: new Date(now + 30_000).toISOString(),
      lastProgressAt: new Date(now - SUBAGENT_PROGRESS_TIMEOUT_MS).toISOString(),
    }, now)).toBe('stale');
  });

  it('treats a supervisor-settled child as finished even while its row still runs', () => {
    const settled = { state: 'failed', phase: 'failed' };
    expect(getSubagentLiveness('running', settled, now)).toBe('completed');
    expect(subagentBlocksParent({
      status: 'running',
      sessionMetadata: { subagentTask: settled, runtimeControl: { state: 'unconfirmed' } },
    } as never)).toBe(false);
    
    expect(subagentBlocksParent({
      status: 'running',
      sessionMetadata: { subagentTask: { state: 'running' } },
    } as never)).toBe(true);
  });
});


function makeDeps(behaviors: Record<string, {
  endStatus?: string;
  runStatus?: string;
  
  runStartedAt?: string;
  
  assistantText?: string;
  resultSummary?: string | null;
  
  durationMs?: number;
  
  throwError?: string;
}>) {
  const sessions = new Map<string, {
    id: string; status: string; resultSummary: string | null; blockedReason: string | null;
    sessionMetadata?: Record<string, unknown>; childSessionIds?: string[];
    parentSessionId?: string; activeRunId?: string | null; prompt?: string;
  }>();
  let counter = 0;

  const store = {
    hydrateSession: vi.fn(async () => {}),
    listSessionTree: () => [...sessions.values()] as never,
    updateSessionMetadata: (id: string, patch: Record<string, unknown>) => {
      const s = sessions.get(id)!;
      s.sessionMetadata = { ...s.sessionMetadata, ...patch };
    },
    getSession: (id: string) => {
      const s = sessions.get(id);
      if (!s) throw new Error(`no session ${id}`);
      return { ...s, id, projectId: 'p' } as never;
    },
    tryGetSession: (id: string) => {
      const s = sessions.get(id);
      return s ? { ...s } : undefined;
    },
    updateSession: (id: string, patch: {
      status?: string;
      blockedReason?: string | null;
      resultSummary?: string | null;
      activeRunId?: string | null;
    }) => {
      const s = sessions.get(id);
      if (!s) throw new Error(`no session ${id}`);
      Object.assign(s, patch);
      
      runtimeBus.emit({ type: 'session_changed', sessionId: id });
      return { ...s, id, projectId: 'p' } as never;
    },
    listRuns: (id: string) => {
      const behavior = behaviors[id];
      const drivenAt = (sessions.get(id)?.sessionMetadata?.subagentTask as
        | { startedAt?: string }
        | undefined)?.startedAt;
      return [{
        id: `run-${id}`,
        startedAt: behavior?.runStartedAt === 'drive' && drivenAt
          ? drivenAt
          : behavior?.runStartedAt ?? '2026-01-01T00:00:00.000Z',
        status: behavior?.runStatus ?? 'completed',
        stopReason: behavior?.runStatus === 'blocked' ? 'Blocked.' : null,
      }];
    },
    listRunToolCalls: () => [],
    listMessages: (id: string) => behaviors[id]?.assistantText
      ? [{ id: `msg-${id}`, role: 'assistant', content: behaviors[id].assistantText }]
      : [],
  };

  const sessionsRuntime = {
    create: (input: { profileId: string }) => {
      const id = `child-${++counter}`;
      sessions.set(id, {
        id, status: 'running', resultSummary: null, blockedReason: null,
        parentSessionId: 'parent', activeRunId: null, prompt: `brief ${id}`,
      });
      sessions.get('parent')!.childSessionIds!.push(id);
      return { id, profileId: input.profileId } as never;
    },
  };

  
  const submits: Array<{ sessionId: string; mode: string; input: unknown }> = [];

  
  
  
  vi.spyOn(runCoordinator, 'submitAsync').mockImplementation(async (childId, input, _requestId, mode = 'turn') => {
    submits.push({ sessionId: childId, mode, input });
    return { run: { id: `run-${childId}` }, reused: false } as never;
  });
  vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* (childId, _runId, _after, signal) {
    const b = behaviors[childId] ?? { endStatus: 'completed', resultSummary: 'done' };
    const duration = b.durationMs ?? 0;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        if (b.throwError) { reject(new Error(b.throwError)); return; }
        const s = sessions.get(childId)!;
        s.status = b.endStatus ?? 'completed';
        s.resultSummary = b.resultSummary === undefined ? 'done' : b.resultSummary;
        resolve();
      }, duration);
      signal?.addEventListener('abort', () => {
        clearTimeout(timer);
        
        reject(new Error('aborted'));
      }, { once: true });
    });
    yield { sequence: 1, chunk: { type: 'done' } } as never;
  });
  vi.spyOn(runCoordinator, 'interrupt').mockImplementation(async (childId) => {
    const s = sessions.get(childId);
    if (s) s.status = 'interrupted';
  });
  vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();

  
  sessions.set('parent', { id: 'parent', status: 'running', resultSummary: null, blockedReason: null, childSessionIds: [] });
  return { sessions: sessionsRuntime as never, store: store as never, rawStore: store, createSession: sessionsRuntime.create, submits };
}

const spec = (label: string): SubagentSpec => ({ profileId: 'explorer', prompt: `explore ${label}`, label });

describe('subagent-orchestrator', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    engineTurn.assert.mockClear();
  });

  it.each([true, false])('supervises authoritative child progress and releases the actual executor (progress: %s)', async (progress) => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      vi.spyOn(runCoordinator, 'submitAsync').mockImplementation(async () => {
        expect(currentExecutionContext()).toBeUndefined();
        return { run: { id: 'child-run' }, reused: false } as never;
      });
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* (_id, _runId, _after, signal) {
        if (!progress) {
          await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }));
          return;
        }
        for (let i = 0; i < 5; i++) {
          await new Promise(resolve => setTimeout(resolve, 4_000));
          yield { sequence: i + 1, chunk: { type: 'message_delta' } } as never;
        }
        deps.rawStore.updateSession('child-1', { status: 'completed' });
      });
      const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockImplementation(async () => {
        deps.rawStore.updateSession('child-1', { status: 'interrupted' });
      });
      const idle = vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
      const parentContext = { sessionId: 'parent', runId: 'parent-run', epoch: 'parent-epoch', hostId: 'host' };
      const pending = runWithExecutionContext(parentContext, () =>
        runChildToCompletion('child-1', spec('authoritative'), { progressTimeoutMs: 10_000 }, deps));
      await vi.advanceTimersByTimeAsync(progress ? 20_000 : 10_000);
      expect(await pending).toMatchObject({ status: progress ? 'completed' : 'timeout' });
      expect(idle).toHaveBeenCalledWith('child-1');
      if (progress) expect(interrupt).not.toHaveBeenCalled();
      else {
        expect(interrupt).toHaveBeenCalledWith('child-1', expect.stringContaining('no progress'), undefined, expect.any(String));
        expect(interrupt.mock.invocationCallOrder[0]).toBeLessThan(idle.mock.invocationCallOrder[0]);
      }
      
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it('returns ordered results, one per spec', async () => {
    const deps = makeDeps({
      'child-1': { endStatus: 'completed', resultSummary: 'A' },
      'child-2': { endStatus: 'completed', resultSummary: 'B' },
      'child-3': { endStatus: 'completed', resultSummary: 'C' },
    });
    const results = await runBatch('parent', [spec('a'), spec('b'), spec('c')], {}, deps);
    expect(results).toHaveLength(3);
    expect(results.map(r => r.spec.label)).toEqual(['a', 'b', 'c']);
    expect(results.every(r => r.status === 'completed')).toBe(true);
  });

  it('isolates a failing child — the batch still resolves with all slots', async () => {
    const deps = makeDeps({
      'child-1': { endStatus: 'completed', resultSummary: 'ok' },
      'child-2': { throwError: 'boom' },
      'child-3': { endStatus: 'completed', runStatus: 'blocked', resultSummary: null },
    });
    const results = await runBatch('parent', [spec('a'), spec('b'), spec('c')], {}, deps);
    expect(results).toHaveLength(3);
    expect(results[0].status).toBe('completed');
    
    expect(results[1].status).toBe('failed');
    
    expect(results[1].facts).toMatchObject({ runs: 1, tools: { total: 0 } });
    expect(results[0].facts).toBeUndefined();
    expect(results[2].status).toBe('blocked');
  });

  it('does not apply a total wall-clock timeout to a healthy child', async () => {
    const deps = makeDeps({
      'child-1': { durationMs: 10, endStatus: 'completed', resultSummary: 'fast' },
    });
    const results = await runBatch('parent', [spec('fast')], { maxConcurrency: 2 }, deps);
    expect(results[0].status).toBe('completed');
  });

  it('runChildToCompletion returns a terminal result without throwing', async () => {
    const deps = makeDeps({ 'child-1': { durationMs: 10, endStatus: 'completed' } });
    deps.createSession({ profileId: 'explorer' });
    const result = await runChildToCompletion('child-1', spec('x'), {}, deps);
    expect(result.status).toBe('completed');
  });

  it("takes a message queued during the turn as the child's next supervised turn", async () => {
    const deps = makeDeps({ 'child-1': { durationMs: 5, endStatus: 'completed', resultSummary: 'first' } });
    deps.createSession({ profileId: 'explorer' });
    
    const snapshot = vi.spyOn(inputQueueRuntime, 'snapshot')
      .mockResolvedValueOnce({
        items: [{ id: 'inq-1', enqueuedAt: '2026-01-01T00:00:00.000Z', message: 'follow up' }],
        forceInjectItemId: null, revision: 1,
      } as never)
      .mockResolvedValue({ items: [], forceInjectItemId: null, revision: 2 } as never);
    try {
      const result = await runChildToCompletion('child-1', spec('queued'), {}, deps);
      expect(result.status).toBe('completed');
      expect(deps.submits).toHaveLength(2);
      expect(deps.submits[0]).toMatchObject({ sessionId: 'child-1', mode: 'turn', input: {} });
      expect(deps.submits[1]).toMatchObject({
        sessionId: 'child-1', mode: 'turn', input: { message: 'follow up' },
      });
    } finally { snapshot.mockRestore(); }
  });

  it('leaves the queue to its owner when the turn did not finish cleanly', async () => {
    const deps = makeDeps({ 'child-1': { durationMs: 5, endStatus: 'waiting_permission' } });
    deps.createSession({ profileId: 'explorer' });
    const snapshot = vi.spyOn(inputQueueRuntime, 'snapshot');
    try {
      await runChildToCompletion('child-1', spec('waiting'), {}, deps);
      expect(deps.submits).toHaveLength(1);
      
      expect(snapshot).not.toHaveBeenCalled();
    } finally { snapshot.mockRestore(); }
  });

  it('spends a second read before calling a finished child unconfirmed', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      yield { sequence: 1, chunk: { type: 'done' } } as never;
    });
    vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      const hydrate = deps.rawStore.hydrateSession as unknown as ReturnType<typeof vi.fn>;
      hydrate.mockImplementationOnce(async () => { throw new Error('sidecar read timed out'); });
      hydrate.mockImplementationOnce(async () => {
        deps.rawStore.updateSession('child-1', { status: 'completed', resultSummary: 'from retry' });
      });
      const result = await runChildToCompletion('child-1', spec('hydrate'), {}, deps);
      expect(hydrate).toHaveBeenCalledTimes(2);
      expect(result).toMatchObject({ status: 'completed', summary: 'from retry' });
    } finally {
      await flushDiagnosticLogs();
      vi.restoreAllMocks();
    }
  });

  it('reaps a stream that exits while its run never produced an end state', async () => {
    const deps = makeDeps({
      'child-1': { endStatus: 'running', runStatus: 'running', runStartedAt: 'drive' },
    });
    deps.createSession({ profileId: 'explorer' });
    const result = await runChildToCompletion('child-1', spec('orphan'), {}, deps);
    expect(result.status).toBe('failed');
    expect(deps.rawStore.tryGetSession('child-1')).toMatchObject({ status: 'failed', activeRunId: null });
  });

  it('settles a child from the run it drove when its row never received the ending', async () => {
    const deps = makeDeps({
      'child-1': {
        endStatus: 'running',
        runStatus: 'completed',
        runStartedAt: 'drive',
        resultSummary: null,
        assistantText: 'CHILD_REPORT',
      },
    });
    deps.createSession({ profileId: 'explorer' });
    const result = await runChildToCompletion('child-1', spec('lagging-row'), {}, deps);
    
    expect(result).toMatchObject({ status: 'completed', summary: 'CHILD_REPORT' });
    expect(deps.rawStore.tryGetSession('child-1')).toMatchObject({
      status: 'completed',
      resultSummary: 'CHILD_REPORT',
      activeRunId: null,
    });
  });

  it('times out a stalled stream even when it ignores abort', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
        await new Promise(() => {});
        yield { type: 'done' } as never;
      });
      const pending = runChildToCompletion('child-1', spec('hung'), { progressTimeoutMs: 10_000 }, deps);
      await vi.advanceTimersByTimeAsync(5_000);
      const first = deps.rawStore.tryGetSession('child-1') as unknown as { sessionMetadata: { subagentTask: { lastProgressAt: string; lastHeartbeatAt: string } } };
      expect(Date.parse(first.sessionMetadata.subagentTask.lastHeartbeatAt) - Date.parse(first.sessionMetadata.subagentTask.lastProgressAt)).toBe(0);
      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ status: 'timeout' });
      expect(deps.rawStore.tryGetSession('child-1')).toMatchObject({ status: 'failed', activeRunId: null });
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); }
  });

  it('publishes supervision liveness without renewing the progress lease', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
        await new Promise(() => {});
        yield { type: 'done' } as never;
      });
      const beats: number[] = [];
      const pending = runChildToCompletion('child-1', spec('heartbeat'), {
        progressTimeoutMs: 10_000,
        onLiveness: () => beats.push(1),
      }, deps);
      await vi.advanceTimersByTimeAsync(0);
      const started = (deps.rawStore.tryGetSession('child-1') as unknown as {
        sessionMetadata: { subagentTask: { lastHeartbeatAt: string; lastProgressAt: string } };
      }).sessionMetadata.subagentTask;

      await vi.advanceTimersByTimeAsync(5_000);
      expect(beats.length).toBe(1);
      
      expect((deps.rawStore.tryGetSession('child-1') as unknown as {
        sessionMetadata: { subagentTask: { lastHeartbeatAt: string; lastProgressAt: string } };
      }).sessionMetadata.subagentTask).toMatchObject({
        lastHeartbeatAt: started.lastHeartbeatAt,
        lastProgressAt: started.lastProgressAt,
      });

      await vi.advanceTimersByTimeAsync(5_000);
      expect(await pending).toMatchObject({ status: 'timeout' });
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); }
  });

  it.each(['timeout', 'parent abort'] as const)('releases hung authoritative admission on %s', async (mode) => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      const parent = new AbortController();
      let rejectAdmission!: (error: Error) => void;
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      const submit = vi.spyOn(runCoordinator, 'submitAsync').mockImplementation(() =>
        new Promise((_resolve, reject) => { rejectAdmission = reject; }));
      const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
      const observe = vi.spyOn(runCoordinator, 'observeRun');
      const pending = runChildToCompletion('child-1', spec('admission-hang'), {
        progressTimeoutMs: 10_000, abortSignal: parent.signal,
      }, deps);
      await vi.advanceTimersByTimeAsync(0);
      expect(submit).toHaveBeenCalledTimes(1);
      if (mode === 'parent abort') parent.abort();
      else await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toMatchObject({ status: mode === 'timeout' ? 'timeout' : 'failed' });
      expect(submit.mock.calls[0][4]?.signal?.aborted).toBe(true);
      expect(interrupt).not.toHaveBeenCalled();
      expect(observe).not.toHaveBeenCalled();
      const settled = structuredClone(deps.rawStore.tryGetSession('child-1'));
      expect(settled).toMatchObject({ status: 'failed', sessionMetadata: { subagentTask: { state: 'failed' } } });
      rejectAdmission(new Error('Late admission failure'));
      await vi.advanceTimersByTimeAsync(0);
      expect(deps.rawStore.tryGetSession('child-1')).toEqual(settled);
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it.each(['timeout', 'parent abort'] as const)('releases hung authoritative observation on %s without accepting late progress', async (mode) => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    let releaseObservation!: () => void;
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      const parent = new AbortController();
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
      const closed = vi.fn();
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
        try {
          await new Promise<void>(resolve => { releaseObservation = resolve; });
          yield { sequence: 1, chunk: { type: 'message_delta' } } as never;
        } finally { closed(); }
      });
      const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
      vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
      const pending = runChildToCompletion('child-1', spec('observation-hang'), {
        progressTimeoutMs: 10_000, abortSignal: parent.signal,
      }, deps);
      await vi.advanceTimersByTimeAsync(0);
      expect(releaseObservation).toBeTypeOf('function');
      if (mode === 'parent abort') parent.abort();
      else await vi.advanceTimersByTimeAsync(10_000);
      await expect(pending).resolves.toMatchObject({ status: mode === 'timeout' ? 'timeout' : 'failed' });
      expect(interrupt).toHaveBeenCalledWith('child-1', expect.any(String), undefined, 'child-run');
      expect(interrupt).toHaveBeenCalledTimes(1);
      const settled = structuredClone(deps.rawStore.tryGetSession('child-1'));
      expect(subagentBlocksParent(settled as never)).toBe(false);
      await vi.advanceTimersByTimeAsync(6_000);
      releaseObservation();
      await vi.advanceTimersByTimeAsync(0);
      expect(closed).toHaveBeenCalledTimes(1);
      expect(deps.rawStore.tryGetSession('child-1')).toEqual(settled);
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      releaseObservation?.();
      await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks();
    }
  });

  it('interrupts the exact run when authoritative observation rejects before its timeout', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () { throw new Error('Lost child stream'); });
    const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      expect(await runChildToCompletion('child-1', spec('rejected-observer'), {}, deps))
        .toMatchObject({ status: 'failed', error: 'Lost child stream' });
      expect(interrupt).toHaveBeenCalledWith('child-1', 'Lost child stream', undefined, 'child-run');
    } finally { await flushDiagnosticLogs(); vi.restoreAllMocks(); }
  });

  it.each(['waiting_input', 'waiting_permission', 'paused'])('preserves authoritative %s without issuing a stop', async status => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () { deps.rawStore.updateSession('child-1', { status }); });
    const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      await runChildToCompletion('child-1', spec('waiting'), {}, deps);
      expect(deps.rawStore.tryGetSession('child-1')).toMatchObject({ status, sessionMetadata: { subagentTask: { state: 'waiting' } } });
      expect(interrupt).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });

  it('bounds stop, idle and hydrate even when all ignore cancellation, retaining the fence', async () => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () { await new Promise(() => {}); });
      vi.spyOn(runCoordinator, 'interrupt').mockImplementation(() => {
        deps.rawStore.updateSessionMetadata('child-1', { runtimeControl: { state: 'stopping', runId: 'child-run' } });
        return new Promise(() => {});
      });
      vi.spyOn(runCoordinator, 'waitForSessionIdle').mockImplementation(() => new Promise(() => {}));
      deps.rawStore.hydrateSession.mockImplementation(() => new Promise(() => {}));
      const pending = runChildToCompletion('child-1', spec('unconfirmed'), { progressTimeoutMs: 10_000 }, deps);
      await vi.advanceTimersByTimeAsync(10_000 + SUBAGENT_SHUTDOWN_TIMEOUT_MS * 3);
      expect(await pending).toMatchObject({ status: 'timeout' });
      const child = deps.rawStore.tryGetSession('child-1');
      expect(child).toMatchObject({ status: 'failed', sessionMetadata: { runtimeControl: { state: 'stopping' }, subagentTask: { state: 'failed' } } });
      expect(subagentBlocksParent(child as never)).toBe(false);
      await flushDiagnosticLogs();
      expect(vi.getTimerCount()).toBe(0);
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it('lets a child with continuous progress exceed the idle budget', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
        for (let i = 0; i < 5; i++) {
          await new Promise(resolve => setTimeout(resolve, 4_000));
          yield { sequence: i + 1, chunk: { type: 'message_delta' } } as never;
        }
        deps.rawStore.updateSession('child-1', { status: 'completed' });
      });
      const pending = runChildToCompletion('child-1', spec('healthy'), { progressTimeoutMs: 10_000 }, deps);
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await pending).toMatchObject({ status: 'completed' });
    } finally { vi.useRealTimers(); }
  });

  it('waits for a healthy child and reaps expired leases without model turns', async () => {
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      deps.rawStore.updateSessionMetadata('child-1', {
        subagentTask: { leaseExpiresAt: new Date(Date.now() + 30_000).toISOString() },
      });
      let settled = false;
      const pending = waitForChildSessions('parent', new AbortController().signal, undefined, deps).then(result => { settled = true; return result; });
      await vi.advanceTimersByTimeAsync(1_000);
      expect(settled).toBe(false);
      expect(vi.getTimerCount()).toBe(1);
      deps.rawStore.updateSession('child-1', { status: 'completed' });
      await vi.advanceTimersByTimeAsync(100);
      expect(await pending).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      deps.createSession({ profileId: 'explorer' });
      const orphan = waitForChildSessions('parent', new AbortController().signal, undefined, deps);
      await vi.advanceTimersByTimeAsync(100);
      expect(await orphan).toBe(true);
      expect(deps.rawStore.tryGetSession('child-2')).toMatchObject({ status: 'failed' });
    } finally { vi.useRealTimers(); }
  });

  it('keeps a child awaiting user input intact and stops waiting on new input', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    deps.rawStore.updateSession('child-1', { status: 'waiting_input' });
    expect(await waitForChildSessions('parent', new AbortController().signal, undefined, deps)).toBe(false);
    expect(deps.rawStore.tryGetSession('child-1')?.status).toBe('waiting_input');
    deps.rawStore.updateSession('child-1', { status: 'running' });
    expect(await waitForChildSessions('parent', new AbortController().signal, () => true, deps)).toBe(false);
    expect(deps.rawStore.tryGetSession('child-1')?.status).toBe('running');
  });

  it('releases a hung child immediately when the parent aborts', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    const controller = new AbortController();
    
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      await new Promise(() => {});
      yield { type: 'done' } as never;
    });
    const pending = runChildToCompletion('child-1', spec('cancelled'), { abortSignal: controller.signal }, deps);
    controller.abort();
    expect(await pending).toMatchObject({ status: 'failed' });
    expect(deps.rawStore.tryGetSession('child-1')?.status).toBe('failed');
    await expect(waitForChildSessions('parent', controller.signal, undefined, deps)).rejects.toThrow();
  });

  it('settles a child whose shutdown cannot be confirmed instead of parking the parent', async () => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      vi.spyOn(runCoordinator, 'submitAsync').mockResolvedValue({ run: { id: 'child-run' }, reused: false } as never);
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
        deps.rawStore.updateSession('child-1', { status: 'failed' });
      });
      
      vi.spyOn(runCoordinator, 'interrupt').mockImplementation(() => new Promise<void>(() => {}));
      vi.spyOn(runCoordinator, 'waitForSessionIdle').mockImplementation(() => new Promise<void>(() => {}));
      const pending = runChildToCompletion('child-1', spec('stuck'), {}, deps);
      await vi.advanceTimersByTimeAsync(SUBAGENT_SHUTDOWN_TIMEOUT_MS * 3);
      expect(await pending).toMatchObject({ status: 'failed' });
      await flushDiagnosticLogs();
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it('bounds an unconfirmed stop after a parent abort', async () => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      const controller = new AbortController();
      controller.abort();
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      vi.spyOn(runCoordinator, 'interrupt').mockImplementation(() => new Promise<void>(() => {}));
      vi.spyOn(runCoordinator, 'waitForSessionIdle').mockImplementation(() => new Promise<void>(() => {}));
      const pending = runChildToCompletion('child-1', spec('aborted'), { abortSignal: controller.signal }, deps);
      await vi.advanceTimersByTimeAsync(SUBAGENT_SHUTDOWN_TIMEOUT_MS * 3);
      expect(await pending).toMatchObject({ status: 'failed' });
      expect(deps.rawStore.tryGetSession('child-1')).toMatchObject({ status: 'failed' });
      await flushDiagnosticLogs();
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it('finalizes a fenced child whose lease expired so it stops blocking the parent', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    deps.rawStore.updateSessionMetadata('child-1', {
      runtimeControl: { state: 'unconfirmed', reason: 'stop not confirmed' },
      subagentTask: {
        state: 'running',
        lastProgressAt: new Date(Date.now() - SUBAGENT_PROGRESS_TIMEOUT_MS * 2).toISOString(),
      },
    });
    expect(await waitForChildSessions('parent', new AbortController().signal, undefined, deps)).toBe(true);
    const child = deps.rawStore.tryGetSession('child-1') as unknown as {
      status: string;
      sessionMetadata: { runtimeControl?: unknown; subagentTask?: { state?: string } };
    };
    expect(child.status).toBe('failed');
    
    expect(child.sessionMetadata.runtimeControl).toBeTruthy();
    expect(child.sessionMetadata.subagentTask?.state).toBe('failed');
  });

  it('submits a delegated child to the Rust session engine as unattended work', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    const submit = vi.spyOn(runCoordinator, 'submitAsync')
      .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      
      yield { sequence: 1, chunk: { type: 'run_finished' } } as never;
      deps.rawStore.updateSession('child-1', { status: 'completed' });
    });
    const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      const result = await runChildToCompletion('child-1', spec('engine'), {}, deps);
      expect(result.status).toBe('completed');
      expect(engineTurn.assert).toHaveBeenCalledWith(
        'child-1',
        undefined,
        { queued: undefined, mode: 'turn' },
      );
      expect(submit.mock.calls[0][4]).toMatchObject({
        unattended: true,
        origin: 'agent',
      });
      expect(interrupt).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });

  it('hands a queued child turn to the engine with its queue item and message origin', async () => {
    const deps = makeDeps({});
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    const submit = vi.spyOn(runCoordinator, 'submitAsync')
      .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      yield { sequence: 1, chunk: { type: 'done' } } as never;
      deps.rawStore.updateSession('child-1', { status: 'completed' });
    });
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      await runChildToCompletion('child-1', spec('queued-engine'), {
        input: { message: 'typed while it worked' },
        queueItem: {
          id: 'inq-9',
          enqueuedAt: '2026-01-01T00:00:00.000Z',
          message: 'typed while it worked',
        } as never,
      }, deps);
      
      
      expect(submit.mock.calls[0][4]).toMatchObject({
        unattended: true,
        origin: 'user',
        queueItem: expect.objectContaining({ id: 'inq-9' }),
      });
    } finally { vi.restoreAllMocks(); }
  });

  it('resolves an engine child from its terminal run and captures the reply its row never received', async () => {
    const deps = makeDeps({
      'child-1': {
        endStatus: 'running',
        runStatus: 'completed',
        runStartedAt: 'drive',
        resultSummary: null,
        assistantText: 'ENGINE_REPORT',
      },
    });
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync')
      .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      yield { sequence: 1, chunk: { type: 'run_finished' } } as never;
      deps.rawStore.updateSession('child-1', { status: 'completed' });
    });
    const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      const result = await runChildToCompletion('child-1', spec('engine-reply'), {}, deps);
      
      expect(result).toMatchObject({ status: 'completed', summary: 'ENGINE_REPORT' });
      expect(interrupt).not.toHaveBeenCalled();
    } finally { vi.restoreAllMocks(); }
  });

  it('still fails an engine child that stops producing journal records', async () => {
    await flushDiagnosticLogs();
    vi.useFakeTimers();
    try {
      const deps = makeDeps({});
      deps.createSession({ profileId: 'explorer' });
      vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
      const submit = vi.spyOn(runCoordinator, 'submitAsync')
        .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
      
      vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* (_id, _runId, _after, signal) {
        await new Promise<void>(resolve => signal!.addEventListener('abort', () => resolve(), { once: true }));
      });
      const interrupt = vi.spyOn(runCoordinator, 'interrupt').mockImplementation(async () => {
        deps.rawStore.updateSession('child-1', { status: 'interrupted' });
      });
      vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
      const pending = runChildToCompletion('child-1', spec('stalled'), { progressTimeoutMs: 10_000 }, deps);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await pending).toMatchObject({ status: 'timeout' });
      expect(submit.mock.calls[0][4]).toMatchObject({ unattended: true });
      
      expect(interrupt).toHaveBeenCalledWith(
        'child-1',
        expect.stringContaining('no progress'),
        undefined,
        'engine-run',
      );
      await flushDiagnosticLogs();
    } finally { await flushDiagnosticLogs(); vi.useRealTimers(); vi.restoreAllMocks(); }
  });

  it('settles a completed engine child from its terminal stream record', async () => {
    
    const deps = makeDeps({
      'child-1': { endStatus: 'running', runStatus: 'running', resultSummary: null },
    });
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync')
      .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      const startedAt = new Date().toISOString();
      yield {
        sequence: 1,
        sessionId: 'child-1',
        runId: 'engine-run',
        state: { status: 'running' },
        chunk: {
          type: 'run_completed',
          run: {
            id: 'engine-run',
            sessionId: 'child-1',
            status: 'completed',
            startedAt,
            metadata: { sessionEngine: 'rust' },
          },
          message: { id: 'final', role: 'assistant', content: 'ENGINE_DONE', createdAt: startedAt },
        },
      } as never;
    });
    vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      const result = await runChildToCompletion('child-1', spec('engine-done'), {}, deps);
      const child = deps.rawStore.tryGetSession('child-1') as unknown as {
        status: string;
        sessionMetadata: { subagentTask?: { state?: string } };
      };
      expect(child.status).toBe('completed');
      expect(child.sessionMetadata.subagentTask?.state).toBe('completed');
      expect(result).toMatchObject({ status: 'completed', summary: 'ENGINE_DONE' });
      expect(subagentBlocksParent(child as never)).toBe(false);
    } finally { vi.restoreAllMocks(); }
  });

  it('settles a failed engine child as failed', async () => {
    const deps = makeDeps({ 'child-1': { runStatus: 'running', resultSummary: null } });
    deps.createSession({ profileId: 'explorer' });
    vi.spyOn(runtimeFacade, 'enabled').mockReturnValue(true);
    vi.spyOn(runCoordinator, 'submitAsync')
      .mockResolvedValue({ run: { id: 'engine-run' }, reused: false } as never);
    vi.spyOn(runCoordinator, 'observeRun').mockImplementation(async function* () {
      const startedAt = new Date().toISOString();
      deps.rawStore.updateSession('child-1', { status: 'completed' });
      yield {
        sequence: 1,
        sessionId: 'child-1',
        runId: 'engine-run',
        state: { status: 'failed' },
        chunk: {
          type: 'run_failed',
          run: {
            id: 'engine-run',
            sessionId: 'child-1',
            status: 'failed',
            startedAt,
            stopReason: 'provider failed',
            metadata: { sessionEngine: 'rust' },
          },
          error: 'provider failed',
        },
      } as never;
    });
    vi.spyOn(runCoordinator, 'interrupt').mockResolvedValue();
    vi.spyOn(runCoordinator, 'waitForSessionIdle').mockResolvedValue();
    try {
      await runChildToCompletion('child-1', spec('engine-failed'), {}, deps);
      const child = deps.rawStore.tryGetSession('child-1') as unknown as {
        sessionMetadata: { subagentTask?: { state?: string } };
      };
      expect(child.sessionMetadata.subagentTask?.state).toBe('failed');
    } finally { vi.restoreAllMocks(); }
  });
});
