import { beforeEach, expect, it, vi } from 'vitest';
import type { AgentSession } from '../contracts.js';
import { agentRuntimeStore } from '../session-store.js';







const { listPages } = vi.hoisted(() => ({ listPages: vi.fn() }));

vi.mock('../sidecar/history-pages.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sidecar/history-pages.js')>()),
  sessionPages: () => listPages(),
}));

vi.mock('../sidecar/runtime-repository.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../sidecar/runtime-repository.js')>()),
  runtimeClient: () => ({}) as never,
}));

function session(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    projectId: 'project-alpha',
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: 'planner',
    status: 'interrupted',
    title: null,
    prompt: 'Prompt',
    contextSnapshotId: null,
    thinkingMode: 'standard',
    permissionRules: [],
    createdAt: '2026-11-03T00:00:00.000Z',
    updatedAt: '2026-11-03T00:00:00.000Z',
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    mcpServerIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: null,
    ...overrides,
  };
}

function page(items: unknown[]): AsyncGenerator<unknown[]> {
  return (async function* () {
    yield items;
  })();
}

beforeEach(() => {
  agentRuntimeStore.reset();
  listPages.mockReset();
});

it('never adopts a stub index row as a session', async () => {
  listPages.mockReturnValue(
    page([
      
      { id: 'auto-resume', sessionMetadata: null, runtimeRecoveryRequired: false },
      session('ars_real'),
    ]),
  );

  await agentRuntimeStore.hydrateSessions();

  expect(agentRuntimeStore.listSessions({ limit: Infinity }).map((s) => s.id)).toEqual(['ars_real']);
});

it('keeps list and tree reads working after a stub row reached the index', async () => {
  listPages.mockReturnValue(page([session('ars_real'), { id: 'auto-resume' }]));
  await agentRuntimeStore.hydrateSessions();

  expect(() => agentRuntimeStore.listSessions({ limit: Infinity })).not.toThrow();
  expect(() =>
    agentRuntimeStore.listSessionsPage({ projectId: 'project-alpha' }),
  ).not.toThrow();
  expect(() => agentRuntimeStore.listSessionTree('ars_real')).not.toThrow();
});
