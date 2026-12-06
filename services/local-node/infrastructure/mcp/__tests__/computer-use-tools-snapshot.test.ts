import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const original = process.env.DATA_ROOT;
let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-cua-snapshot-'));
  process.env.DATA_ROOT = root;
  vi.resetModules();
});

afterEach(() => {
  process.env.DATA_ROOT = original;
  fs.rmSync(root, { recursive: true, force: true });
  vi.resetModules();
});

const key = { generation: 'gen-1', surface: 1 };

it('round-trips a captured surface under the same key', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  mod.writeComputerUseToolsSnapshot(key, [
    { name: 'list_windows', description: 'List windows', readOnlyHint: true },
    { name: 'click', description: 'Click an element', inputSchema: { type: 'object' } },
  ]);
  const tools = mod.readComputerUseToolsSnapshot(key);
  expect(tools?.map(tool => tool.name)).toEqual(['list_windows', 'click']);
  expect(tools?.[0].readOnlyHint).toBe(true);
  expect(tools?.[1].inputSchema).toEqual({ type: 'object' });
  
  expect(fs.readdirSync(path.join(root, 'computer-use'))).toContain('tools-snapshot.json');
});

it('ignores a snapshot captured for another generation', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  mod.writeComputerUseToolsSnapshot(key, [{ name: 'list_windows' }]);
  expect(mod.readComputerUseToolsSnapshot({ generation: 'gen-2', surface: 1 })).toBeNull();
});

it('ignores a snapshot captured by an older tool surface', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  mod.writeComputerUseToolsSnapshot(key, [{ name: 'list_windows' }]);
  expect(mod.readComputerUseToolsSnapshot({ generation: 'gen-1', surface: 2 })).toBeNull();
});

it('treats a corrupt snapshot as absent instead of failing the turn', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  fs.mkdirSync(path.join(root, 'computer-use'), { recursive: true });
  fs.writeFileSync(path.join(root, 'computer-use', 'tools-snapshot.json'), '{not json');
  expect(mod.readComputerUseToolsSnapshot(key)).toBeNull();
});

it('clears the snapshot after a stale surface is detected', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  mod.writeComputerUseToolsSnapshot(key, [{ name: 'list_windows' }]);
  expect(mod.readComputerUseToolsSnapshot(key)).not.toBeNull();
  mod.clearComputerUseToolsSnapshot();
  expect(mod.readComputerUseToolsSnapshot(key)).toBeNull();
});

it('keeps the builtin surface limited to tools this build already addresses', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  const names = mod.BUILTIN_COMPUTER_USE_TOOLS.map(tool => tool.name);
  expect(names).toEqual(expect.arrayContaining([
    'list_windows', 'get_window_state', 'get_desktop_state', 'parse_visual_regions', 'click',
  ]));
  for (const name of names) expect(name).toMatch(/^[a-z_]+$/);
});

it('recognizes only explicit unknown-tool failures', async () => {
  const mod = await import('../computer-use-tools-snapshot.js');
  expect(mod.isUnknownToolError('Unknown tool: click')).toBe(true);
  expect(mod.isUnknownToolError('tool "click" not found')).toBe(true);
  expect(mod.isUnknownToolError('permission denied')).toBe(false);
  expect(mod.isUnknownToolError('Network timeout')).toBe(false);
  expect(mod.isUnknownToolError(undefined)).toBe(false);
});
