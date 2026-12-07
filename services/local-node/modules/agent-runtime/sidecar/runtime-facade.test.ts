import { afterEach, expect, it, vi } from 'vitest';
import { appendHistoryPayload } from "./history-upload.js";
import { RuntimeFacade } from './runtime-facade.js';
import { RuntimeSidecarClient, RuntimeSidecarError } from './sidecar-client.js';
import { agentRuntimeStore } from '../session-store.js';
const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const snapshot = { session: { id: 's', status: 'completed' }, run: null, cursor: 1400, liveChunks: [], completedStepIds: ['step'] };
const remote = (overrides: Record<string, any>) => {
  if (overrides.controlFence === undefined && overrides.snapshot !== undefined)
    overrides.controlFence = vi.fn(async (sessionId: string) => overrides.snapshot(sessionId));
  return overrides as unknown as RuntimeSidecarClient;
};
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it.each([
  "running",
  "waiting_permission",
  "waiting_input",
  "interrupted",
  "cancelled",
  "completed",
  "failed",
])(
  "reads the same five %s state fields through new and legacy sidecars",
  async (status) => {
    const state = {
      status,
      activeRunId:
        status === "running" || status.startsWith("waiting_") ? "run" : null,
      pendingResumeToken: status.startsWith("waiting_") ? "resume" : null,
      blockedReason: status === "failed" ? "failed reason" : null,
      updatedAt: "2026-10-28T00:00:00.000Z",
    };
    const uiSnapshot = vi.fn(async () =>
      encode({
        ...snapshot,
        session: {
          ...snapshot.session,
          ...state,
          sessionMetadata: { large: "unused" },
        },
      }),
    );
    const recordState = vi.fn(async () => encode(state));
    const modern = remote({
      connect: vi.fn(async () => ({ capabilities: ["record_state_v1"] })),
      recordState,
      uiSnapshot,
    });
    const modernFacade = new RuntimeFacade(() => modern);
    await expect(modernFacade.authoritativeRecordState("s")).resolves.toEqual(
      state,
    );
    expect(recordState).toHaveBeenCalledExactlyOnceWith("s");
    expect(uiSnapshot).not.toHaveBeenCalled();
    const legacy = remote({
      connect: vi.fn(async () => ({ capabilities: [] })),
      recordState,
      uiSnapshot,
    });
    await expect(
      new RuntimeFacade(() => legacy).authoritativeRecordState("s"),
    ).resolves.toEqual(state);
    expect(recordState).toHaveBeenCalledTimes(1);
    expect(uiSnapshot).toHaveBeenCalledExactlyOnceWith("s");
  },
);

it("reads fresh record state on every batch and renegotiates for a replacement client", async () => {
  const state = {
    status: "running",
    activeRunId: "run",
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: "first",
  };
  const recordState = vi.fn(async () => encode(state));
  const uiSnapshot = vi.fn(async () =>
    encode({ ...snapshot, session: { ...snapshot.session, ...state } }),
  );
  let client = remote({
    connect: vi.fn(async () => ({ capabilities: ["record_state_v1"] })),
    recordState,
    uiSnapshot,
  });
  const facade = new RuntimeFacade(() => client);
  expect((await facade.authoritativeRecordState("s")).updatedAt).toBe("first");
  state.status = "interrupted";
  state.updatedAt = "second";
  expect(await facade.authoritativeRecordState("s")).toMatchObject({
    status: "interrupted",
    updatedAt: "second",
  });
  expect(recordState).toHaveBeenCalledTimes(2);
  client = remote({
    connect: vi.fn(async () => ({ capabilities: [] })),
    recordState,
    uiSnapshot,
  });
  expect(await facade.authoritativeRecordState("s")).toMatchObject({
    status: "interrupted",
    updatedAt: "second",
  });
  expect(recordState).toHaveBeenCalledTimes(2);
  expect(uiSnapshot).toHaveBeenCalledTimes(1);
});

it.each([
  "PROJECTION_MISSING",
  "FORBIDDEN",
  "REVISION_CONFLICT",
  "STORAGE_UNAVAILABLE",
  "INVALID_COMMAND",
])("does not mask %s with a legacy UI read", async (code) => {
  const failure = new RuntimeSidecarError({
    type: "error",
    code,
    message: "read failed",
  });
  const recordState = vi.fn().mockRejectedValue(failure);
  const uiSnapshot = vi.fn();
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: ["record_state_v1"] })),
    recordState,
    uiSnapshot,
  });
  await expect(
    new RuntimeFacade(() => client).authoritativeRecordState("s"),
  ).rejects.toBe(failure);
  expect(uiSnapshot).not.toHaveBeenCalled();
});

it("keeps legacy missing-session errors and rejects malformed new state without fallback", async () => {
  const failure = new RuntimeSidecarError({
    type: "error",
    code: "PROJECTION_MISSING",
    message: "missing",
  });
  const uiSnapshot = vi.fn().mockRejectedValue(failure);
  const recordState = vi.fn(async () => encode({ status: "running" }));
  const legacy = remote({
    connect: vi.fn(async () => ({ capabilities: [] })),
    recordState,
    uiSnapshot,
  });
  await expect(
    new RuntimeFacade(() => legacy).authoritativeRecordState("missing"),
  ).rejects.toBe(failure);
  expect(recordState).not.toHaveBeenCalled();
  uiSnapshot.mockClear();
  const modern = remote({
    connect: vi.fn(async () => ({ capabilities: ["record_state_v1"] })),
    recordState,
    uiSnapshot,
  });
  await expect(
    new RuntimeFacade(() => modern).authoritativeRecordState("s"),
  ).rejects.toThrow("Invalid persisted runtime record state");
  expect(uiSnapshot).not.toHaveBeenCalled();
});

it("normalizes omitted optional fields from a compact legacy projection", async () => {
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: ["record_state_v1"] })),
    recordState: vi.fn(async () => encode({ status: "queued", updatedAt: "now" })),
    uiSnapshot: vi.fn(),
  });
  await expect(
    new RuntimeFacade(() => client).authoritativeRecordState("s"),
  ).resolves.toEqual({
    status: "queued",
    activeRunId: null,
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: "now",
  });
  expect(client.uiSnapshot).not.toHaveBeenCalled();
});

