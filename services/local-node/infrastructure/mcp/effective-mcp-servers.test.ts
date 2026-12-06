import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  globalServers: vi.fn(),
}));

vi.mock('../runtime/config/global-mcp-store.js', () => ({
  listGlobalMcpServers: mocks.globalServers,
}));

import {
  effectiveMcpServers,
  enabledMcpServers,
} from './effective-mcp-servers.js';
import { CUA_SERVER_ID } from './runtime-cua-config.js';

const server = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  command: `run-${id}`,
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.globalServers.mockReturnValue([]);
});

describe('effective MCP servers', () => {
  it('reads the single global list', () => {
    mocks.globalServers.mockReturnValue([server('docs'), server('remote')]);

    expect(effectiveMcpServers().map((item) => item.id)).toEqual([
      'docs',
      'remote',
    ]);
  });

  it('never exposes the live Cua Driver entry', () => {
    mocks.globalServers.mockReturnValue([
      server(CUA_SERVER_ID),
      server('docs'),
    ]);

    expect(effectiveMcpServers().map((item) => item.id)).toEqual(['docs']);
  });

  it('filters disabled servers only for mounting and references', () => {
    mocks.globalServers.mockReturnValue([
      server('docs', { enabled: false }),
      server('shared'),
    ]);

    expect(effectiveMcpServers()).toHaveLength(2);
    expect(enabledMcpServers().map((item) => item.id)).toEqual(['shared']);
  });

  it('keeps working when the config store is unavailable', () => {
    mocks.globalServers.mockImplementation(() => {
      throw new Error('no global config');
    });

    expect(effectiveMcpServers()).toEqual([]);
    expect(enabledMcpServers()).toEqual([]);
  });
});
