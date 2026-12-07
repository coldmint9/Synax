import { describe, expect, it, vi } from 'vitest';
import { asSchema } from '../../../infrastructure/llm-runtime/tool-schema.js';
import type { AgentRun, AgentSession, ToolCallRecord } from '../contracts.js';
import { SessionQueryError } from '../session-query/errors.js';
import {
  sessionControlArgsSchema,
  sessionSendArgsSchema,
  sessionTailQuerySchema,
  sessionWaitQuerySchema,
} from '../session-control/contracts.js';
import { SessionControlError } from '../session-control/errors.js';
import { resolveDelivery } from '../session-control/policy.js';
import {
  SessionControlService,
  type SessionControlDeps,
} from '../session-control/service.js';

const NOW = '2026-11-24T00:00:00.000Z';

function session(
  overrides: Partial<AgentSession> & { id: string },
): AgentSession {
  return {
    projectId: 'project-alpha',
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: 'synax',
    status: 'completed',
    title: overrides.id,
    prompt: 'do the thing',
    contextSnapshotId: null,
    thinkingMode: 'standard',
    permissionRules: [],
    createdAt: NOW,
    updatedAt: NOW,
    completedAt: NOW,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    mcpServerIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: {},
    ...overrides,
  };
}

function run(overrides: Partial<AgentRun> & { id: string; sessionId: string }): AgentRun {
  return {
    status: 'completed',
    startedAt: NOW,
    completedAt: NOW,
    triggerMessageId: null,
    currentStep: 1,
    stopReason: null,
    model: null,
    metadata: {},
    ...overrides,
  };
}

function toolCall(
  overrides: Partial<ToolCallRecord> & {
    id: string;
    sessionId: string;
    runId: string;
    startedAt: string;
  },
): ToolCallRecord {
  return {
    stepId: null,
    modelToolCallId: null,
    toolId: 'file.read',
    category: 'read',
    mutability: 'read',
    argsHash: 'hash',
    inputSummary: 'read a file',
    inputRef: null,
    outputSummary: 'ok',
    outputRef: null,
    status: 'completed',
    permissionDecisionId: null,
    endedAt: overrides.startedAt,
    error: null,
    ...overrides,
  };
}

function harness(
  sessions: AgentSession[],
  overrides: Partial<SessionControlDeps> = {},
) {
  const byId = new Map(sessions.map((item) => [item.id, item]));
  let clock = 1_000;
  const readQueue = vi.fn(async (): Promise<Array<{ message: string }>> => []);
  const deps: SessionControlDeps = {
    reader: {
      listSessions: vi.fn(async () => [...byId.values()]),
      getSession: vi.fn(async (sessionId: string) => {
        const found = byId.get(sessionId);
        if (!found)
          throw new SessionQueryError(
            'SESSION_NOT_FOUND',
            `Session ${sessionId} was not found.`,
          );
        return found;
      }),
      listMessages: vi.fn(async () => []),
    },
    listRuns: vi.fn(async () => []),
    listToolCalls: vi.fn(async () => []),
    inject: vi.fn(async () => true),
    readQueue,
    enqueue: vi.fn(async () => undefined),
    dispatch: vi.fn(async () => true),
    stop: vi.fn(async () => undefined),
    archive: vi.fn(async (target: AgentSession) => ({
      archivedSessionIds: [target.id],
      archivedAt: NOW,
    })),
    unarchive: vi.fn(async (target: AgentSession) => [target.id]),
    rename: vi.fn(async () => undefined),
    setPinned: vi.fn(async () => undefined),
    create: vi.fn(async () =>
      session({ id: 'created', status: 'queued', activeRunId: 'run-created' }),
    ),
    sleep: vi.fn(async () => {
      clock += 500;
    }),
    now: () => clock,
    ...overrides,
  };
  return {
    deps,
    byId,
    service: new SessionControlService(deps, 500),
    advance: (ms: number) => {
      clock += ms;
    },
  };
}

function expectCode(call: () => unknown, code: string): void {
  try {
    call();
  } catch (error) {
    expect(error).toBeInstanceOf(SessionControlError);
    expect((error as SessionControlError).code).toBe(code);
    return;
  }
  throw new Error(`Expected SessionControlError ${code}.`);
}