it('answers a session without a durable row yet as pending, not deleted', async () => {
  const sessionSummary = vi.fn(async () => encode({ single: true, items: [] }));
  const facade = new RuntimeFacade(() => remote({ sessionSummary }));
  await expect(
    facade.sessionExistence('ars_child_pending', { waitMs: 0 }),
  ).resolves.toBe('pending');
});

it('answers a deletion marker as deleted', async () => {
  const sessionSummary = vi.fn(async () => {
    throw new RuntimeSidecarError({
      type: 'error',
      code: 'NOT_FOUND',
      message: 'session deleted',
    });
  });
  const facade = new RuntimeFacade(() => remote({ sessionSummary }));
  await expect(facade.sessionExistence('ars_deleted', { waitMs: 0 })).resolves.toBe(
    'deleted',
  );
});

it('finds a durable row and seeds the host mirror with it', async () => {
  const hydrate = vi
    .spyOn(agentRuntimeStore, 'hydrateSessionSummary')
    .mockResolvedValue();
  const sessionSummary = vi.fn(async () =>
    encode({ single: true, items: [{ id: 'ars_live', status: 'running' }] }),
  );
  const facade = new RuntimeFacade(() => remote({ sessionSummary }));
  await expect(facade.sessionExistence('ars_live', { waitMs: 0 })).resolves.toBe(
    'present',
  );
  expect(hydrate).toHaveBeenCalledWith('ars_live');
});

it('re-probes a child that is still being created instead of trusting the first empty page', async () => {
  let attempt = 0;
  const sessionSummary = vi.fn(async () =>
    encode({
      single: true,
      items:
        ++attempt === 1 ? [] : [{ id: 'ars_spawning', status: 'running' }],
    }),
  );
  vi.spyOn(agentRuntimeStore, 'hydrateSessionSummary').mockResolvedValue();
  const facade = new RuntimeFacade(() => remote({ sessionSummary }));
  await expect(
    facade.sessionExistence('ars_spawning', { waitMs: 500 }),
  ).resolves.toBe('present');
  expect(sessionSummary).toHaveBeenCalledTimes(2);
});

it('coalesces concurrent list and summary refreshes but fetches fresh mutable state after completion', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const sessionList = vi.fn(async () => { await gate; return encode({ items: [{ id: 's', status: 'running' }] }); });
  const sessionSummary = vi.fn(async () => { await gate; return encode({ single: true, items: [{ id: 's', status: 'running' }] }); });
  const facade = new RuntimeFacade(() => remote({ sessionList, sessionSummary }));
  const lists = Array.from({ length: 6 }, () => facade.listSessionProjection());
  const summaries = Array.from({ length: 6 }, () => facade.sessionSummaryAuthoritative('s'));
  expect(sessionList).toHaveBeenCalledOnce();
  expect(sessionSummary).toHaveBeenCalledOnce();
  release();
  await Promise.all([...lists, ...summaries]);
  await facade.listSessionProjection();
  await facade.sessionSummaryAuthoritative('s');
  expect(sessionList).toHaveBeenCalledTimes(2);
  expect(sessionSummary).toHaveBeenCalledTimes(2);
});

it('keeps non-session scopes out of the list, so no per-session job replays them', async () => {
  const sessionList = vi.fn(async () => encode({
    items: [
      { id: 'ars_real', status: 'completed' },
      { id: 'asset:asset_1', status: 'completed' },
      { id: 'terminals:ws_1', status: 'completed' },
      { id: 'metadata:tool-grants', status: 'completed' },
    ],
  }));
  const facade = new RuntimeFacade(() => remote({ sessionList }));
  await expect(facade.listSessionProjection()).resolves.toEqual([
    { id: 'ars_real', status: 'completed' },
  ]);
  await expect(facade.listSessionBadges()).resolves.toEqual([
    { id: 'ars_real', status: 'completed' },
  ]);
});

it('builds the subagent tree from the session row instead of reading the whole list', async () => {
  const sessionList = vi.fn(async () => encode({ items: [] }));
  const sessionSummary = vi.fn(async (sessionId: string) => encode({
    single: true,
    items: [{
      id: sessionId,
      parentSessionId: 's',
      childSessionIds: [],
      status: 'running',
      sessionMetadata: sessionId === 'side' ? { subagentKind: 'side-chat' } : {},
    }],
  }));
  const historyCommand = vi.fn(async (_input: { sessionId: string }) =>
    encode({ items: [] }));
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      session: {
        id: 's', status: 'completed', parentSessionId: null,
        childSessionIds: ['child', 'side'], sessionMetadata: {},
      },
      run: null, cursor: 1, liveChunks: [], completedStepIds: [],
    })),
    sessionList,
    sessionSummary,
    historyCommand,
  });

  const stats = await new RuntimeFacade(() => client).sessionStatsAuthoritative('s');

  
  
  expect(sessionList).not.toHaveBeenCalled();
  expect(sessionSummary.mock.calls.map(([sessionId]) => sessionId).sort()).toEqual([
    'child',
    'side',
  ]);
  expect(stats.activeSubAgentCount).toBe(1);
  const touched = new Set(
    historyCommand.mock.calls.map(([input]) => (input as { sessionId: string }).sessionId),
  );
  expect(touched.has('child')).toBe(true);
  expect(touched.has('side')).toBe(false);
});

it('skips the subagent tree for callers that only read the session counters', async () => {
  const sessionSummary = vi.fn(async () => encode({ single: true, items: [] }));
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      session: {
        id: 's', status: 'completed', parentSessionId: null,
        childSessionIds: ['child'], sessionMetadata: {},
      },
      run: null, cursor: 1, liveChunks: [], completedStepIds: [],
    })),
    sessionSummary,
    historyCommand: vi.fn(async (_input: { sessionId: string }) =>
      encode({ items: [] })),
  });

  await new RuntimeFacade(() => client).sessionStatsAuthoritative('s', null, {
    tree: false,
  });
  expect(sessionSummary).not.toHaveBeenCalled();
});

