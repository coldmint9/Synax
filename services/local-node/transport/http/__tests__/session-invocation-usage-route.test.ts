import { beforeEach, describe, expect, it } from 'vitest';
import { agentRuntimeRoutes } from '../agent-runtime/index.js';
import { agentSessionRuntime } from '../../../modules/agent-runtime/session-runtime.js';
import { agentRuntimeStore } from '../../../modules/agent-runtime/session-store.js';
import { executorInput, resetAgentRuntimeFixtures } from '../../../modules/agent-runtime/__tests__/agent-runtime-fixtures.js';

describe('session invocation usage route', () => {
  beforeEach(async () => { await resetAgentRuntimeFixtures(); });

  it('returns normalized invocation usage', async () => {
    const session = agentSessionRuntime.create(executorInput);
    agentRuntimeStore.appendToolCall({
      id: 'call-1',
      sessionId: session.id,
      runId: null,
      stepId: null,
      modelToolCallId: null,
      toolId: 'file.read',
      category: 'read',
      mutability: 'read',
      argsHash: 'hash',
      inputSummary: 'README.md',
      inputRef: { path: 'README.md' },
      outputSummary: null,
      outputRef: null,
      status: 'completed',
      permissionDecisionId: null,
      startedAt: '2026-09-21T00:00:00.000Z',
      endedAt: '2026-09-21T00:00:01.000Z',
      error: null,
    });

    const response = await agentRuntimeRoutes.request(`/sessions/${session.id}/invocation-usage`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      items: [{ kind: 'tool', id: 'file.read', callCount: 1 }],
      totalCalls: 1,
    });
  });

  it('uses normal not-found behavior', async () => {
    const response = await agentRuntimeRoutes.request('/sessions/missing/invocation-usage');
    expect(response.status).toBe(404);
  });
});