describe('session control policy', () => {
  it('refuses an actor that is not a root conversation', async () => {
    const { service } = harness([
      session({ id: 'actor', parentSessionId: 'root' }),
      session({ id: 'target' }),
    ]);
    await expect(
      service.send({ sessionId: 'target', text: 'hi', delivery: 'auto' }, 'actor'),
    ).rejects.toMatchObject({ code: 'ACTOR_NOT_ROOT', outcome: 'blocked' });
    await expect(
      service.control({ action: 'pin', sessionId: 'target' }, 'actor'),
    ).rejects.toMatchObject({ code: 'ACTOR_NOT_ROOT' });
  });

  it('refuses a conversation that targets itself', async () => {
    const { service } = harness([session({ id: 'actor' })]);
    await expect(
      service.send({ sessionId: 'actor', text: 'hi', delivery: 'auto' }, 'actor'),
    ).rejects.toMatchObject({ code: 'SELF_TARGET', outcome: 'blocked' });
  });

  it('refuses a supervised child as target', async () => {
    const { service } = harness([
      session({ id: 'actor' }),
      session({ id: 'child', parentSessionId: 'other-root' }),
    ]);
    await expect(
      service.send({ sessionId: 'child', text: 'hi', delivery: 'auto' }, 'actor'),
    ).rejects.toMatchObject({ code: 'TARGET_NOT_ROOT', outcome: 'blocked' });
  });

  it('reads a deleted target as missing and requires unarchive for an archived one', async () => {
    const { service } = harness([
      session({ id: 'actor' }),
      session({ id: 'gone', sessionMetadata: { deletedAt: NOW } }),
      session({ id: 'archived', sessionMetadata: { archivedAt: NOW } }),
    ]);
    await expect(
      service.send({ sessionId: 'gone', text: 'hi', delivery: 'auto' }, 'actor'),
    ).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', outcome: 'failed' });
    await expect(
      service.send({ sessionId: 'archived', text: 'hi', delivery: 'auto' }, 'actor'),
    ).rejects.toMatchObject({ code: 'TARGET_ARCHIVED', outcome: 'blocked' });
    await expect(
      service.control({ action: 'pin', sessionId: 'archived' }, 'actor'),
    ).rejects.toMatchObject({ code: 'TARGET_ARCHIVED' });
    await expect(
      service.control({ action: 'unarchive', sessionId: 'archived' }, 'actor'),
    ).resolves.toMatchObject({ action: 'unarchive', restoredSessionIds: ['archived'] });
  });

  it('refuses to unarchive a conversation that is not archived', async () => {
    const { service } = harness([
      session({ id: 'actor' }),
      session({ id: 'live' }),
    ]);
    await expect(
      service.control({ action: 'unarchive', sessionId: 'live' }, 'actor'),
    ).rejects.toMatchObject({ code: 'TARGET_NOT_ARCHIVED' });
  });

  it('resolves the delivery path from the live state and the user stop', () => {
    expectCode(
      () => resolveDelivery(session({ id: 'idle' }), 'inject'),
      'TARGET_NOT_RUNNING',
    );
    expect(resolveDelivery(session({ id: 'live', status: 'running' }), 'auto')).toBe(
      'inject',
    );
    expect(resolveDelivery(session({ id: 'idle' }), 'auto')).toBe('queue');
    expectCode(
      () =>
        resolveDelivery(
          session({ id: 'stopped', sessionMetadata: { manualStop: { at: NOW } } }),
          'queue',
        ),
      'TARGET_STOPPED',
    );
    expect(
      resolveDelivery(
        session({
          id: 'live',
          status: 'running',
          sessionMetadata: { manualStop: { at: NOW } },
        }),
        'inject',
      ),
    ).toBe('inject');
  });
});