it('reconciles model totals with partial and auxiliary usage and pairs only complete cache samples', async () => {
  const at = '2026-11-30T00:00:00Z';
  const steps = [
    { inputTokens: 100, cachedInputTokens: 80, outputTokens: 3 },
    { inputTokens: 900 },
    { outputTokens: 7 },
    { inputTokens: 500, cachedInputTokens: 200, providerRequestCount: 2 },
    { inputTokens: null, outputTokens: 30, providerRequestCount: 3, providerRequests: [
      { source: 'native', inputTokens: 100, outputTokens: 10, cachedInputTokens: 60 },
      { source: 'native', outputTokens: 20 },
      null,
    ] },
  ].map((usage, index) => ({
    id: `step-${index}`, model: 'main-model', status: 'completed', startedAt: at, completedAt: at,
    metadata: { usage: { source: 'native', ...usage } },
  }));
  const auxiliary = [
    { usage: { modelId: 'title-model', inputTokens: 50, outputTokens: 5 } },
    { usage: { raw: { total_tokens: 10 } } },
  ];
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      session: { id: 's', status: 'completed', childSessionIds: [], sessionMetadata: {} },
      run: null, cursor: 1, liveChunks: [], completedStepIds: [],
    })),
    historyCommand: vi.fn(async ({ operation }: { operation: string }) => encode({
      items: operation === 'list_steps' ? steps : operation === 'list_aux_usage' ? auxiliary : [],
    })),
  });

  const stats = await new RuntimeFacade(() => client).sessionStatsAuthoritative('s');

  expect(stats).toMatchObject({
    usage: { self: { input: 1650, output: 45, total: 1705, cacheRead: 340, cacheReadMatched: 140, cacheInputMatched: 200, cacheReadRatio: 0.7 } },
    coverage: { self: { requests: 10, recorded: 8, missing: 2, cacheMatched: 2, complete: false } },
    cache: { latest: { ratio: null }, session: { weightedRatio: 0.7 } },
    modelBreakdown: {
      'main-model': { steps: 5, input: 1600, output: 40, total: 1640 },
      'title-model': { steps: 0, input: 50, output: 5, total: 55 },
      unknown: { steps: 0, input: 0, output: 0, total: 10 },
    },
  });
});

it('coalesces identical windows through hydration while keeping cursors and sessions independent', async () => {
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const historyCommand = vi.fn(async (input: { sessionId: string; operation: string }) => {
    await gate;
    return encode(input.operation === 'object_value_chunk' ? { text: '{"id":"m","content":"hello"}' } : {
      messages: [{ $historyObject: 'message-object' }], runs: [], steps: [], toolCalls: [], events: [], permissions: [], removed: [],
      historyWindow: { revision: 1, epoch: 1, generation: 1, incremental: false },
    });
  });
  const client = remote({ historyCommand });
  const facade = new RuntimeFacade(() => client);
  const reads = Array.from({ length: 6 }, () => facade.historyWindowAuthoritative('s'));
  reads.push(facade.historyWindowAuthoritative('s', undefined, undefined, true));
  reads.push(facade.historyWindowAuthoritative('other'));
  expect(historyCommand).toHaveBeenCalledTimes(3);
  release();
  const pages = await Promise.all(reads);
  expect(pages.every(page => page.messages[0].content === 'hello')).toBe(true);
  expect(historyCommand.mock.calls.filter(([input]) => input.operation === 'object_value_chunk')).toHaveLength(2);
  await facade.historyWindowAuthoritative('s');
  expect(historyCommand.mock.calls.filter(([input]) => input.operation === 'history_sync')).toHaveLength(4);
});

it('releases failed coalesced reads so later requests can recover', async () => {
  const sessionList = vi.fn().mockRejectedValueOnce(new Error('temporarily unavailable'))
    .mockResolvedValue(encode({ items: [] }));
  const facade = new RuntimeFacade(() => remote({ sessionList }));
  const results = await Promise.allSettled([facade.listSessionProjection(), facade.listSessionProjection()]);
  expect(results.every(result => result.status === 'rejected')).toBe(true);
  expect(sessionList).toHaveBeenCalledOnce();
  await expect(facade.listSessionProjection()).resolves.toEqual([]);
});
it('does not reconcile a conflicting fork request against a different committed receipt', async () => {
  const conflict = new RuntimeSidecarError({ type: 'error', code: 'REQUEST_CONFLICT', message: 'changed input' });
  const client = remote({ historyCommandGlobal: vi.fn(async () => encode({ copied: 1 })) });
  const facade = new RuntimeFacade(() => client);
  vi.spyOn(facade, 'historyCommand').mockRejectedValue(conflict);
  const status = vi.spyOn(facade, 'forkCopyResult');
  await expect(facade.cloneHistoryAuthoritative({ sourceSessionId: 's', targetSessionId: 'copy', checkpointId: 'p', revision: 1, requestId: 'request' })).rejects.toBe(conflict);
  expect(status).not.toHaveBeenCalled();
  expect(client.historyCommandGlobal).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ operation: "asset_copy_bindings" }));
});
it('reads a persisted projection without touching legacy session storage', async () => {
  const read = vi.spyOn(agentRuntimeStore, 'getSession').mockImplementation(() => { throw new Error('unexpected SQL read'); });
  const client = remote({ uiSnapshot: vi.fn(async () => encode(snapshot)), seedUi: vi.fn() });
  const facade = new RuntimeFacade(() => client);
  expect(await facade.uiSnapshotAuthoritative('s')).toEqual(snapshot);
  expect(read).not.toHaveBeenCalled(); expect(client.seedUi).not.toHaveBeenCalled();
});

it('uses only Rust regardless of retired transport flags', () => {
  vi.stubEnv('SYNAX_RUNTIME_SIDECAR_SUPERVISOR', '1');
  expect(new RuntimeFacade(() => null).streamMode()).toBe('authoritative');
  expect(new RuntimeFacade(() => null).streamMode()).toBe('authoritative');
});

