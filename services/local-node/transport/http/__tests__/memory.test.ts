import { Hono } from 'hono';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemoryFacade } from '../../../composition/memory.js';

const facadeRef: { current: MemoryFacade | null } = { current: null };

vi.mock('../../../composition/memory.js', () => ({
  ensureMemoryRegistered: async () => ({ mode: 'off', imported: false, contributorId: null, writeToolId: null, error: null }),
  memoryFacade: () => facadeRef.current,
  memorySettingsView: () => ({
    budgetTokens: 1200,
    memoryProfilesEnabled: true,
    memoryCorrectionsEnabled: true,
    memorySubjectId: 'local',
  }),
}));

const { memoryRoutes } = await import('../memory.js');

function app() {
  const instance = new Hono();
  instance.route('/api/memory', memoryRoutes);
  return instance;
}

const record = {
  id: 'mem_1',
  schema: 1 as const,
  projectId: 'proj_test',
  kind: 'decision' as const,
  title: 'macOS 只产出 DMG',
  content: '发布校验和自动更新清单统一用 DMG。',
  tags: [],
  confidence: 0.9,
  key: 'k1',
  origin: { source: 'user' as const, sessionId: null, runId: null, stepId: null, toolCallId: null },
  supersedes: [],
  stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
  status: 'active' as const,
  createdAt: '2026-09-01T00:00:00.000Z',
  updatedAt: '2026-09-01T00:00:00.000Z',
  expiresAt: null,
};






const correctionRecord = {
  ...record,
  id: 'mem_corr',
  kind: 'correction' as const,
  title: '不要用 mock 代替真实调用',
  content: '不要用 mock 代替真实调用，改成真实 HTTP 调用。',
  scope: 'project' as const,
  origin: {
    source: 'distilled' as const,
    sessionId: 'sess_1',
    runId: 'run_1',
    stepId: 'step_1',
    toolCallId: 'tc_1',
  },
  correction: {
    status: 'active' as const,
    severity: 'high' as const,
    cause: 'user' as const,
    enforcement: 'require' as const,
    occurrences: 2,
    firstOccurredAt: '2026-09-01T00:00:00.000Z',
    lastOccurredAt: '2026-09-02T00:00:00.000Z',
    remedy: 'replace the stub with the real endpoint',
    trigger: 'user-pushback' as const,
    rootCause: 'rule-ignored' as const,
    violatedRule: 'the exact words of the user',
    expected: 'a real call',
    did: 'patched a stub; transcript says sk-test-DEADBEEFsecretvalue',
    lesson: 'never stub the endpoint',
    guardRules: [{ tool: 'patch', pathGlob: '**/*.test.ts' }],
    evidence: {
      sessionId: 'sess_1',
      runId: 'run_1',
      stepId: 'step_1',
      toolCallId: 'tc_1',
      messageId: 'msg_1',
    },
  },
};

const profileSection = {
  id: 'user-profile' as const,
  label: 'User profile',
  content: '- prefers real calls over stubs',
  tokens: 12,
  ids: ['mem_corr'],
};

const guardSpec = {
  id: 'mem_corr',
  statement: '不要用 mock 代替真实调用',
  severity: 'high' as const,
  enforcement: 'require' as const,
  occurrences: 2,
  lastOccurredAt: '2026-09-02T00:00:00.000Z',
  rules: [{ tool: 'patch', pathGlob: '**/*.test.ts' }],
};

function readFacade(): MemoryFacade {
  return {
    mode: 'read',
    list: () => ({ items: [record], total: 1 }),
    get: (id: string) => (id === record.id ? record : null),
    stats: () => ({ total: 1, byKind: { decision: 1 }, active: 1, archived: 0, superseded: 0, indexed: 1 }),
  };
}

function fullFacade(): MemoryFacade {
  return {
    ...readFacade(),
    mode: 'full',
    create: () => ({ status: 'created', record }),
    update: (id: string) => (id === record.id ? { ...record, title: 'updated' } : null),
    feedback: (id: string) => (id === record.id ? record : null),
    remove: (id: string) => id === record.id,
    consolidate: () => ({ before: 1, after: 1, segments: 1 }),
  };
}