describe('session.send', () => {
  it('injects into a live run with a provenance header', async () => {
    const { service, deps } = harness([
      session({ id: 'actor', title: 'Planner' }),
      session({ id: 'target', status: 'running', activeRunId: 'run-1' }),
    ]);
    const result = await service.send(
      { sessionId: 'target', text: '  say hello  ', delivery: 'auto' },
      'actor',
    );
    expect(result).toMatchObject({
      sessionId: 'target',
      delivery: 'injected',
      duplicate: false,
    });
    const [targetId, message, requestId] = vi.mocked(deps.inject).mock.calls[0];
    expect(targetId).toBe('target');
    expect(message).toBe('[Message from session actor · Planner]\nsay hello');
    expect(requestId.startsWith('session-send:')).toBe(true);
  });

  it('reports a run that ended before an injected message arrived', async () => {
    const { service } = harness(
      [
        session({ id: 'actor' }),
        session({ id: 'target', status: 'running', activeRunId: 'run-1' }),
      ],
      { inject: vi.fn(async () => false) },
    );
    await expect(
      service.send({ sessionId: 'target', text: 'hi', delivery: 'inject' }, 'actor'),
    ).rejects.toMatchObject({ code: 'TARGET_NOT_RUNNING', outcome: 'blocked' });
  });

  it('reports an identical waiting message instead of queueing it twice', async () => {
    const message = '[Message from session actor]\nhi';
    const { service, deps } = harness(
      [session({ id: 'actor', title: null }), session({ id: 'target' })],
      { readQueue: vi.fn(async () => [{ message }]) },
    );
    const result = await service.send(
      { sessionId: 'target', text: 'hi', delivery: 'queue' },
      'actor',
    );
    expect(result).toMatchObject({ delivery: 'queued', duplicate: true, queueSize: 1 });
    expect(deps.enqueue).not.toHaveBeenCalled();
    expect(deps.dispatch).not.toHaveBeenCalled();
  });

  it('reports whether the queued turn started now', async () => {
    const queue: Array<{ message: string }> = [];
    const { service, deps } = harness(
      [session({ id: 'actor', title: null }), session({ id: 'target' })],
      {
        readQueue: vi.fn(async () => queue.map((item) => ({ ...item }))),
        enqueue: vi.fn(async (_sessionId: string, message: string) => {
          queue.push({ message });
        }),
        dispatch: vi.fn(async () => true),
      },
    );
    const result = await service.send(
      { sessionId: 'target', text: 'hi', delivery: 'queue' },
      'actor',
    );
    expect(deps.enqueue).toHaveBeenCalledWith(
      'target',
      '[Message from session actor]\nhi',
    );
    expect(result).toMatchObject({ delivery: 'dispatched', duplicate: false, queueSize: 1 });

    const busy = harness(
      [session({ id: 'actor', title: null }), session({ id: 'target' })],
      { dispatch: vi.fn(async () => false) },
    );
    await expect(
      busy.service.send({ sessionId: 'target', text: 'hi', delivery: 'queue' }, 'actor'),
    ).resolves.toMatchObject({ delivery: 'queued' });
  });
});

describe('session.control', () => {
  it('stops a live conversation and reports the settled state', async () => {
    const target = session({ id: 'target', status: 'running', activeRunId: 'run-1' });
    const { service, deps, byId } = harness(
      [session({ id: 'actor' }), target],
      {
        stop: vi.fn(async (row: AgentSession) => {
          byId.set(row.id, { ...row, status: 'interrupted', activeRunId: null });
        }),
      },
    );
    const result = await service.control(
      { action: 'stop', sessionId: 'target', reason: 'the user asked' },
      'actor',
    );
    expect(deps.stop).toHaveBeenCalledWith(target, 'the user asked');
    expect(result).toMatchObject({ action: 'stop', status: 'interrupted', activeRunId: null });
  });

  it('leaves an idle conversation alone', async () => {
    const { service, deps } = harness([
      session({ id: 'actor' }),
      session({ id: 'target' }),
    ]);
    const result = await service.control({ action: 'stop', sessionId: 'target' }, 'actor');
    expect(deps.stop).not.toHaveBeenCalled();
    expect(result).toMatchObject({ action: 'stop', status: 'completed' });
  });

  it('applies archive, rename and pin through their ports', async () => {
    const { service, deps } = harness([
      session({ id: 'actor' }),
      session({ id: 'target' }),
    ]);
    await expect(
      service.control({ action: 'archive', sessionId: 'target', reason: 'done' }, 'actor'),
    ).resolves.toMatchObject({ action: 'archive', archivedSessionIds: ['target'] });
    expect(deps.archive).toHaveBeenCalledWith(expect.objectContaining({ id: 'target' }), 'done');

    await expect(
      service.control({ action: 'rename', sessionId: 'target', title: '  New name  ' }, 'actor'),
    ).resolves.toMatchObject({ action: 'rename', title: 'New name' });
    expect(deps.rename).toHaveBeenCalledWith(expect.objectContaining({ id: 'target' }), 'New name');

    await expect(
      service.control({ action: 'pin', sessionId: 'target' }, 'actor'),
    ).resolves.toMatchObject({ action: 'pin', pinned: true });
    await expect(
      service.control({ action: 'unpin', sessionId: 'target' }, 'actor'),
    ).resolves.toMatchObject({ action: 'unpin', pinned: false });
    expect(deps.setPinned).toHaveBeenCalledTimes(2);
  });

  it('defaults the workspace when creating and reports the started row', async () => {
    const { service, deps } = harness([session({ id: 'actor' })]);
    const result = await service.control(
      { action: 'create', prompt: 'build the thing', model: 'model-x' },
      'actor',
    );
    expect(deps.create).toHaveBeenCalledWith({
      actorSessionId: 'actor',
      projectId: 'project-alpha',
      prompt: 'build the thing',
      title: undefined,
      model: 'model-x',
    });
    expect(result).toMatchObject({
      action: 'create',
      sessionId: 'created',
      status: 'queued',
      activeRunId: 'run-created',
    });
  });

  it('names the runtime code when a create is rejected, and needs a prompt', async () => {
    const rejected = harness([session({ id: 'actor' })], {
      create: vi.fn(async () => {
        throw Object.assign(new Error('repository missing'), {
          code: 'GIT_WORKSPACE_ERROR',
        });
      }),
    });
    await expect(
      rejected.service.control({ action: 'create', prompt: 'x' }, 'actor'),
    ).rejects.toMatchObject({
      code: 'CREATE_REJECTED',
      outcome: 'failed',
      message: expect.stringContaining('GIT_WORKSPACE_ERROR'),
    });

    const { service } = harness([session({ id: 'actor' })]);
    await expect(
      service.control({ action: 'create' } as never, 'actor'),
    ).rejects.toMatchObject({ code: 'CREATE_REJECTED', outcome: 'failed' });
  });
});