it('projects cache, aggregate usage, and context composition from sidecar history', async () => {
  const step = {
    id: 'step-1',
    sessionId: 's',
    runId: 'run-1',
    index: 0,
    status: 'completed',
    model: 'deepseek-flash',
    startedAt: '2026-10-17T00:00:00.000Z',
    completedAt: '2026-10-17T00:00:01.000Z',
    finishReason: 'stop',
    metadata: {
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        prompt_tokens_details: { cached_tokens: 50 },
      },
      contextComposition: {
        version: 2,
        messages: 20,
        tools: 10,
        mcp: 5,
        skills: 5,
        system: 0,
        total: 40,
        measuredAt: '2026-10-17T00:00:01.000Z',
      },
    },
  };
  const data: Record<string, unknown[]> = {
    list_runs: [{
      id: 'run-1', sessionId: 's', status: 'completed',
      startedAt: '2026-10-17T00:00:00.000Z', completedAt: '2026-10-17T00:00:01.000Z',
    }],
    list_steps: [step],
    list_tool_calls: [{ id: 'tool-1', sessionId: 's' }],
    list_work: [],
    list_aux_usage: [],
  };
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      session: { id: 's', status: 'completed', parentSessionId: null },
      run: null, cursor: 1, liveChunks: [], completedStepIds: ['step-1'],
    })),
    sessionList: vi.fn(async () => encode({
      items: [{ id: 's', parentSessionId: null }],
    })),
    historyCommand: vi.fn(async (input: { operation: string }) =>
      encode({ items: data[input.operation] ?? [] })),
  });

  const stats = await new RuntimeFacade(() => client).sessionStatsAuthoritative('s');
  expect((stats.cache as { latest: { ratio: number } }).latest.ratio).toBe(0.5);
  expect((stats.cache as { session: { weightedRatio: number } }).session.weightedRatio).toBe(0.5);
  expect((stats.usage as { self: { input: number; output: number } }).self).toMatchObject({ input: 100, output: 20 });
  expect(stats.contextComposition).toMatchObject({ total: 40 });
});

it('reports execution time without human waits or unfinished steps', async () => {
  const step = (overrides: Record<string, unknown>) => ({
    sessionId: 's',
    runId: 'run-1',
    model: null,
    finishReason: 'stop',
    metadata: {},
    ...overrides,
  });
  const data: Record<string, unknown[]> = {
    list_runs: [{
      id: 'run-1', sessionId: 's', status: 'completed',
      startedAt: '2026-10-17T00:00:00.000Z', completedAt: '2026-10-17T03:00:00.000Z',
    }],
    list_steps: [
      step({ id: 'step-quick', index: 0, status: 'completed',
        startedAt: '2026-10-17T00:00:00.000Z', completedAt: '2026-10-17T00:00:30.000Z' }),
      
      step({ id: 'step-asked', index: 1, status: 'completed', finishReason: 'human_input_resolved',
        startedAt: '2026-10-17T00:01:00.000Z', completedAt: '2026-10-17T03:00:00.000Z' }),
      step({ id: 'step-open', index: 2, status: 'running',
        startedAt: '2026-10-17T04:00:00.000Z', completedAt: null }),
    ],
    list_tool_calls: [],
    list_work: [],
    list_aux_usage: [],
    list_messages: [],
    list_interactions: [{
      id: 'hitl-1', sessionId: 's', stepId: 'step-asked', status: 'answered',
      createdAt: '2026-10-17T00:01:10.000Z', resolvedAt: '2026-10-17T02:50:00.000Z',
    }],
    list_permissions: [],
  };
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      session: { id: 's', status: 'completed', parentSessionId: null },
      run: null, cursor: 1, liveChunks: [], completedStepIds: ['step-quick', 'step-asked'],
    })),
    sessionList: vi.fn(async () => encode({
      items: [{ id: 's', parentSessionId: null }],
    })),
    historyCommand: vi.fn(async (input: { operation: string }) =>
      encode({ items: data[input.operation] ?? [] })),
  });

  const stats = await new RuntimeFacade(() => client).sessionStatsAuthoritative('s');
  
  expect(stats.runningDuration).toBe(30_000 + 610_000);
});

it('awaits the store commit before proving the projection is published', async () => {
  const flush = vi.spyOn(agentRuntimeStore, 'flushSession').mockResolvedValue();
  const recordState = vi.fn(async () => encode({ status: 'queued', updatedAt: 'now' }));
  const uiSnapshot = vi.fn(async()=>encode(snapshot));
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: ['record_state_v1'] })),
    recordState,
    uiSnapshot,
    seedUi: vi.fn(),
  });
  await new RuntimeFacade(()=>client).ensureUiProjection('s');
  expect(flush).toHaveBeenCalledWith('s');
  
  expect(recordState).toHaveBeenCalledWith('s');
  expect(uiSnapshot).not.toHaveBeenCalled();
  expect(client.seedUi).not.toHaveBeenCalled();
});

it('does not flush or read the UI projection for process lease mirrors', async () => {
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: ['control_current_v1'] })),
    snapshot: vi.fn(async () => ({ epoch: 1, revision: 2 })),
    controlCommand: vi.fn(async () => ({ stateJson: encode({}) })),
  });
  const facade = new RuntimeFacade(() => client);
  const ensure = vi.spyOn(facade, 'ensureUiProjection');
  await facade.controlCommand({
    sessionId: 's',
    requestId: 'lease:something:lease_open:none',
    operation: 'lease_open',
    payload: { leaseId: 'something' },
  });
  expect(ensure).not.toHaveBeenCalled();
  expect(client.snapshot).not.toHaveBeenCalled();
  expect(client.controlCommand).toHaveBeenCalledOnce();
  expect(client.controlCommand).toHaveBeenCalledWith(expect.objectContaining({
    epoch: 0, revision: 0, operation: 'lease_update',
    payload: { operation: 'lease_open', lease: { leaseId: 'something' } },
  }));
});

it('lets an archive/restore/stop patch through for a session the sidecar cannot replay', async () => {
  const flush = vi.spyOn(agentRuntimeStore, 'flushSession').mockResolvedValue();
  const controlCommand = vi.fn(async () => ({ stateJson: encode({}), epoch: 0, revision: 1 }));
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: [] })),
    snapshot: vi.fn(async () => ({ epoch: 0, revision: 0 })),
    controlCommand,
    isSessionUnavailable: vi.fn(() => true),
  });
  const facade = new RuntimeFacade(() => client);
  await facade.controlCommand({
    sessionId: 'broken', requestId: 'archive-1', operation: 'session_patch', payload: { patch: {} },
  });
  expect(flush).not.toHaveBeenCalled();
  expect(controlCommand).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: 'broken', operation: 'session_patch',
  }));

  
  const ensure = vi.spyOn(facade, 'ensureUiProjection').mockResolvedValue();
  await facade.controlCommand({ sessionId: 'broken', requestId: 'run-1', operation: 'run_patch', payload: {} });
  expect(ensure).toHaveBeenCalledWith('broken');
});

