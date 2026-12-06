import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ migrate: vi.fn() }));

vi.mock('./global-mcp-store.js', () => ({
  migrateProjectMcpServers: mocks.migrate,
}));

const originalDataRoot = process.env.DATA_ROOT;
let tempDir = '';

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-project-settings-'));
  process.env.DATA_ROOT = tempDir;
  vi.resetModules();
  vi.clearAllMocks();
});

afterEach(() => {
  process.env.DATA_ROOT = originalDataRoot;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
});

function writeLegacySettings(projectId: string) {
  const dir = path.join(tempDir, 'project-settings');
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, `${encodeURIComponent(projectId)}.json`),
    JSON.stringify({
      schemaVersion: 3,
      projectId,
      version: 1,
      provider: {},
      mcpServers: [
        { id: 'docs', name: 'Docs', command: 'run-docs' },
        { id: 'shared', name: 'Shared', command: 'run-shared' },
      ],
    }),
  );
}

function readStoredSettings(projectId: string) {
  return JSON.parse(
    fs.readFileSync(
      path.join(
        tempDir,
        'project-settings',
        `${encodeURIComponent(projectId)}.json`,
      ),
      'utf8',
    ),
  );
}

describe('project settings MCP migration', () => {
  it('moves legacy servers to the global list once and drops the field', async () => {
    writeLegacySettings('p1');
    const { getProjectSettings } = await import('./project-settings-store.js');

    const settings = getProjectSettings('p1');

    expect(mocks.migrate).toHaveBeenCalledWith([
      { id: 'docs', name: 'Docs', command: 'run-docs' },
      { id: 'shared', name: 'Shared', command: 'run-shared' },
    ]);
    expect(settings).not.toHaveProperty('mcpServers');
    const stored = readStoredSettings('p1');
    expect(stored.schemaVersion).toBe(4);
    expect(stored).not.toHaveProperty('mcpServers');
  });

  it('keeps the legacy file when the global merge fails, then retries', async () => {
    writeLegacySettings('p2');
    mocks.migrate.mockImplementationOnce(() => {
      throw new Error('config locked');
    });
    const { getProjectSettings } = await import('./project-settings-store.js');

    expect(() => getProjectSettings('p2')).not.toThrow();
    expect(readStoredSettings('p2').mcpServers).toHaveLength(2);

    getProjectSettings('p2');
    expect(mocks.migrate).toHaveBeenCalledTimes(2);
    expect(readStoredSettings('p2')).not.toHaveProperty('mcpServers');
  });
});
