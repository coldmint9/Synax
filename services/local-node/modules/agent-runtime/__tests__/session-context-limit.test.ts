import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../infrastructure/llm-runtime/gateway.js', () => ({
  resolveGatewaySelection: vi.fn(async () => ({ modelDef: { contextLimit: 1_000_000 } })),
}));

import { resolveGatewaySelection } from '../../../infrastructure/llm-runtime/gateway.js';
import {
  resetSessionContextLimitCache,
  resolveSessionConfiguredContextLimit,
  resolveSessionContextLimit,
} from '../session-context-limit.js';
import { agentSessionRuntime } from '../session-runtime.js';
import { agentRuntimeStore } from '../session-store.js';
import { explorerSessionInput, resetAgentRuntimeFixtures } from './agent-runtime-fixtures.js';

const mockResolveGatewaySelection = vi.mocked(resolveGatewaySelection);

describe('resolveSessionConfiguredContextLimit', () => {
  beforeEach(async () => {
    await resetAgentRuntimeFixtures();
    resetSessionContextLimitCache();
    mockResolveGatewaySelection.mockReset();
    mockResolveGatewaySelection.mockResolvedValue({
      modelDef: { contextLimit: 1_000_000 },
    } as Awaited<ReturnType<typeof resolveGatewaySelection>>);
  });

  it('returns the provider-configured context window', async () => {
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(resolveSessionConfiguredContextLimit(session)).resolves.toBe(1_000_000);
  });

  it('caches the resolution per session', async () => {
    const session = agentSessionRuntime.create(explorerSessionInput);
    await resolveSessionConfiguredContextLimit(session);
    await resolveSessionConfiguredContextLimit(session);
    expect(mockResolveGatewaySelection).toHaveBeenCalledTimes(1);
  });

  it('returns null when the provider has no configured window', async () => {
    mockResolveGatewaySelection.mockResolvedValueOnce({
      modelDef: {},
    } as Awaited<ReturnType<typeof resolveGatewaySelection>>);
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(resolveSessionConfiguredContextLimit(session)).resolves.toBeNull();
  });

  it('uses the smaller of the configured window and the input limit', async () => {
    mockResolveGatewaySelection.mockResolvedValueOnce({
      modelDef: { contextLimit: 1_000_000, inputLimit: 200_000 },
    } as Awaited<ReturnType<typeof resolveGatewaySelection>>);
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(resolveSessionConfiguredContextLimit(session)).resolves.toBe(200_000);
  });

  it('does not consult the provider for a session on another backend', async () => {
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(
      resolveSessionConfiguredContextLimit({
        ...session,
        sessionMetadata: { ...session.sessionMetadata, backend: { id: 'claude-code' } },
      }),
    ).resolves.toBeNull();
    expect(mockResolveGatewaySelection).not.toHaveBeenCalled();
  });

  it('prefers the provider window over the window the session recorded', async () => {
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(
      resolveSessionContextLimit({
        ...session,
        sessionMetadata: { ...session.sessionMetadata, contextLimit: 200_000 },
      }),
    ).resolves.toBe(1_000_000);
  });

  it('keeps the recorded window when the provider answers nothing', async () => {
    mockResolveGatewaySelection.mockResolvedValueOnce({
      modelDef: {},
    } as Awaited<ReturnType<typeof resolveGatewaySelection>>);
    const session = agentSessionRuntime.create(explorerSessionInput);
    await expect(
      resolveSessionContextLimit({
        ...session,
        sessionMetadata: { ...session.sessionMetadata, contextLimit: 200_000 },
      }),
    ).resolves.toBe(200_000);
  });

});