it('stops an unserviceable session through the status patch when its projection cannot be read', async () => {
  const hydrate = vi.spyOn(agentRuntimeStore, 'hydrateSession').mockResolvedValue();
  const controlCommand = vi.fn(async () => ({ stateJson: encode({}), epoch: 0, revision: 1 }));
  const unavailable = () => new RuntimeSidecarError({ type: 'error', code: 'session_unavailable', message: 'corrupt history' });
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: [] })),
    snapshot: vi.fn(async () => ({ epoch: 0, revision: 0 })),
    uiSnapshot: vi.fn(async () => { throw unavailable(); }),
    controlCommand,
    isSessionUnavailable: vi.fn(() => true),
  });
  const facade = new RuntimeFacade(() => client);
  await facade.stopSessionAuthoritative('broken', 'interrupted', 'User requested session stop.');
  expect(controlCommand).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: 'broken', operation: 'session_patch',
    payload: expect.objectContaining({ patch: expect.objectContaining({ status: 'interrupted' }) }),
  }));
  expect(hydrate).toHaveBeenCalledWith('broken', true);
});

it('shares concurrent reads of the same history collection', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const historyCommand = vi.fn(async () => {
    await gate;
    return encode({ items: [{ id: 'tool-1', sessionId: 's' }] });
  });
  const facade = new RuntimeFacade(() => remote({ historyCommand }));
  const first = facade.listHistoryObjects('s', 'list_tool_calls');
  const second = facade.listHistoryObjects('s', 'list_tool_calls');
  await Promise.resolve();
  expect(historyCommand).toHaveBeenCalledOnce();
  release();
  await expect(Promise.all([first, second])).resolves.toEqual([
    [{ id: 'tool-1', sessionId: 's' }],
    [{ id: 'tool-1', sessionId: 's' }],
  ]);
});

it('reads current control state without a UI snapshot or revision lookup', async () => {
  vi.spyOn(agentRuntimeStore, 'flushSession').mockResolvedValue();
  const client = remote({
    connect: vi.fn(async () => ({ capabilities: ['control_current_v1'] })),
    snapshot: vi.fn(), uiSnapshot: vi.fn(),
    controlCommand: vi.fn(async () => ({ stateJson: encode({ processLeases: [] }) })),
  });
  const facade = new RuntimeFacade(() => client);
  await Promise.all([facade.controlState('s'), facade.controlState('s')]);
  expect(client.controlCommand).toHaveBeenCalledOnce();
  expect(client.snapshot).not.toHaveBeenCalled();
  expect(client.uiSnapshot).not.toHaveBeenCalled();
});
it('does not hide failures or attempt SQL fallback when Rust already owns the projection', async () => {
  const read = vi.spyOn(agentRuntimeStore, 'getSession').mockImplementation(() => { throw new Error('unexpected SQL read'); });
  const client = remote({ uiSnapshot: vi.fn(async () => { throw new RuntimeSidecarError({ type: 'error', code: 'STORAGE_UNAVAILABLE', message: 'storage unavailable' }); }) });
  await expect(new RuntimeFacade(() => client).uiSnapshotAuthoritative('s')).rejects.toThrow('storage unavailable');
  expect(read).not.toHaveBeenCalled();
});

it('leaves missing projections missing instead of seeding from a local working set', async () => {
  const missing = () => new RuntimeSidecarError({type:'error',code:'PROJECTION_MISSING',message:'missing'});
  const client = remote({connect:vi.fn(async()=>({capabilities:[]})),uiSnapshot:vi.fn().mockRejectedValue(missing()),seedUi:vi.fn()});
  await expect(new RuntimeFacade(()=>client).ensureUiProjection('s')).rejects.toMatchObject({code:'PROJECTION_MISSING'});
  expect(client.seedUi).not.toHaveBeenCalled();
  const modern = remote({
    connect: vi.fn(async () => ({ capabilities: ['record_state_v1'] })),
    recordState: vi.fn().mockRejectedValue(missing()),
    uiSnapshot: vi.fn(),
    seedUi: vi.fn(),
  });
  await expect(new RuntimeFacade(()=>modern).ensureUiProjection('s')).rejects.toMatchObject({code:'PROJECTION_MISSING'});
  expect(modern.uiSnapshot).not.toHaveBeenCalled();
  expect(modern.seedUi).not.toHaveBeenCalled();
});
it('submits the terminal run document to Rust and propagates persistence failure without local writes', async () => {
  const updateRun = vi.spyOn(agentRuntimeStore, 'updateRun').mockImplementation(() => { throw new Error('must not write local run'); });
  const updateSession = vi.spyOn(agentRuntimeStore, 'updateSession').mockImplementation(() => { throw new Error('must not write local session'); });
  const run = { id: 'r', sessionId: 's', status: 'failed', completedAt: '2026-10-16T12:00:00.123Z', currentStep: 4, stopReason: 'provider error' } as never;
  const finishRun = vi.fn().mockResolvedValue({ epoch: 2, revision: 3, cursor: 10 });
  const historyCommand = vi.fn().mockResolvedValue(encode({ revision: 1 }));
  const client = remote({ snapshot: vi.fn(async () => ({ epoch: 1, revision: 2 })), uiSnapshot: vi.fn(async () => encode({ ...snapshot, session: { id: "s", status: "failed" } })), finishRun, historyCommand });
  const facade = new RuntimeFacade(() => client);
  await facade.finishExecution('s', run);
  expect(finishRun).toHaveBeenCalledWith({ sessionId: 's', requestId: 'finish:r', runId: 'r', status: 'failed', epoch: 1, revision: 2, run });
  expect(historyCommand).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 's', operation: 'append_entities' }));
  finishRun.mockRejectedValueOnce(new Error('fsync unavailable'));
  await expect(facade.finishExecution('s', run)).rejects.toThrow('fsync unavailable');
  expect(updateRun).not.toHaveBeenCalled(); expect(updateSession).not.toHaveBeenCalled();
});

it('does not rescan SQLite history after an authoritative terminal finish', async () => {
  const reads = [
    vi.spyOn(agentRuntimeStore, 'listMessages'),
    vi.spyOn(agentRuntimeStore, 'listRuns'),
    vi.spyOn(agentRuntimeStore, 'listToolCalls'),
    vi.spyOn(agentRuntimeStore, 'listEvents'),
  ];
  const run = { id: 'r', sessionId: 's', status: 'completed', completedAt: '2026-10-17T00:00:00.000Z', currentStep: 1, metadata: {} } as never;
  const client = remote({
    snapshot: vi.fn(async () => ({ epoch: 1, revision: 2 })),
    finishRun: vi.fn().mockResolvedValue({ epoch: 1, revision: 3 }),
    historyCommand: vi.fn().mockResolvedValue(encode({ revision: 1 })),
  });
  await new RuntimeFacade(() => client).finishExecution('s', run);
  expect(reads.every((read) => read.mock.calls.length === 0)).toBe(true);
});

