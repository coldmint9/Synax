import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  clearContextContributors,
  listContextContributors,
} from '../../modules/agent-runtime/context-contributors.js';
import { toolRegistry } from '../../modules/agent-runtime/tool-registry.js';
import { MEMORY_WRITE_TOOL_ID } from '../../modules/agent-runtime/tools/memory.js';
import { MEMORY_READ_TOOL_ID } from '../../modules/agent-runtime/tools/memory-read.js';
import {
  ensureWorkerMemoryRegistered,
  resetWorkerMemoryRegistration,
  syncWorkerMemoryRegistration,
} from '../memory.js';







const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-worker-'));
  roots.push(dir);
  return dir;
}

function writeConfig(dir: string, value: unknown): void {
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  writeFileSync(
    path.join(dir, 'config', 'global-config.json'),
    `${JSON.stringify(value)}\n`,
    'utf8',
  );
}

const MEMORY_TOOL_IDS = [MEMORY_READ_TOOL_ID, MEMORY_WRITE_TOOL_ID];


function memoryToolIds(): string[] {
  const mounted = new Set(toolRegistry.list().map((tool) => tool.id));
  return MEMORY_TOOL_IDS.filter((id) => mounted.has(id));
}

beforeEach(() => {
  clearContextContributors();
  resetWorkerMemoryRegistration();
});

afterEach(() => {
  clearContextContributors();
  resetWorkerMemoryRegistration();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('worker memory registration', () => {
  it('registers the read-only contributor and the forwarding write tool', async () => {
    const dir = root();
    const state = await ensureWorkerMemoryRegistered(dir);

    expect(state.mode).toBe('full');
    expect(state.error).toBeNull();
    expect(state.contributorId).toBe('project-memory');
    expect(state.writeToolId).toBe(MEMORY_WRITE_TOOL_ID);
    expect(listContextContributors().map((contributor) => contributor.id)).toEqual([
      'project-memory',
    ]);
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);
  });

  it('registers nothing while local memory is switched off', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: false });

    const state = await ensureWorkerMemoryRegistered(dir);

    expect(state.mode).toBe('off');
    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);
  });

  it('follows the switch instead of staying dark for the process lifetime', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: false });
    expect((await ensureWorkerMemoryRegistered(dir)).mode).toBe('off');
    expect(listContextContributors()).toEqual([]);

    writeConfig(dir, { memoryEnabled: true });
    const enabled = await syncWorkerMemoryRegistration(dir);

    expect(enabled.mode).toBe('full');
    expect(listContextContributors().map((contributor) => contributor.id)).toEqual([
      'project-memory',
    ]);
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);

    writeConfig(dir, { memoryEnabled: false });
    expect((await syncWorkerMemoryRegistration(dir)).mode).toBe('off');
    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);
    
    expect((await syncWorkerMemoryRegistration(dir)).mode).toBe('off');
    expect(memoryToolIds()).toEqual([]);
  });

  it('stops contributing once the registration is released', async () => {
    const dir = root();
    await ensureWorkerMemoryRegistered(dir);
    resetWorkerMemoryRegistration();

    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);
  });

  it('leaves nothing mounted when registration fails and recovers once it can', async () => {
    const dir = root();
    
    writeFileSync(path.join(dir, 'memory'), 'not a directory', 'utf8');

    const failed = await ensureWorkerMemoryRegistered(dir);
    expect(failed.error).not.toBeNull();
    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);

    writeConfig(dir, { memoryEnabled: false });
    expect((await syncWorkerMemoryRegistration(dir)).mode).toBe('off');
    expect(memoryToolIds()).toEqual([]);

    rmSync(path.join(dir, 'memory'));
    writeConfig(dir, { memoryEnabled: true });
    expect((await syncWorkerMemoryRegistration(dir)).mode).toBe('full');
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);
  });
});
