import { afterEach, describe, expect, it, vi } from 'vitest';

async function getUpgradeStatus(): Promise<Response> {
  const { agentRuntimeRoutes } = await import('../agent-runtime/index.js');
  return agentRuntimeRoutes.request('http://localhost/storage-upgrade');
}


describe('GET /agent-runtime/storage-upgrade', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('answers progress while the sidecar refuses every other command', async () => {
    const { RuntimeSidecarError } = await import('../../../modules/agent-runtime/sidecar/sidecar-client.js');
    const { readStorageUpgradeStatus } = await import('../../../modules/agent-runtime/sidecar/storage-upgrade.js');
    const { runtimeFacade } = await import('../../../modules/agent-runtime/sidecar/runtime-facade.js');
    
    const client = {
      storageUpgradeStatus: async () => {
        throw new RuntimeSidecarError({ type: 'error', code: 'upgrading', message: 'importing v2 sessions' });
      },
    };
    vi.spyOn(runtimeFacade, 'storageUpgradeStatus')
      .mockImplementation(() => readStorageUpgradeStatus(client as never));

    const response = await getUpgradeStatus();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      upgrade: { phase: 'importing', done: 0, total: 0, failed: 0 },
    });
  }, 60_000);

  it('forwards the counts the sidecar reports', async () => {
    const { runtimeFacade } = await import('../../../modules/agent-runtime/sidecar/runtime-facade.js');
    vi.spyOn(runtimeFacade, 'storageUpgradeStatus').mockResolvedValue({
      phase: 'importing', done: 7, total: 20, failed: 1,
    });

    const response = await getUpgradeStatus();

    expect(await response.json()).toEqual({
      upgrade: { phase: 'importing', done: 7, total: 20, failed: 1 },
    });
  }, 60_000);
});