it('waits for pending work or context history writes before authoritative finish', async () => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const facade = new RuntimeFacade(() => remote({
    snapshot: vi.fn(async () => ({ epoch: 1, revision: 2 })),
    finishRun: vi.fn().mockResolvedValue({ epoch: 1, revision: 3 }),
    historyCommand: vi.fn(async () => { await gate; return encode({ revision: 1 }); }),
  }));
  const pending = facade.persistHistoryObject('s', 'runtime.work', { id: 'w', sessionId: 's', status: 'active' });
  let finished = false;
  const finish = facade.finishExecution('s', { id: 'r', sessionId: 's', status: 'completed', completedAt: '2026-10-17T00:00:00Z', currentStep: 1, metadata: {} } as never).then(() => { finished = true; });
  await Promise.resolve();
  expect(finished).toBe(false);
  release();
  await pending;
  await finish;
  expect(finished).toBe(true);
});

it('does not seed a missing projection from legacy SQL during a read', async () => {
  const read = vi.spyOn(agentRuntimeStore, 'getSession').mockImplementation(() => { throw new Error('unexpected SQL'); });
  const client = remote({ uiSnapshot: vi.fn().mockRejectedValue(new RuntimeSidecarError({ type: 'error', code: 'PROJECTION_MISSING', message: 'missing' })), seedUi: vi.fn() });
  await expect(new RuntimeFacade(() => client).uiSnapshotAuthoritative('s')).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
  expect(read).not.toHaveBeenCalled();
  expect(client.seedUi).not.toHaveBeenCalled();
});

it('publishes history entities in a single Rust append command without a Node head read/replace race', async () => {
  const historyCommand = vi.fn().mockResolvedValue(encode({ revision: 1 }));
  const facade = new RuntimeFacade(() => remote({ historyCommand }));
  const record = { id: 'tool', sessionId: 's', status: 'completed' };
  await facade.persistHistoryObject('s', 'runtime.tool_call', record);
  expect(historyCommand).toHaveBeenCalledOnce();
  expect(historyCommand).toHaveBeenCalledWith({
    sessionId: 's', requestId: expect.stringMatching(/^history-append:[a-f0-9]{64}$/),
    operation: 'append_entities', payload: { objects: [{ kind: 'runtime.tool_call', value: record }] },
  });
  const original = historyCommand.mock.calls[0][0].requestId;
  await facade.persistHistoryObject('s', 'runtime.tool_call', record);
  expect(historyCommand.mock.calls[1][0].requestId).toBe(original);
  historyCommand.mockRejectedValueOnce(new Error('disk unavailable'));
  await expect(facade.persistHistoryObject('s', 'runtime.tool_call', record)).rejects.toThrow('disk unavailable');
});

it('keeps history frames bounded and uploads large entities through verified blobs', async () => {
  const historyCommand = vi.fn().mockResolvedValue(encode({ revision: 1 }));
  const facade = new RuntimeFacade(() => remote({ historyCommand }));
  const chunks = Array.from({ length: 300 }, (_, index) => ({ type: 'message', message: { id: `m-${index}`, sessionId: 's', content: 'x'.repeat(4_000) } }));
  await facade.persistStreamHistory('s', chunks as never);
  expect(historyCommand.mock.calls.length).toBeGreaterThan(1);
  const requests = historyCommand.mock.calls.map(([input]) => input);
  expect(requests.every(input => input.operation === 'append_entities' && input.payload.objects.length <= 256 && Buffer.byteLength(JSON.stringify(input.payload)) < 1024 * 1024)).toBe(true);
  expect(requests.flatMap(input => input.payload.objects).length).toBe(300);
  const beforeUpload = requests.length;
  await facade.persistHistoryObject('s', 'runtime.message', { id: 'large', sessionId: 's', content: 'x'.repeat(800 * 1024) });
  const uploaded = historyCommand.mock.calls.slice(beforeUpload).map(([input]) => input);
  expect(uploaded.map(input => input.operation)).toContain('put_blob_chunk');
  expect(uploaded.map(input => input.operation)).toContain('put_blob_manifest');
  expect(uploaded.map(input => input.operation)).toContain('append_entities_blob');
  expect(uploaded.every(input => Buffer.byteLength(JSON.stringify(input.payload)) < 768 * 1024)).toBe(true);
  
  await facade.persistHistoryObject('s', 'runtime.message', { id: 'too-large', sessionId: 's', content: 'x'.repeat(5 * 1024 * 1024) });
  const written = historyCommand.mock.calls
    .map(([input]) => input)
    .flatMap(input => input.payload?.objects ?? [])
    .find((object: { value?: { id?: string } }) => object.value?.id === 'too-large');
  const value = written.value as { content: string; metadata?: { contentRef?: unknown } };
  expect(value.content.length).toBeLessThan(10_000);
  expect(value.metadata?.contentRef).toBeTruthy();
  expect(Buffer.byteLength(JSON.stringify(['runtime.message', value, []]))).toBeLessThanOrEqual(2 * 1024 * 1024);
});

it('still refuses an entity that bypasses the budget guard', async () => {
  const historyCommand = vi.fn().mockResolvedValue(encode({ revision: 1 }));
  await expect(
    appendHistoryPayload({ historyCommand } as never, 's', 'request-1', {
      objects: [{ kind: 'runtime.message', value: { id: 'raw-too-large', content: 'x'.repeat(5 * 1024 * 1024) } }],
    }),
  ).rejects.toMatchObject({
    code: 'HISTORY_ENTITY_TOO_LARGE',
    kind: 'runtime.message',
    entityId: 'raw-too-large',
  });
});

