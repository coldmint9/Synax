import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  global: vi.fn(),
  update: vi.fn(),
  merged: vi.fn(),
  persisted: vi.fn(),
}));

vi.mock('./config-store.js', () => ({
  getGlobalConfigForRuntime: mocks.global,
  updateGlobalConfig: mocks.update,
}));
vi.mock('./builtin-mcp-servers.js', () => ({
  mergeBuiltinMcpServers: mocks.merged,
  persistBuiltinMcpState: mocks.persisted,
}));

import {
  listGlobalMcpServers,
  migrateProjectMcpServers,
  saveGlobalMcpServers,
} from './global-mcp-store.js';

const server = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  name: id,
  command: `run-${id}`,
  ...extra,
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.global.mockReturnValue({ mcpServers: [] });
  mocks.merged.mockImplementation((servers: unknown[]) => servers);
  mocks.persisted.mockImplementation((servers: unknown[]) => servers);
  mocks.update.mockImplementation((patch: { mcpServers: unknown[] }) => ({
    mcpServers: patch.mcpServers,
  }));
});

describe('global MCP store', () => {
  it('reads the already-merged global list once', () => {
    mocks.global.mockReturnValue({
      mcpServers: [server('builtin'), server('docs')],
    });

    expect(listGlobalMcpServers().map((item) => item.id)).toEqual([
      'builtin',
      'docs',
    ]);
    expect(mocks.merged).not.toHaveBeenCalled();
  });

  it('persists only the built-in flag representation', () => {
    mocks.persisted.mockReturnValue([server('docs')]);

    expect(saveGlobalMcpServers([server('docs')], 'tester')).toEqual([
      server('docs'),
    ]);
    expect(mocks.update).toHaveBeenCalledWith(
      { mcpServers: [server('docs')] },
      'tester',
    );
  });

  it('moves project entries into the global list without replacing same ids', () => {
    mocks.global.mockReturnValue({
      mcpServers: [server('shared', { command: 'global' })],
    });

    migrateProjectMcpServers([
      server('shared', { command: 'project' }),
      server('local'),
    ]);

    expect(mocks.update).toHaveBeenCalledWith(
      {
        mcpServers: [
          server('shared', { command: 'global' }),
          server('local'),
        ],
      },
      'project-settings-migration',
    );
  });

  it('does not write when every project entry already exists globally', () => {
    mocks.global.mockReturnValue({ mcpServers: [server('shared')] });

    migrateProjectMcpServers([server('shared')]);

    expect(mocks.update).not.toHaveBeenCalled();
  });
});
