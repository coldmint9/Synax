import { mkdtemp, readdir, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BackgroundContent, BackgroundEntry, BackgroundMemberSource, BackgroundService } from '../src/background-contracts.js';
import { createBackgroundService } from '../src/background-service.js';
import { createBackgroundFileStore } from '../src/store/background-file-store.js';

let dir: string;
let service: BackgroundService;
let enabled: boolean;
let time: string;

const source: BackgroundMemberSource = {
  kind: 'member', channelId: 'channel-a', agentId: 'member-a', messageId: 'message-a', seq: 3,
};
const content: BackgroundContent = { title: 'Build convention', gist: 'Keep the local command deterministic', body: 'Run the script after choosing a target.' };

function reader(readOnly = false): BackgroundService {
  return createBackgroundService({
    repository: createBackgroundFileStore(dir),
    readOnly,
    now: () => new Date(time),
    enabled: async () => enabled,
  });
}

async function publish(projectId = 'B', input = content): Promise<BackgroundEntry> {
  const entry = await service.apply(projectId, { kind: 'create', content: input }, 'local');
  if (!entry) throw new Error('Expected entry');
  return entry;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'flow-background-'));
  enabled = true;
  time = '2026-12-03T10:00:00.000Z';
  service = reader();
});

afterEach(async () => {
  await rm(dir, { recursive: true, force: true });
});

describe('project background', () => {
  it('persists a project-bound proposal, publishes once and hides all pending and rejected text', async () => {
    const proposalInput = { kind: 'create' as const, content };
    const proposal = await service.propose('B', proposalInput, source, 'request-1');
    const rejected = await service.propose('B', proposalInput, source, 'request-2');
    const worker = reader(true);
    expect(await worker.list('B')).toEqual({ items: [], total: 0 });
    expect(await service.pending('A')).toEqual([]);
    await expect(service.review('A', proposal.id, 'approve', 'local')).rejects.toMatchObject({ code: 'not_found' });
    await service.review('B', rejected.id, 'reject', 'local');
    await expect(service.review('B', rejected.id, 'approve', 'local')).rejects.toMatchObject({ code: 'conflict' });
    const [first, retry] = await Promise.all([
      service.review('B', proposal.id, 'approve', 'local'),
      service.review('B', proposal.id, 'approve', 'other'),
    ]);
    expect(first).toEqual(retry);
    expect(first).toMatchObject({ status: 'approved', reviewedBy: 'local' });
    const restarted = reader();
    expect(await restarted.propose('B', proposalInput, source, 'request-1')).toEqual(first);
    expect(await restarted.pending('B')).toEqual([]);
    const { items, total } = await worker.list('B', { query: 'CONVENTION' });
    expect(total).toBe(1);
    expect(items[0]).not.toHaveProperty('body');
    expect(items[0]).not.toHaveProperty('source');
    expect(await worker.read('B', items[0].id)).toMatchObject({ body: content.body, source, revision: 1 });
    expect(await worker.read('A', items[0].id)).toBeNull();
    await expect(worker.pending('B')).rejects.toMatchObject({ code: 'read_only' });
    await expect(worker.propose('B', proposalInput, source, 'request-3')).rejects.toMatchObject({ code: 'read_only' });
  });

  it('allows concurrent changes to distinct entries and rejects stale versions atomically', async () => {
    const a = await publish();
    const b = await publish();
    const aUpdate = { kind: 'update' as const, entryId: a.id, expectedRevision: 1, content: { ...content, body: 'Revised.' } };
    const old = await service.propose('B', aUpdate, source, 'update');
    time = '2026-12-04T10:00:00.000Z';
    await Promise.all([
      service.apply('B', aUpdate, 'local'),
      service.apply('B', { kind: 'remove', entryId: b.id, expectedRevision: 1 }, 'local'),
    ]);
    await expect(service.review('B', old.id, 'approve', 'local')).rejects.toMatchObject({ code: 'conflict' });
    await expect(service.apply('B', aUpdate, 'local')).rejects.toMatchObject({ code: 'conflict' });
    expect(await reader().pending('B')).toHaveLength(1);
    expect(await reader().read('B', a.id)).toMatchObject({ revision: 2, body: 'Revised.' });
    expect(await reader().read('B', b.id)).toBeNull();
  });

  it('enforces publication and pending limits, pages the whole list and computes due review dates', async () => {
    const first = await publish('B', { ...content, reviewAfter: '2026-12-04' });
    time = '2026-12-04T10:00:00.000Z';
    expect((await service.read('B', first.id))?.needsReview).toBe(true);
    await Promise.all(Array.from({ length: 39 }, (_, index) => publish('B', { ...content, title: `Entry ${index}` })));
    expect(await service.list('B', { offset: 39, limit: 1 })).toMatchObject({ total: 40, items: [{ id: first.id }] });
    await expect(publish()).rejects.toMatchObject({ code: 'limit' });
    const proposalInput = { kind: 'create' as const, content };
    await Promise.all(Array.from({ length: 40 }, (_, index) => service.propose('A', proposalInput, source, String(index))));
    await expect(service.propose('A', proposalInput, source, 'overflow')).rejects.toMatchObject({ code: 'limit' });
    expect(await service.list('A')).toEqual({ total: 0, items: [] });
  }, 20_000);

  it('reads the committed directory without opening damaged governance history for writes', async () => {
    const entry = await publish();
    const catalogDir = path.join(dir, 'memory', 'flow-background');
    const [filename] = await readdir(catalogDir);
    const file = path.join(catalogDir, filename);
    const [catalog] = (await readFile(file, 'utf8')).split('\n');
    const damaged = `${catalog}\n{partial`;
    await writeFile(file, damaged);

    expect(await reader(true).read('B', entry.id)).toMatchObject({ revision: 1 });
    await expect(publish()).rejects.toBeInstanceOf(SyntaxError);
    expect(await readFile(file, 'utf8')).toBe(damaged);
  });

  it('checks all text fields, and disabling does not initialize or remove storage', async () => {
    enabled = false;
    await expect(service.list('B')).rejects.toMatchObject({ code: 'read_only' });
    await expect(publish()).rejects.toMatchObject({ code: 'read_only' });
    expect(await readdir(dir)).toEqual([]);
    enabled = true;
    await expect(publish('B', { ...content, title: 'password: example' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(publish('B', { ...content, gist: '电话：13800138000' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(publish('B', { ...content, body: '收件地址：上海市人民路123号' })).rejects.toMatchObject({ code: 'invalid' });
    await expect(publish('B', { ...content, reviewAfter: '2026-02-31' })).rejects.toMatchObject({ code: 'invalid' });
    const entry = await publish();
    enabled = false;
    await expect(reader().read('B', entry.id)).rejects.toMatchObject({ code: 'read_only' });
    enabled = true;
    expect(await reader().read('B', entry.id)).toMatchObject({ revision: 1 });
  });
});