it('returns one history page and forwards opaque incremental cursors without hydrating all collections', async () => {
  const rawCursor = { sessionId: 's', generation: 1, after: 's/73/changes/0001/~' };
  const historyCommand = vi.fn(async () => encode({
    messages: [{id:'m', content:'new'}], runs:[], steps:[], toolCalls:[], events:[], permissions:[], removed:[],
    historyWindow: { revision:2, epoch:1, generation:1, syncCursor:rawCursor, olderCursor:rawCursor, incremental:true },
  }));
  const facade = new RuntimeFacade(() => remote({ historyCommand }));
  const all = vi.spyOn(facade, 'listHistoryObjects');
  const since = Buffer.from(JSON.stringify(rawCursor)).toString('base64url');
  const result = await facade.historyWindowAuthoritative('s', undefined, since);
  expect(historyCommand).toHaveBeenCalledOnce();
  expect(historyCommand).toHaveBeenCalledWith(expect.objectContaining({ operation:'history_sync', payload:{cursor:undefined, since:rawCursor, transcript:true, limit:100} }));
  expect(all).not.toHaveBeenCalled();
  expect(result.historyWindow.syncCursor).toBe(since);
  expect(result.messages).toEqual([{id:'m',content:'new'}]);
});

it('requests a 100-message tail and resumes client eviction boundaries within the runtime generation', async () => {
  const historyCommand = vi.fn(async () => encode({
    messages: [], runs: [], steps: [], toolCalls: [], events: [], permissions: [], removed: [],
    historyWindow: { revision: 2, epoch: 1, generation: 1, incremental: false },
  }));
  const facade = new RuntimeFacade(() => remote({ historyCommand }));
  const before = { generation: 1, rows: { messages: 'm100', steps: 'step80' } };
  const result = await facade.historyWindowAuthoritative('s', undefined, undefined, false, JSON.stringify(before));
  expect(historyCommand).toHaveBeenCalledWith(expect.objectContaining({ operation: 'history_sync',
    payload: { cursor: undefined, since: undefined, transcript: true, limit: 100, before },
  }));
  expect(result.historyWindow.messageLimit).toBe(100);
  await expect(facade.historyWindowAuthoritative('s', undefined, undefined, false, '{')).rejects.toMatchObject({ code: 'INVALID_COMMAND' });
  expect(historyCommand).toHaveBeenCalledTimes(1);
});

it('reads badges from the sparse IPC view without a full list and shares only concurrent reads', async () => {
  const sessionList = vi.fn(async () => encode({ items: [{ id: 's', status: 'running' }] }));
  const facade = new RuntimeFacade(() => remote({ sessionList }));
  await Promise.all([facade.listSessionBadges(), facade.listSessionBadges()]);
  expect(sessionList).toHaveBeenCalledExactlyOnceWith(undefined, 'badges');
  sessionList.mockResolvedValue(encode({ items: [{ id: 's', status: 'completed' }] }));
  expect((await facade.listSessionBadges())[0].status).toBe('completed');
});

it('reads the import progress on every call instead of caching a stale phase', async () => {
  const storageUpgradeStatus = vi.fn(async () => ({ phase: 'importing', done: 1, total: 4, failed: 0 }));
  const facade = new RuntimeFacade(() => remote({ storageUpgradeStatus }));
  await expect(facade.storageUpgradeStatus()).resolves.toMatchObject({ phase: 'importing', done: 1 });
  storageUpgradeStatus.mockResolvedValue({ phase: 'ready', done: 4, total: 4, failed: 0 });
  await expect(facade.storageUpgradeStatus()).resolves.toMatchObject({ phase: 'ready', done: 4 });
  expect(storageUpgradeStatus).toHaveBeenCalledTimes(2);
});

it('plans a repair by default and only applies it when the caller says so', async () => {
  const sessionRepair = vi.fn(async () => ({
    mode: 'truncate' as const, keepFrames: 2, dropFrames: 1, keepCommit: 2, missingPayloads: 0,
  }));
  const facade = new RuntimeFacade(() => remote({ sessionRepair }));
  await facade.sessionRepair('s');
  await facade.sessionRepair('s', false);
  expect(sessionRepair.mock.calls).toEqual([['s', true], ['s', false]]);
});

it.each(["starting", "STORAGE_UNAVAILABLE"])(
  "retries the first list while the sidecar answers %s, then becomes ready",
  async (code) => {
    let calls = 0;
    const sessionList = vi.fn(async () => {
      calls += 1;
      if (calls <= 3) throw new RuntimeSidecarError({ type: "error", code, message: "store is not ready" });
      return encode({ items: [{ id: "s", status: "completed" }] });
    });
    const sleeps: number[] = [];
    const facade = new RuntimeFacade(() => remote({ sessionList }), {}, {
      sleep: async (milliseconds) => { sleeps.push(milliseconds); },
    });
    await expect(facade.listSessionProjection()).resolves.toEqual([{ id: "s", status: "completed" }]);
    expect(sessionList).toHaveBeenCalledTimes(4);
    expect(sleeps).toEqual([100, 200, 400]);
  },
);

it("stops retrying once the store answered, so a later storage fault surfaces at once", async () => {
  let calls = 0;
  const sessionList = vi.fn(async () => {
    calls += 1;
    if (calls === 1) return encode({ items: [] });
    throw new RuntimeSidecarError({ type: "error", code: "STORAGE_UNAVAILABLE", message: "disk gone" });
  });
  const sleeps: number[] = [];
  const facade = new RuntimeFacade(() => remote({ sessionList }), {}, {
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
  });
  await facade.listSessionProjection();
  await expect(facade.listSessionProjection()).rejects.toThrow("disk gone");
  expect(sessionList).toHaveBeenCalledTimes(2);
  expect(sleeps).toEqual([]);
});

it("does not retry a fault that is not the store starting", async () => {
  const sessionList = vi.fn().mockRejectedValue(
    new RuntimeSidecarError({ type: "error", code: "DISK_FULL", message: "no space" }),
  );
  const sleeps: number[] = [];
  const facade = new RuntimeFacade(() => remote({ sessionList }), {}, {
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
  });
  await expect(facade.listSessionProjection()).rejects.toMatchObject({ code: "DISK_FULL" });
  expect(sessionList).toHaveBeenCalledOnce();
  expect(sleeps).toEqual([]);
});

it("reports a definite error within the bounded budget when the store never opens", async () => {
  const sessionList = vi.fn().mockRejectedValue(
    new RuntimeSidecarError({ type: "error", code: "starting", message: "store is not ready" }),
  );
  const sleeps: number[] = [];
  const facade = new RuntimeFacade(() => remote({ sessionList }), {}, {
    delaysMs: [10, 20],
    budgetMs: 100,
    sleep: async (milliseconds) => { sleeps.push(milliseconds); },
  });
  await expect(facade.listSessionProjection()).rejects.toMatchObject({
    code: "STORAGE_UNAVAILABLE",
    message: expect.stringContaining("did not become available after 3 attempts"),
  });
  expect(sessionList).toHaveBeenCalledTimes(3);
  expect(sleeps).toEqual([10, 20]);
});

