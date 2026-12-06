import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { MemoryRecord } from '../src/contracts.js';
import { MemoryStore } from '../src/store/jsonl-store.js';
import type { MemoryLogger } from '../src/ports.js';

const roots: string[] = [];

function root(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'synax-memory-store-'));
  roots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function record(id: string, overrides: Partial<MemoryRecord> = {}): MemoryRecord {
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
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    expiresAt: null,
    ...overrides,
  };
}

function open(dir: string, options: Partial<ConstructorParameters<typeof MemoryStore>[0]> = {}) {
  const store = new MemoryStore({ rootDir: dir, ...options });
  return { store, opened: store.open() };
}

function recordingLogger(): { logger: MemoryLogger; warnings: string[] } {
  const warnings: string[] = [];
  return {
    warnings,
    logger: {
      warn: (message) => warnings.push(message),
      error: () => undefined,
    },
  };
}

describe('memory store', () => {
  it('appends, replays, and overwrites by id', () => {
    const dir = root();
    const first = open(dir);
    first.store.append([record('mem_1'), record('mem_2')]);
    first.store.append([record('mem_1', { content: 'updated' })]);
    first.store.release();

    const second = open(dir);
    expect(second.opened.readOnly).toBe(false);
    expect(second.store.size).toBe(2);
    expect(second.store.all.find((item) => item.id === 'mem_1')?.content).toBe('updated');
  });

  it('removes records', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1'), record('mem_2')]);
    store.remove('mem_1');
    store.release();

    const reopened = open(dir);
    expect(reopened.store.all.map((item) => item.id)).toEqual(['mem_2']);
  });

  it('rolls segments once the record threshold is reached', () => {
    const dir = root();
    const { store } = open(dir, { segmentRecords: 2 });
    store.append([record('mem_1'), record('mem_2'), record('mem_3')]);
    store.release();

    const segments = readdirSync(path.join(dir, 'memory', 'records')).filter((name) =>
      name.endsWith('.jsonl'),
    );
    expect(segments.length).toBeGreaterThanOrEqual(2);
    expect(open(dir).store.size).toBe(3);
  });

  it('recovers from a torn tail and quarantines it', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1')]);
    store.release();

    const segment = path.join(dir, 'memory', 'records', '000001.jsonl');
    const healthy = readFileSync(segment, 'utf8');
    writeFileSync(segment, `${healthy}{"v":1,"op":"put","record":{"id":"mem_2"`, 'utf8');

    const reopened = open(dir);
    expect(reopened.store.all.map((item) => item.id)).toEqual(['mem_1']);
    expect(reopened.opened.quarantined).toBeGreaterThanOrEqual(1);
    const quarantined = readdirSync(path.join(dir, 'memory', 'quarantine'));
    expect(quarantined.length).toBeGreaterThanOrEqual(1);
  });

  it('quarantines an unparsable line without failing the load', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1')]);
    store.release();

    const segment = path.join(dir, 'memory', 'records', '000001.jsonl');
    writeFileSync(segment, `${readFileSync(segment, 'utf8')}not-json\n`, 'utf8');

    const reopened = open(dir);
    expect(reopened.store.size).toBe(1);
    expect(reopened.opened.quarantined).toBe(1);
  });

  it('keeps old segments readable when a previous compaction was interrupted', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1')]);
    store.release();

    
    const staged = path.join(dir, 'memory', 'records.next');
    mkdirSync(staged, { recursive: true });
    writeFileSync(path.join(staged, '000001.jsonl'), '', 'utf8');

    const reopened = open(dir);
    expect(reopened.store.all.map((item) => item.id)).toEqual(['mem_1']);
  });

  it('compacts to active records only and drops segments', () => {
    const dir = root();
    const { store } = open(dir, { segmentRecords: 2 });
    store.append([
      record('mem_1'),
      record('mem_2', { status: 'archived' }),
      record('mem_3'),
      record('mem_4', { status: 'superseded' }),
    ]);
    const before = store.size;
    const result = store.compact();
    store.release();

    expect(result.before).toBe(before);
    expect(result.after).toBe(2);
    expect(result.segments).toBe(1);
    const reopened = open(dir);
    expect(reopened.store.all.map((item) => item.id).sort()).toEqual(['mem_1', 'mem_3']);
  });

  it('degrades to read-only when another live process holds the lock', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1')]);
    store.release();

    const { logger, warnings } = recordingLogger();
    const shared = new MemoryStore({
      rootDir: dir,
      logger,
      lockPidAlive: () => true,
    });
    
    writeFileSync(path.join(dir, 'memory', 'lock'), `${process.pid + 1}\n`, 'utf8');

    const opened = shared.open();
    expect(opened.readOnly).toBe(true);
    expect(warnings.length).toBe(1);
    expect(opened.records.map((item) => item.id)).toEqual(['mem_1']);
    shared.release();
    expect(readFileSync(path.join(dir, 'memory', 'lock'), 'utf8').trim()).toBe(String(process.pid + 1));
  });

  it('takes over a stale lock from a dead process', () => {
    const dir = root();
    const { store } = open(dir);
    store.append([record('mem_1')]);
    store.release();

    writeFileSync(path.join(dir, 'memory', 'lock'), '999999\n', 'utf8');
    const { logger } = recordingLogger();
    const next = new MemoryStore({ rootDir: dir, logger, lockPidAlive: () => false });
    const opened = next.open();
    expect(opened.readOnly).toBe(false);
    next.release();
    expect(() => readFileSync(path.join(dir, 'memory', 'lock'), 'utf8')).toThrow();
  });

  it('measures 1000-record append throughput', () => {
    const dir = root();
    const { store } = open(dir);
    const batch = Array.from({ length: 1000 }, (_, index) => record(`mem_${index}`));
    const start = performance.now();
    store.append(batch);
    const elapsed = performance.now() - start;
    store.release();
    console.log(`append 1000 records: ${elapsed.toFixed(1)} ms total (${(elapsed / 1000).toFixed(3)} ms/record)`);
    expect(elapsed).toBeLessThan(30_000);
    expect(open(dir).store.size).toBe(1000);
  });

  it('checkpoints the snapshot on roll and release, not on every append', () => {
    const dir = root();
    const snapshotPath = path.join(dir, 'memory', 'snapshot.json');
    const { store } = open(dir, { segmentRecords: 3 });
    store.append([record('mem_1')]);
    store.append([record('mem_2')]);
    expect(() => readFileSync(snapshotPath, 'utf8')).toThrow();

    
    const reader = open(dir, { readOnly: true });
    store.append([record('mem_3')]);
    expect(JSON.parse(readFileSync(snapshotPath, 'utf8'))).toMatchObject({ lastSegment: 2, count: 3 });
    store.remove('mem_1');
    expect(reader.store.reloadIfChanged()).toBe(true);
    expect(reader.store.all.map((item) => item.id).sort()).toEqual(['mem_2', 'mem_3']);

    store.release();
    expect(JSON.parse(readFileSync(snapshotPath, 'utf8'))).toMatchObject({ lastSegment: 2, count: 2 });
  });

  it('resumes the frame count of the last segment after reopening', () => {
    const dir = root();
    const first = open(dir, { segmentRecords: 3 });
    first.store.append([record('mem_1'), record('mem_2')]);
    first.store.release();

    const second = open(dir, { segmentRecords: 3 });
    second.store.append([record('mem_3')]);
    second.store.append([record('mem_4')]);
    second.store.release();
    const segments = readdirSync(path.join(dir, 'memory', 'records')).filter((name) => name.endsWith('.jsonl'));
    expect(segments).toEqual(['000001.jsonl', '000002.jsonl']);
    expect(readFileSync(path.join(dir, 'memory', 'records', '000001.jsonl'), 'utf8').trim().split('\n')).toHaveLength(3);
  });

  it('elects exactly one writer when processes race for a stale lock', async () => {
    const dir = root();
    mkdirSync(path.join(dir, 'memory'), { recursive: true });
    
    writeFileSync(path.join(dir, 'memory', 'lock'), '999999\n', 'utf8');
    const results = await raceForLock(dir, 6);
    expect(results.filter((readOnly) => !readOnly)).toHaveLength(1);
    expect(results.filter((readOnly) => readOnly)).toHaveLength(5);
  });

  it('elects exactly one writer when processes race for a missing lock', async () => {
    const dir = root();
    const results = await raceForLock(dir, 6);
    expect(results.filter((readOnly) => !readOnly)).toHaveLength(1);
  });

  it('keeps an unreadable lock that is still being written', () => {
    const dir = root();
    mkdirSync(path.join(dir, 'memory'), { recursive: true });
    writeFileSync(path.join(dir, 'memory', 'lock'), '', 'utf8');
    const { store, opened } = open(dir, { logger: recordingLogger().logger });
    expect(opened.readOnly).toBe(true);
    store.release();
  });
});

