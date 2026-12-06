import { Hono } from 'hono';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { DATA_ROOT } from '../../../infrastructure/runtime/env.js';
import { getFlowBackground } from '../../../composition/flow-background.js';
import { memoryRoutes } from '../memory.js';

const app = new Hono().route('/api/memory', memoryRoutes);
const base = '/api/memory/background';
const source = { kind: 'member' as const, agentId: 'writer', channelId: 'channel-a', messageId: 'message-1', seq: 1 };
const content = { title: '灯塔', gist: '工作区 B 的项目代号', body: '本项目的对外代号使用灯塔。' };

function post(route: string, body: unknown) {
  return app.request(base + route, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

it('publishes a reviewed proposal only in its bound project, then edits and withdraws that revision', async () => {
  const service = await getFlowBackground();
  expect(service).toBeTruthy();
  const proposed = await service!.propose('B', { kind: 'create', content }, source, 'test-request');
  const pending = await app.request(base + '/B/pending');
  expect(await pending.json()).toMatchObject({ items: [{ id: proposed.id, change: { content } }] });
  expect(await (await app.request(base + '/B')).json()).toEqual({ items: [], total: 0 });
  const approve = { decision: 'approve' };
  expect((await post('/A/proposals/' + proposed.id + '/review', approve)).status).toBe(404);
  expect((await post('/B/proposals/' + proposed.id + '/review', approve)).status).toBe(200);
  expect((await post('/B/proposals/' + proposed.id + '/review', approve)).status).toBe(200);
  const catalog = await (await app.request(base + '/B?query=' + encodeURIComponent(content.title))).json();
  expect(catalog).toMatchObject({ total: 1, items: [{ title: content.title, revision: 1 }] });
  const { id, revision } = catalog.items[0];
  expect((await app.request(base + '/A/entries/' + id)).status).toBe(404);
  expect(await (await app.request(base + '/B/entries/' + id)).json()).toMatchObject({
    entry: { body: content.body, publishedBy: 'local', source },
  });
  const edit = { kind: 'update', entryId: id, expectedRevision: revision, content: { ...content, body: '旧代号已更正为北极星。' } };
  expect((await post('/B/changes', edit)).status).toBe(200);
  expect((await post('/B/changes', edit)).status).toBe(409);
  const remove = { kind: 'remove', entryId: id, expectedRevision: revision + 1 };
  expect((await post('/B/changes', remove)).status).toBe(200);
  expect((await app.request(base + '/B/entries/' + id)).status).toBe(404);
});

it('accepts direct publication by the local user and suspends access while memory is off', async () => {
  const project = '/setting-test';
  const create = { kind: 'create', content };
  expect((await post(project + '/changes', { ...create, publishedBy: 'other' })).status).toBe(400);
  expect((await post(project + '/changes', create)).status).toBe(200);
  const config = path.join(DATA_ROOT, 'config', 'global-config.json');
  await mkdir(path.dirname(config), { recursive: true });
  await writeFile(config, JSON.stringify({ memoryEnabled: false }));
  try {
    const disabled = await app.request(base + project);
    expect(disabled.status).toBe(404);
    expect(await disabled.json()).toEqual({ enabled: false });
    expect((await post(project + '/changes', create)).status).toBe(404);
  } finally {
    await writeFile(config, JSON.stringify({ memoryEnabled: true }));
  }
  expect(await (await app.request(base + project)).json()).toMatchObject({ total: 1 });
});