function correctionFacade(overrides: Partial<MemoryFacade> = {}): MemoryFacade {
  return {
    ...fullFacade(),
    get: (id: string) =>
      id === record.id ? record : id === correctionRecord.id ? correctionRecord : null,
    profile: vi.fn(() => profileSection),
    guards: vi.fn(() => ({ ...profileSection, id: 'memory-guards' as const })),
    guardSpecs: vi.fn(() => [guardSpec]),
    corrections: vi.fn(() => [correctionRecord]),
    exception: vi.fn((id: string) =>
      id === correctionRecord.id
        ? { ...correctionRecord, correction: { ...correctionRecord.correction, status: 'exception' as const } }
        : null,
    ),
    resolve: vi.fn((id: string) =>
      id === correctionRecord.id
        ? { ...correctionRecord, correction: { ...correctionRecord.correction, status: 'resolved' as const } }
        : null,
    ),
    ...overrides,
  };
}

beforeEach(() => {
  facadeRef.current = null;
});

describe('/api/memory', () => {
  it('reports disabled while the feature is off', async () => {
    const response = await app().request('/api/memory?projectId=proj_test');
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ enabled: false });
  });

  it('lists and reads in read mode', async () => {
    facadeRef.current = readFacade();
    const list = await app().request('/api/memory?projectId=proj_test');
    expect(list.status).toBe(200);
    expect(await list.json()).toEqual({ items: [record], total: 1 });

    const single = await app().request('/api/memory/mem_1');
    expect(single.status).toBe(200);
    const missing = await app().request('/api/memory/mem_x');
    expect(missing.status).toBe(404);
  });

  it('refuses writes in read mode', async () => {
    facadeRef.current = readFacade();
    const create = await app().request('/api/memory', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj_test',
        kind: 'decision',
        title: 'x',
        content: 'y',
      }),
    });
    expect(create.status).toBe(403);
  });

  it('validates input before touching the facade', async () => {
    facadeRef.current = fullFacade();
    const bad = await app().request('/api/memory', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'proj_test' }),
    });
    expect(bad.status).toBe(400);
  });

  it('creates, patches, removes and gives feedback in full mode', async () => {
    facadeRef.current = fullFacade();
    const create = await app().request('/api/memory', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj_test',
        kind: 'decision',
        title: record.title,
        content: record.content,
      }),
    });
    expect(create.status).toBe(201);

    const patch = await app().request('/api/memory/mem_1', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'updated' }),
    });
    expect(patch.status).toBe(200);

    const feedback = await app().request('/api/memory/mem_1/feedback', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ accepted: true }),
    });
    expect(feedback.status).toBe(200);

    const consolidate = await app().request('/api/memory/consolidate', { method: 'POST' });
    expect(consolidate.status).toBe(200);
    expect(await consolidate.json()).toEqual({ before: 1, after: 1, segments: 1 });

    const remove = await app().request('/api/memory/mem_1', { method: 'DELETE' });
    expect(remove.status).toBe(200);
  });

  it('maps a policy rejection to 422', async () => {
    facadeRef.current = {
      ...fullFacade(),
      create: () => ({ status: 'rejected', reason: 'secret' }),
    };
    const response = await app().request('/api/memory', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        projectId: 'proj_test',
        kind: 'decision',
        title: record.title,
        content: record.content,
      }),
    });
    expect(response.status).toBe(422);
    expect(await response.json()).toEqual({ status: 'rejected', reason: 'secret' });
  });

  it('accepts the correction kind on the legacy list', async () => {
    facadeRef.current = {
      ...readFacade(),
      list: () => ({ items: [correctionRecord], total: 1 }),
    };
    const response = await app().request('/api/memory?projectId=proj_test&kind=correction');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ items: [correctionRecord], total: 1 });

    const bad = await app().request('/api/memory?projectId=proj_test&kind=nope');
    expect(bad.status).toBe(400);
  });
});

