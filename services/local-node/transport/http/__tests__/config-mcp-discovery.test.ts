import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ discover: vi.fn() }));

vi.mock(import('../../../infrastructure/mcp/mcp-discovery.js'), async (importOriginal) => ({
  ...await importOriginal(),
  discoverLocalMcpServers: mocks.discover,
}));

const result = {
  servers: [
    {
      fingerprint: 'fp',
      server: { id: 'docs', name: 'Docs', command: 'run-docs' },
      sources: [{ client: 'Cursor', path: '~/.cursor/mcp.json', scope: 'user' }],
    },
  ],
  scannedFiles: 1,
  warnings: [],
  locations: [],
  unsupported: [],
};

beforeEach(() => {
  vi.resetAllMocks();
  mocks.discover.mockReturnValue(result);
});

describe('global MCP discovery route', () => {
  it('returns the machine-wide catalog without requiring a project', async () => {
    const { configRoutes } = await import('../config.js');

    const response = await configRoutes.request(
      'http://localhost/mcp/discovery',
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(result);
    expect(mocks.discover).toHaveBeenCalledWith();
  });

  it('reports a scan failure instead of an empty catalog', async () => {
    mocks.discover.mockImplementation(() => {
      throw new Error('home unavailable');
    });
    const { configRoutes } = await import('../config.js');

    const response = await configRoutes.request(
      'http://localhost/mcp/discovery',
    );

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ error: 'home unavailable' });
  });
});