describe('session.wait', () => {
  it('resolves once the named conversation settles', async () => {
    const target = session({ id: 'target', status: 'running', activeRunId: 'run-1' });
    const { byId, deps } = harness([target], {
      sleep: vi.fn(async () => {
        byId.set('target', { ...target, status: 'completed', activeRunId: null });
      }),
    });
    let clock = 1_000;
    deps.now = () => clock;
    deps.sleep = vi.fn(async () => {
      clock += 500;
      byId.set('target', { ...target, status: 'completed', activeRunId: null });
    });
    const result = await new SessionControlService(deps, 500).wait({
      sessionIds: ['target'],
      timeoutMs: 30_000,
    });
    expect(result.timedOut).toBe(false);
    expect(result.waitedMs).toBe(500);
    expect(result.items[0]).toMatchObject({ id: 'target', settled: true, status: 'completed' });
  });

  it('checks once with a zero budget', async () => {
    const { service, deps } = harness([
      session({ id: 'target', status: 'running', activeRunId: 'run-1' }),
    ]);
    const result = await service.wait({ sessionIds: ['target'], timeoutMs: 0 });
    expect(result.timedOut).toBe(true);
    expect(result.waitedMs).toBe(0);
    expect(deps.sleep).not.toHaveBeenCalled();
  });

  it('reports unknown ids and fails when none exist', async () => {
    const { service } = harness([session({ id: 'known' })]);
    const mixed = await service.wait({ sessionIds: ['known', 'ghost'], timeoutMs: 0 });
    expect(mixed.missing).toEqual(['ghost']);
    expect(mixed.items.map((item) => item.id)).toEqual(['known']);
    await expect(
      service.wait({ sessionIds: ['ghost'], timeoutMs: 0 }),
    ).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', outcome: 'failed' });
  });

  it('propagates an abort from the wait', async () => {
    const { service, deps } = harness([
      session({ id: 'target', status: 'running', activeRunId: 'run-1' }),
    ]);
    deps.sleep = vi.fn(async (_ms: number, signal?: AbortSignal) => {
      if (signal?.aborted) throw new Error('aborted');
    });
    const controller = new AbortController();
    controller.abort();
    await expect(
      service.wait({ sessionIds: ['target'], timeoutMs: 30_000 }, controller.signal),
    ).rejects.toThrow('aborted');
  });
});