describe('/api/memory profile, guards and corrections', () => {
  it('answers every new endpoint with enabled:false while offline', async () => {
    const paths: Array<[string, string]> = [
      ['/api/memory/profile?scope=user', 'GET'],
      ['/api/memory/guards?projectId=proj_test', 'GET'],
      ['/api/memory/corrections?projectId=proj_test', 'GET'],
      ['/api/memory/mem_corr/exception', 'POST'],
      ['/api/memory/mem_corr/resolve', 'POST'],
    ];
    for (const [path, method] of paths) {
      const response = await app().request(path, { method });
      expect(response.status, `${method} ${path}`).toBe(404);
      expect(await response.json(), `${method} ${path}`).toEqual({ enabled: false });
    }
  });

  it('keeps reads offline and refuses settlements in read mode', async () => {
    facadeRef.current = readFacade();
    for (const path of [
      '/api/memory/profile?scope=user',
      '/api/memory/guards?projectId=proj_test',
      '/api/memory/corrections?projectId=proj_test',
    ]) {
      const response = await app().request(path);
      expect(response.status, path).toBe(404);
      expect(await response.json(), path).toEqual({ enabled: false });
    }

    for (const action of ['exception', 'resolve']) {
      const response = await app().request(`/api/memory/mem_corr/${action}`, { method: 'POST' });
      expect(response.status, action).toBe(403);
      expect(await response.json(), action).toEqual({ error: 'memory is read-only' });
    }
  });

  it('renders the standing profile for a named scope', async () => {
    const facade = correctionFacade();
    facadeRef.current = facade;

    const asUser = await app().request('/api/memory/profile?scope=user');
    expect(asUser.status).toBe(200);
    expect(await asUser.json()).toEqual({
      enabled: true,
      scope: 'user',
      section: profileSection,
    });
    
    expect(facade.profile).toHaveBeenLastCalledWith('user', 'local', undefined);

    const asProject = await app().request('/api/memory/profile?scope=project&projectId=proj_test');
    expect(asProject.status).toBe(200);
    expect(await asProject.json()).toEqual({
      enabled: true,
      scope: 'project',
      section: profileSection,
    });
    expect(facade.profile).toHaveBeenLastCalledWith('project', undefined, 'proj_test');

    const named = await app().request('/api/memory/profile?scope=user&subjectId=alice');
    expect(named.status).toBe(200);
    expect(facade.profile).toHaveBeenLastCalledWith('user', 'alice', undefined);
  });

  it('reports an unrendered projection as a null section', async () => {
    facadeRef.current = correctionFacade({ profile: vi.fn(() => null) });
    const response = await app().request('/api/memory/profile?scope=user');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, scope: 'user', section: null });
  });

  it('rejects a missing or unknown scope and a project brief without a project', async () => {
    facadeRef.current = correctionFacade();
    for (const path of [
      '/api/memory/profile',
      '/api/memory/profile?scope=team',
      '/api/memory/profile?scope=project',
      '/api/memory/guards',
    ]) {
      const response = await app().request(path);
      expect(response.status, path).toBe(400);
      expect(await response.json(), path).toEqual({ error: 'Invalid memory query' });
    }

    const badStatus = await app().request('/api/memory/corrections?projectId=proj_test&status=gone');
    expect(badStatus.status).toBe(400);
  });

  it('lists the machine-checkable guards', async () => {
    facadeRef.current = correctionFacade();
    const response = await app().request('/api/memory/guards?projectId=proj_test');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      enabled: true,
      guards: [
        {
          id: guardSpec.id,
          statement: guardSpec.statement,
          severity: guardSpec.severity,
          enforcement: guardSpec.enforcement,
          occurrences: guardSpec.occurrences,
          lastOccurredAt: guardSpec.lastOccurredAt,
          rules: guardSpec.rules,
        },
      ],
    });
  });

  it('normalises a guard without rules to an empty list', async () => {
    facadeRef.current = correctionFacade({
      guardSpecs: vi.fn(() => [{ ...guardSpec, rules: undefined }]),
    });
    const response = await app().request('/api/memory/guards?projectId=proj_test');
    expect(response.status).toBe(200);
    const payload = (await response.json()) as { guards: Array<{ rules: unknown }> };
    expect(payload.guards[0].rules).toEqual([]);
  });

  it('lists corrections as references, never as transcript text', async () => {
    facadeRef.current = correctionFacade();
    const response = await app().request('/api/memory/corrections?projectId=proj_test');
    expect(response.status).toBe(200);

    const payload = (await response.json()) as {
      enabled: boolean;
      items: Array<Record<string, unknown> & { correction: Record<string, unknown> }>;
    };
    expect(payload.enabled).toBe(true);
    expect(payload.items).toHaveLength(1);
    const [item] = payload.items;
    expect(item).toEqual({
      id: 'mem_corr',
      projectId: 'proj_test',
      scope: 'project',
      subjectId: null,
      title: correctionRecord.title,
      recordStatus: 'active',
      correction: {
        status: 'active',
        severity: 'high',
        cause: 'user',
        enforcement: 'require',
        occurrences: 2,
        firstOccurredAt: '2026-09-01T00:00:00.000Z',
        lastOccurredAt: '2026-09-02T00:00:00.000Z',
        trigger: 'user-pushback',
        rootCause: 'rule-ignored',
        guardRules: [{ tool: 'patch', pathGlob: '**/*.test.ts' }],
        evidence: { sessionId: 'sess_1', runId: 'run_1', stepId: 'step_1' },
      },
      origin: { source: 'distilled', sessionId: 'sess_1', runId: 'run_1', stepId: 'step_1' },
      createdAt: correctionRecord.createdAt,
      updatedAt: correctionRecord.updatedAt,
    });

    const body = JSON.stringify(payload);
    expect(body).not.toContain('sk-test');
    expect(body).not.toContain('transcript');
    expect(body).not.toContain('the exact words of the user');
    expect(body).not.toContain('never stub the endpoint');
    expect(body).not.toContain('replace the stub with the real endpoint');
    expect(body).not.toContain('msg_1');
    expect(body).not.toContain('tc_1');
    expect(item.content).toBeUndefined();
  });

  it('passes the correction filter through with the configured owner', async () => {
    const facade = correctionFacade();
    facadeRef.current = facade;
    const response = await app().request(
      '/api/memory/corrections?scope=user&status=any&limit=5',
    );
    expect(response.status).toBe(200);
    expect(facade.corrections).toHaveBeenLastCalledWith({
      scope: 'user',
      subjectId: 'local',
      status: 'any',
      limit: 5,
    });
  });

  it('skips rows without correction detail', async () => {
    facadeRef.current = correctionFacade({ corrections: vi.fn(() => [record]) });
    const response = await app().request('/api/memory/corrections?projectId=proj_test');
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ enabled: true, items: [] });
  });

  it('settles a correction and reports the settled item', async () => {
    facadeRef.current = correctionFacade();

    const exception = await app().request('/api/memory/mem_corr/exception', { method: 'POST' });
    expect(exception.status).toBe(200);
    const exceptionPayload = (await exception.json()) as {
      enabled: boolean;
      item: { correction: { status: string } };
    };
    expect(exceptionPayload.enabled).toBe(true);
    expect(exceptionPayload.item.correction.status).toBe('exception');

    const resolved = await app().request('/api/memory/mem_corr/resolve', { method: 'POST' });
    expect(resolved.status).toBe(200);
    const resolvedPayload = (await resolved.json()) as {
      item: { correction: { status: string } };
    };
    expect(resolvedPayload.item.correction.status).toBe('resolved');

    const missing = await app().request('/api/memory/mem_missing/exception', { method: 'POST' });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: 'Not found' });
  });

  it('reports a surface the facade does not expose as disabled', async () => {
    facadeRef.current = fullFacade();
    for (const path of [
      '/api/memory/profile?scope=user',
      '/api/memory/guards?projectId=proj_test',
      '/api/memory/corrections?projectId=proj_test',
    ]) {
      const response = await app().request(path);
      expect(response.status, path).toBe(404);
      expect(await response.json(), path).toEqual({ enabled: false });
    }

    for (const action of ['exception', 'resolve']) {
      const response = await app().request(`/api/memory/mem_corr/${action}`, { method: 'POST' });
      expect(response.status, action).toBe(404);
      expect(await response.json(), action).toEqual({ enabled: false });
    }
  });

  it('leaves the legacy record surface unfiltered', async () => {
    facadeRef.current = correctionFacade();
    const single = await app().request('/api/memory/mem_corr');
    expect(single.status).toBe(200);
    const full = (await single.json()) as typeof correctionRecord;
    expect(full.content).toBe(correctionRecord.content);
    expect(full.correction.evidence?.messageId).toBe('msg_1');
  });
});