it("returns an empty control state for an unavailable session without asking the sidecar", async () => {
  const flushSession = vi.spyOn(agentRuntimeStore, "flushSession").mockResolvedValue();
  const controlCommand = vi.fn();
  const client = remote({
    isSessionUnavailable: vi.fn(() => true),
    controlCommand,
  });
  await expect(new RuntimeFacade(() => client).controlState("s")).resolves.toEqual({
    permissions: [], runtimeControl: null, executionLease: null, processLeases: [],
  });
  expect(controlCommand).not.toHaveBeenCalled();
  expect(flushSession).not.toHaveBeenCalled();
});

it("returns an empty control state for a session the client knows has no projection", async () => {
  const flushSession = vi.spyOn(agentRuntimeStore, "flushSession").mockResolvedValue();
  const controlCommand = vi.fn();
  const client = remote({
    isSessionUnavailable: vi.fn(() => false),
    isProjectionMissing: vi.fn(() => true),
    controlCommand,
  });
  await expect(new RuntimeFacade(() => client).controlState("s")).resolves.toEqual({
    permissions: [], runtimeControl: null, executionLease: null, processLeases: [],
  });
  expect(controlCommand).not.toHaveBeenCalled();
  expect(flushSession).not.toHaveBeenCalled();
});

it("keeps a missing projection's control state consumable by lease readers", async () => {
  
  vi.spyOn(agentRuntimeStore, "flushSession").mockResolvedValue();
  const client = remote({
    isSessionUnavailable: vi.fn(() => false),
    isProjectionMissing: vi.fn(() => false),
    connect: vi.fn(async () => ({ capabilities: ["control_current_v1"] })),
    controlCommand: vi.fn(async () => {
      throw new RuntimeSidecarError({
        type: "error", code: "PROJECTION_MISSING", message: "no projection",
      });
    }),
  });
  const state = await new RuntimeFacade(() => client).controlState("s") as {
    permissions: unknown[];
    processLeases: Array<{ kind?: string; state?: string; workerOwned?: boolean }>;
  };
  expect(state.permissions).toEqual([]);
  expect(() => state.processLeases.some(
    lease => lease.kind === "background" && lease.state !== "closed",
  )).not.toThrow();
});

it("answers a missing projection as a value for list-driven reads", async () => {
  const uiSnapshot = vi.fn();
  const client = remote({
    uiSnapshotIfPresent: vi.fn(async () => null),
    uiSnapshot,
  });
  await expect(new RuntimeFacade(() => client).uiSnapshotIfPresent("history")).resolves.toBeNull();
  expect(uiSnapshot).not.toHaveBeenCalled();
});

it("decodes a projection that is present", async () => {
  const client = remote({
    uiSnapshotIfPresent: vi.fn(async () => encode(snapshot)),
  });
  await expect(new RuntimeFacade(() => client).uiSnapshotIfPresent("s")).resolves.toMatchObject({
    session: { id: "s" },
    cursor: 1400,
  });
});

it("degrades to an empty control state when the sidecar refuses the session mid-read", async () => {
  vi.spyOn(agentRuntimeStore, "flushSession").mockResolvedValue();
  const client = remote({
    isSessionUnavailable: vi.fn(() => false),
    connect: vi.fn(async () => ({ capabilities: ["control_current_v1"] })),
    controlCommand: vi.fn(async () => {
      throw new RuntimeSidecarError({
        type: "error", code: "session_unavailable", message: "corrupt history", kind: "corrupt",
      } as never);
    }),
  });
  await expect(new RuntimeFacade(() => client).controlState("s")).resolves.toEqual({
    permissions: [], runtimeControl: null, executionLease: null, processLeases: [],
  });
});

it("keeps the degraded control state consumable by lease readers", async () => {
  
  const client = remote({ isSessionUnavailable: vi.fn(() => true), controlCommand: vi.fn() });
  const state = await new RuntimeFacade(() => client).controlState("s") as {
    processLeases: Array<{ kind?: string; state?: string; workerOwned?: boolean }>;
  };
  expect(() => state.processLeases.some(
    lease => lease.kind === "background" && lease.state !== "closed",
  )).not.toThrow();
});

it("still throws control-state failures that are not a session refusal", async () => {
  vi.spyOn(agentRuntimeStore, "flushSession").mockResolvedValue();
  const failure = new RuntimeSidecarError({ type: "error", code: "STORAGE_UNAVAILABLE", message: "disk gone" });
  const client = remote({
    isSessionUnavailable: vi.fn(() => false),
    connect: vi.fn(async () => ({ capabilities: ["control_current_v1"] })),
    controlCommand: vi.fn(async () => { throw failure; }),
  });
  await expect(new RuntimeFacade(() => client).controlState("s")).rejects.toBe(failure);
});

it('answers a non-session scope locally instead of asking the runtime', async () => {
  const uiSnapshot = vi.fn(async () => encode(snapshot));
  const client = remote({ connect: vi.fn(async () => ({ capabilities: [] })), uiSnapshot });
  const facade = new RuntimeFacade(() => client);

  await expect(facade.uiSnapshotAuthoritative('asset:asset_abc')).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
  expect(await facade.uiSnapshotIfPresent('asset:asset_abc')).toBeNull();
  expect(uiSnapshot).not.toHaveBeenCalled();
});

it('leaves a newer run untouched when a stopped run finalizer arrives late', async () => {
  const controlCommand = vi.fn();
  const client = remote({
    uiSnapshot: vi.fn(async () => encode({
      ...snapshot, session: { ...snapshot.session, status: 'running', activeRunId: 'new-run' },
      run: { id: 'new-run', sessionId: 's', status: 'running' },
    })),
    snapshot: vi.fn(async () => ({ epoch: 2, revision: 1, activeRunId: 'new-run' })),
    controlCommand,
  });
  const facade = new RuntimeFacade(() => client);
  await facade.stopSessionAuthoritative('s', 'interrupted', 'Stopped by user.', 'old-run');
  expect(controlCommand).not.toHaveBeenCalled();
});