describe('session.tail', () => {
  const calls = [
    toolCall({ id: 'c1', sessionId: 'target', runId: 'run-old', startedAt: '2026-11-24T00:00:01.000Z' }),
    toolCall({ id: 'c2', sessionId: 'target', runId: 'run-new', startedAt: '2026-11-24T00:00:02.000Z' }),
    toolCall({ id: 'c3', sessionId: 'target', runId: 'run-new', startedAt: '2026-11-24T00:00:03.000Z' }),
    toolCall({ id: 'c4', sessionId: 'target', runId: 'run-new', startedAt: '2026-11-24T00:00:04.000Z' }),
  ];
  const runs = [
    run({ id: 'run-old', sessionId: 'target', startedAt: '2026-11-24T00:00:00.000Z' }),
    run({ id: 'run-new', sessionId: 'target', status: 'running', startedAt: '2026-11-24T00:00:02.000Z', completedAt: null }),
  ];

  it('tails the active run and pages its tool calls', async () => {
    const { service } = harness(
      [session({ id: 'target', status: 'running', activeRunId: 'run-new' })],
      { listRuns: vi.fn(async () => runs), listToolCalls: vi.fn(async () => calls) },
    );
    const result = await service.tail({ sessionId: 'target', limit: 2 });
    expect(result.run).toMatchObject({ id: 'run-new', status: 'running' });
    expect(result.toolCalls.map((item) => item.id)).toEqual(['c3', 'c4']);
    expect(result.totalCount).toBe(3);
    expect(result.truncated).toBe(true);
    expect(result.nextAfter).toBe('c4');

    const next = await service.tail({ sessionId: 'target', limit: 2, after: 'c2' });
    expect(next.toolCalls.map((item) => item.id)).toEqual(['c3', 'c4']);
    expect(next.truncated).toBe(false);
  });

  it('reads a named or the newest run and rejects an unknown one', async () => {
    const { service } = harness(
      [session({ id: 'target' })],
      { listRuns: vi.fn(async () => runs), listToolCalls: vi.fn(async () => calls) },
    );
    const named = await service.tail({ sessionId: 'target', runId: 'run-old', limit: 20 });
    expect(named.run).toMatchObject({ id: 'run-old' });
    expect(named.toolCalls.map((item) => item.id)).toEqual(['c1']);

    const newest = await service.tail({ sessionId: 'target', limit: 20 });
    expect(newest.run).toMatchObject({ id: 'run-new' });

    await expect(
      service.tail({ sessionId: 'target', runId: 'run-ghost', limit: 20 }),
    ).rejects.toMatchObject({ code: 'RUN_NOT_FOUND', outcome: 'failed' });
  });

  it('keeps the cursor when a page is empty and hides a deleted conversation', async () => {
    const { service } = harness(
      [session({ id: 'target' }), session({ id: 'gone', sessionMetadata: { deletedAt: NOW } })],
      { listRuns: vi.fn(async () => runs), listToolCalls: vi.fn(async () => calls) },
    );
    const empty = await service.tail({ sessionId: 'target', after: 'c4', limit: 20 });
    expect(empty.toolCalls).toEqual([]);
    expect(empty.nextAfter).toBe('c4');

    await expect(
      service.tail({ sessionId: 'gone', limit: 20 }),
    ).rejects.toMatchObject({ code: 'SESSION_NOT_FOUND', outcome: 'failed' });
  });
});

describe('session control schemas', () => {
  it('publishes a flat object root for every input', async () => {
    for (const schema of [
      sessionTailQuerySchema,
      sessionWaitQuerySchema,
      sessionSendArgsSchema,
      sessionControlArgsSchema,
    ]) {
      const json = await asSchema(schema).jsonSchema;
      expect(json).toMatchObject({ type: 'object' });
      expect(json).not.toHaveProperty('oneOf');
      expect(json).not.toHaveProperty('anyOf');
    }
  });

  it('enforces the per-action contract', () => {
    expect(() => sessionControlArgsSchema.parse({ action: 'create' })).toThrow(/prompt/);
    expect(() => sessionControlArgsSchema.parse({ action: 'stop' })).toThrow(/sessionId/);
    expect(() =>
      sessionControlArgsSchema.parse({ action: 'stop', sessionId: 's', title: 'x' }),
    ).toThrow(/title/);
    expect(() =>
      sessionControlArgsSchema.parse({ action: 'pin', sessionId: 's', reason: 'x' }),
    ).toThrow(/reason/);
    expect(() =>
      sessionControlArgsSchema.parse({ action: 'rename', sessionId: 's', prompt: 'x' }),
    ).toThrow(/prompt/);
    expect(
      sessionControlArgsSchema.parse({ action: 'create', prompt: 'x', projectId: 'p' }),
    ).toMatchObject({ action: 'create', prompt: 'x', projectId: 'p' });
    expect(
      sessionControlArgsSchema.parse({ action: 'stop', sessionId: 's', reason: 'r' }),
    ).toMatchObject({ action: 'stop', sessionId: 's', reason: 'r' });
    expect(
      sessionControlArgsSchema.parse({ action: 'rename', sessionId: 's', title: 't' }),
    ).toMatchObject({ action: 'rename', title: 't' });
  });

  it('defaults the send delivery and bounds the tail page', () => {
    expect(sessionSendArgsSchema.parse({ sessionId: 's', text: 'x' })).toMatchObject({
      delivery: 'auto',
    });
    expect(sessionTailQuerySchema.parse({ sessionId: 's' })).toMatchObject({ limit: 20 });
    expect(() => sessionTailQuerySchema.parse({ sessionId: 's', limit: 51 })).toThrow();
    expect(() => sessionWaitQuerySchema.parse({ sessionIds: [] })).toThrow();
    expect(
      sessionWaitQuerySchema.parse({ sessionIds: ['a'] }),
    ).toMatchObject({ timeoutMs: 30_000 });
  });
});