const storeModule = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../src/store/jsonl-store.ts',
);






async function raceForLock(dir: string, racers: number): Promise<boolean[]> {
  const script = `
    import { MemoryStore } from ${JSON.stringify(storeModule)};
    const start = Number(process.argv[1]);
    while (Date.now() < start) {}
    const store = new MemoryStore({ rootDir: ${JSON.stringify(dir)} });
    const opened = store.open();
    process.stdout.write(opened.readOnly ? 'ro\\n' : 'rw\\n');
    process.stdin.resume();
    process.stdin.on('end', () => { store.release(); process.exit(0); });
  `;
  const start = Date.now() + 1_500;
  const children = Array.from({ length: racers }, () =>
    spawn(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script, String(start)], {
      stdio: ['pipe', 'pipe', 'inherit'],
    }),
  );
  try {
    const results = await Promise.all(
      children.map(
        (child) =>
          new Promise<boolean>((resolve, reject) => {
            let output = '';
            child.stdout.on('data', (chunk) => {
              output += String(chunk);
              if (output.includes('\n')) resolve(output.trim() === 'ro');
            });
            child.on('error', reject);
            child.on('exit', (code) => reject(new Error(`racer exited early (${code}): ${output}`)));
          }),
      ),
    );
    return results;
  } finally {
    await Promise.all(
      children.map(
        (child) =>
          new Promise<void>((resolve) => {
            if (child.exitCode !== null) return resolve();
            child.on('exit', () => resolve());
            child.stdin.end();
          }),
      ),
    );
  }
}
