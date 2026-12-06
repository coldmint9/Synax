import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../../../../packages/memory/src/contracts.js';
import { MemoryStore } from '../../../../packages/memory/src/store/jsonl-store.js';
import {
  clearContextContributors,
  listContextContributors,
} from '../../modules/agent-runtime/context-contributors.js';
import { toolRegistry } from '../../modules/agent-runtime/tool-registry.js';
import { MEMORY_WRITE_TOOL_ID } from '../../modules/agent-runtime/tools/memory.js';
import { MEMORY_READ_TOOL_ID } from '../../modules/agent-runtime/tools/memory-read.js';
import {
  applyMemoryEnabled,
  ensureMemoryRegistered,
  memoryFacade,
  memorySettingsView,
  readMemoryConfig,
  resetMemoryRegistration,
  withMemoryHostWriter,
} from '../memory.js';

const roots: string[] = [];
function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-composition-'));
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  clearContextContributors();
  resetMemoryRegistration();
});

afterEach(() => {
  clearContextContributors();
  resetMemoryRegistration();
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function writeConfig(dir: string, value: unknown): void {
  mkdirSync(path.join(dir, 'config'), { recursive: true });
  writeFileSync(
    path.join(dir, 'config', 'global-config.json'),
    typeof value === 'string' ? value : `${JSON.stringify(value)}\n`,
    'utf8',
  );
}

const MEMORY_TOOL_IDS = [MEMORY_READ_TOOL_ID, MEMORY_WRITE_TOOL_ID];


function memoryToolIds(): string[] {
  const mounted = new Set(toolRegistry.list().map((tool) => tool.id));
  return MEMORY_TOOL_IDS.filter((id) => mounted.has(id));
}

function record(id: string): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'decision',
    title: 'macOS 打包不生成 ZIP',
    content: 'macOS 只生成 DMG，发布校验和自动更新清单统一用 DMG。',
    tags: ['release'],
    confidence: 0.9,
    key: id,
    origin: { source: 'agent', sessionId: null, runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    expiresAt: null,
  };
}

describe('memory composition root', () => {
  it('defaults to the whole feature on: full mode with the write tool', async () => {
    const dir = root();
    expect(readMemoryConfig(dir).mode).toBe('full');

    const state = await ensureMemoryRegistered(dir);
    expect(state.mode).toBe('full');
    expect(state.imported).toBe(true);
    expect(state.contributorId).toBe('project-memory');
    expect(state.writeToolId).toBe(MEMORY_WRITE_TOOL_ID);
    expect(listContextContributors().length).toBe(1);
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);
  });

  it('keeps ordinary memory available during a background write and waits to close the writer', async () => {
    const dir = root();
    await ensureMemoryRegistered(dir);
    const started = Promise.withResolvers<void>();
    const commit = Promise.withResolvers<void>();
    const write = withMemoryHostWriter(async () => {
      started.resolve();
      await commit.promise;
    }, () => new Error('Expected to acquire writer'), dir);
    await started.promise;

    function endOfTurn() {
      return new Promise<'waiting'>((resolve) => setImmediate(() => resolve('waiting')));
    }

    try {
      const read = ensureMemoryRegistered(dir).then((state) => state.mode);
      expect(await Promise.race([read, endOfTurn()])).toBe('full');
      const disable = applyMemoryEnabled(false, dir).then((state) => state.mode);
      expect(await Promise.race([disable, endOfTurn()])).toBe('waiting');
      commit.resolve();
      await expect(disable).resolves.toBe('off');
    } finally {
      commit.resolve();
      await write;
    }
  });

  it('denies background mutations when a different live process owns the memory lock', async () => {
    const dir = root();
    const moduleUrl = new URL('../../../../packages/memory/src/store/jsonl-store.ts', import.meta.url).href;
    const child = spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', `
      import { MemoryStore } from ${JSON.stringify(moduleUrl)};
      const store = new MemoryStore({ rootDir: process.argv[1] });
      if (store.open().readOnly) throw new Error('Expected to acquire the lock');
      process.stdout.write('ready');
      setInterval(() => {}, 1000);
    `, dir], { stdio: ['ignore', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    try {
      await Promise.race([
        once(child.stdout, 'data'),
        exited.then(() => { throw new Error('Lock owner exited before acquisition'); }),
      ]);
      const registration = await ensureMemoryRegistered(dir);
      expect(registration.mode).toBe('full');
      await expect(withMemoryHostWriter(
        async () => { throw new Error('Write unexpectedly ran'); },
        () => new Error('Physical writer required'),
        dir,
      )).rejects.toThrow('Physical writer required');
    } finally {
      child.kill();
      await exited;
    }
  });

  it('keeps the default on when the config file is unparsable', async () => {
    const dir = root();
    writeConfig(dir, '{ not json');
    expect(readMemoryConfig(dir).mode).toBe('full');
    expect((await ensureMemoryRegistered(dir)).imported).toBe(true);
  });

  it('stays on when the field is missing from an older config', async () => {
    const dir = root();
    writeConfig(dir, { version: 1 });
    expect(readMemoryConfig(dir).mode).toBe('full');
  });

  it('does not import the package while the switch is off', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: false });
    expect(readMemoryConfig(dir).mode).toBe('off');

    const state = await ensureMemoryRegistered(dir);
    expect(state.mode).toBe('off');
    expect(state.imported).toBe(false);
    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);
    expect(existsSync(path.join(dir, 'memory'))).toBe(false);
  });

  it('injects memory content and stays within the budget', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: true, budgetTokens: 600 });
    const store = new MemoryStore({ rootDir: dir });
    store.open();
    store.append([{ ...record('mem_1'), facet: 'decision' }]);
    store.release();

    await ensureMemoryRegistered(dir);
    const [contributor] = listContextContributors();
    const contribution = await contributor.contribute({
      projectId: 'proj_test',
      sessionId: 'sess_1',
      text: 'macOS 打包 ZIP 为什么没有',
      budgetTokens: 600,
      question: 'prompt',
    });
    expect(contribution).not.toBeNull();
    expect(contribution!.includedIds).toEqual(['mem_1']);
    expect(contribution!.tokens).toBeLessThanOrEqual(600);
    expect(contribution!.content).toContain('DMG');
  });

  it('is idempotent across repeated calls', async () => {
    const dir = root();
    await ensureMemoryRegistered(dir);
    await ensureMemoryRegistered(dir);
    expect(listContextContributors().length).toBe(1);
  });

  it('applies one switch to both read and write without a restart', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: true });
    await ensureMemoryRegistered(dir);
    expect(listContextContributors().length).toBe(1);
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);

    await applyMemoryEnabled(false, dir);
    expect(listContextContributors()).toEqual([]);
    expect(memoryToolIds()).toEqual([]);
    expect(memoryFacade()).toBeNull();
    
    await applyMemoryEnabled(false, dir);
    expect(memoryToolIds()).toEqual([]);

    await applyMemoryEnabled(true, dir);
    expect(listContextContributors().length).toBe(1);
    expect(memoryToolIds()).toEqual(MEMORY_TOOL_IDS);
  });

  it('lets memory.json tune the injection budget', () => {
    const dir = root();
    mkdirSync(path.join(dir, 'config'), { recursive: true });
    writeFileSync(
      path.join(dir, 'config', 'memory.json'),
      `${JSON.stringify({ budgetTokens: 123 })}\n`,
      'utf8',
    );
    expect(readMemoryConfig(dir).budgetTokens).toBe(123);
  });


  it('exposes the public switch keys the settings page writes', () => {
    const dir = root();
    mkdirSync(path.join(dir, 'config'), { recursive: true });
    writeFileSync(
      path.join(dir, 'config', 'memory.json'),
      `${JSON.stringify({ profilesEnabled: true, correctionsEnabled: true, subjectId: 'user-1' })}\n`,
      'utf8',
    );

    expect(memorySettingsView(dir)).toMatchObject({
      memoryProfilesEnabled: true,
      memoryCorrectionsEnabled: true,
      memorySubjectId: 'user-1',
    });
  });

  it('writes through the facade and injects it on the next step', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: true });
    await ensureMemoryRegistered(dir);

    const facade = memoryFacade();
    expect(facade?.mode).toBe('full');
    const created = facade!.create!({
      projectId: 'proj_test',
      kind: 'decision',
      title: 'macOS 只产出 DMG',
      content: '发布校验和自动更新清单统一用 DMG，不使用 ZIP。',
      facet: 'decision',
      origin: {
        source: 'user',
        sessionId: null,
        runId: null,
        stepId: null,
        toolCallId: null,
      },
    });
    expect(created.status).toBe('created');

    const [contributor] = listContextContributors();
    const contribution = await contributor.contribute({
      projectId: 'proj_test',
      sessionId: 'sess_1',
      text: 'macOS 打包产出什么格式',
      budgetTokens: 600,
      question: 'prompt',
    });
    expect(contribution).not.toBeNull();
    expect(contribution!.content).toContain('DMG');
    expect(contribution!.tokens).toBeLessThanOrEqual(600);
  });

  it('classifies a write by kind so the profile fills without a caller hint', async () => {
    const dir = root();
    writeConfig(dir, { memoryEnabled: true });
    await ensureMemoryRegistered(dir);
    const facade = memoryFacade()!;
    const origin = {
      source: 'user' as const,
      sessionId: null,
      runId: null,
      stepId: null,
      toolCallId: null,
    };
    const write = (kind: 'decision' | 'insight' | 'preference', title: string, content: string) =>
      facade.create!({ projectId: 'proj_classify', kind, title, content, origin });

    write('decision', 'Rows live in SQLite', 'Durable rows are stored in SQLite.');
    write('insight', 'Odd observation', 'A passing observation nobody should re-read.');
    write('preference', 'Short answers', 'The user prefers answers under ten lines.');

    const brief = facade.profile!('project', undefined, 'proj_classify');
    expect(brief?.content).toContain('SQLite');
    expect(brief?.content).not.toContain('Odd observation');

    
    const profile = facade.profile!('user', 'local');
    expect(profile?.content).toContain('ten lines');

    const stored = facade.list!('proj_classify').items.find((row) => row.title === 'Odd observation');
    expect(stored?.facet).toBeUndefined();
  });
});
