import { mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../src/contracts.js';
import { MemoryService } from '../src/service.js';
import {
  MemoryStore,
  MemoryStoreReadOnlyError,
} from '../src/store/jsonl-store.js';







const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-readonly-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function record(id: string): MemoryRecord {
  return {
    id,
    schema: 1,
    projectId: 'proj_test',
    kind: 'decision',
    title: `title ${id}`,
    content: `content ${id}`,
    tags: [],
    confidence: 0.8,
    key: id,
    origin: { source: 'agent', sessionId: null, runId: null, stepId: null, toolCallId: null },
    supersedes: [],
    stats: { retrievals: 0, lastRetrievedAt: null, accepted: 0, rejected: 0 },
    status: 'active',
    createdAt: '2026-11-02T00:00:00.000Z',
    updatedAt: '2026-11-02T00:00:00.000Z',
    expiresAt: null,
  };
}

function segmentFiles(dir: string): string[] {
  const recordsDir = path.join(dir, 'memory', 'records');
  mkdirSync(recordsDir, { recursive: true });
  return readdirSync(recordsDir);
}

describe('read-only memory store', () => {
  it('opens without claiming the lock and refuses mutations', () => {
    const dir = root();
    const store = new MemoryStore({ rootDir: dir, readOnly: true });
    const opened = store.open();

    expect(opened.readOnly).toBe(true);
    expect(store.isReadOnly).toBe(true);
    expect(() => store.append([record('mem_1')])).toThrow(MemoryStoreReadOnlyError);
    expect(() => store.remove('mem_1')).toThrow(MemoryStoreReadOnlyError);
    expect(segmentFiles(dir)).toEqual([]);
  });

  it('replays committed records and rejects service writes', () => {
    const dir = root();
    const writer = new MemoryService({ rootDir: dir });
    writer.open();
    const written = writer.write({
      projectId: 'proj_test',
      kind: 'decision',
      title: '本地记忆写入走父进程',
      content: '子进程通过 IPC 请求父进程写入记忆库，避免两个进程同时写。',
      origin: { source: 'agent', sessionId: 'sess_1', runId: null, stepId: null, toolCallId: null },
    });
    expect(written.status).toBe('created');
    writer.close();

    const reader = new MemoryService({ rootDir: dir, readOnly: true });
    reader.open();
    expect(reader.records).toHaveLength(1);
    expect(
      reader.write({
        projectId: 'proj_test',
        kind: 'decision',
        title: '第二个事实',
        content: '只读实例不应写入新的记忆记录。',
        origin: { source: 'agent', sessionId: 'sess_1', runId: null, stepId: null, toolCallId: null },
      }),
    ).toEqual({ status: 'rejected', reason: 'read-only' });
    expect(reader.records).toHaveLength(1);
    reader.close();
  });

  it('picks up records the writer commits after the reader opened', () => {
    const dir = root();
    const writer = new MemoryService({ rootDir: dir });
    writer.open();
    writer.write({
      projectId: 'proj_test',
      kind: 'decision',
      title: '第一个事实',
      content: '第一个事实在读取进程启动之前就已提交。',
      origin: { source: 'agent', sessionId: 'sess_1', runId: null, stepId: null, toolCallId: null },
    });

    const reader = new MemoryService({ rootDir: dir, readOnly: true });
    reader.open();
    expect(reader.records).toHaveLength(1);

    writer.write({
      projectId: 'proj_test',
      kind: 'convention',
      title: '第二个事实',
      content: '第二个事实在读取进程启动之后由写入方提交。',
      origin: { source: 'agent', sessionId: 'sess_1', runId: null, stepId: null, toolCallId: null },
    });

    
    reader.search({ projectId: 'proj_test', text: '事实' });
    expect(reader.records).toHaveLength(2);

    reader.close();
    writer.close();
  });
});
