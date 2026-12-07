import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { RustRuntimeSupervisor } from '../../../infrastructure/runtime/rust-sidecar.js';
import { RuntimeSidecarClient, RuntimeSidecarError } from './sidecar-client.js';









let root: string;
let supervisor: RustRuntimeSupervisor;
let client: RuntimeSidecarClient | undefined;

const encode = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
const decode = <T,>(bytes: Uint8Array): T => JSON.parse(new TextDecoder().decode(bytes)) as T;

async function startRoot() {
  root = await mkdtemp(path.join(tmpdir(), 'synax-created-'));
  supervisor = new RustRuntimeSupervisor({ dataRoot: path.join(root, 'v3') });
  await supervisor.start();
  client = new RuntimeSidecarClient({ socketPath: supervisor.socketPath, token: supervisor.token });
  await listed(client);
}

beforeAll(startRoot, 30_000);

afterAll(async () => {
  client?.close();
  await supervisor?.stop();
  if (root) await rm(root, { recursive: true, force: true });
});


async function hardRestart(): Promise<RuntimeSidecarClient> {
  client?.close();
  client = undefined;
  const generation = supervisor.generation;
  supervisor.process.kill('SIGKILL');
  const deadline = Date.now() + 15_000;
  while (supervisor.generation <= generation) {
    if (Date.now() >= deadline) throw new Error('sidecar did not restart');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  await supervisor.waitUntilReady();
  client = new RuntimeSidecarClient({ socketPath: supervisor.socketPath, token: supervisor.token });
  await listed(client);
  return client;
}


interface ListRow {
  id?: string;
  projectId?: string;
  pending?: boolean;
}


async function listed(c: RuntimeSidecarClient): Promise<ListRow[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    try {
      const page = decode<{ items: ListRow[]; loading?: boolean }>(await c.sessionList());
      if (!page.loading) return page.items;
    } catch (error) {
      if (!(error instanceof RuntimeSidecarError) || error.code !== 'upgrading') throw error;
    }
    if (Date.now() >= deadline) throw new Error('sidecar list scan timed out');
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

function session(id: string, projectId: string) {
  return {
    id,
    projectId,
    profileId: 'synax',
    title: `title ${id}`,
    status: 'running',
    createdAt: '2026-11-18T00:00:00.000Z',
    updatedAt: '2026-11-18T00:00:00.000Z',
    sessionMetadata: {},
  };
}


async function leaseTick(c: RuntimeSidecarClient, id: string, nth: number) {
  const fence = await c.snapshot(id);
  await c.controlCommand({
    sessionId: id, requestId: `lease-${id}-${nth}`, epoch: fence.epoch, revision: fence.revision,
    operation: 'lease_update',
    payload: { operation: 'lease_open', lease: { leaseId: 'lease-1', hostId: 'host-1' } },
  });
}

it('keeps a newly created session in its project across a hard restart', async () => {
  const c = client!;
  const id = `ars_created_${randomUUID()}`;
  await c.seedUi(id, encode(session(id, 'project-created')));

  const restarted = await hardRestart();
  const row = (await listed(restarted)).find((item) => item.id === id);
  expect(row, 'the created session is still listed').toBeDefined();
  expect(row?.projectId).toBe('project-created');
  expect(decode<{ session: { id: string } }>(await restarted.uiSnapshot(id)).session.id).toBe(id);
});

it('keeps a session whose last write was lease bookkeeping across a hard restart', async () => {
  const c = client!;
  const id = `ars_created_${randomUUID()}`;
  await c.seedUi(id, encode(session(id, 'project-created')));
  let fence = await c.snapshot(id);
  await c.controlCommand({
    sessionId: id, requestId: `persist-created-${id}`, epoch: fence.epoch, revision: fence.revision,
    operation: 'session_patch', payload: { patch: { title: 'Persisted title' } },
  });
  fence = await c.snapshot(id);
  await c.admitRun({
    sessionId: id, requestId: 'admit', bodyHash: 'body', runId: 'run-1',
    run: { id: 'run-1', sessionId: id, status: 'queued', startedAt: '2026-11-18T00:00:01.000Z' },
    epoch: fence.epoch, revision: fence.revision,
  });
  fence = await c.snapshot(id);
  await c.appendStream({
    sessionId: id, runId: 'run-1', producerId: 'worker', producerSequence: 1,
    epoch: fence.epoch, revision: fence.revision, durability: 'sync',
    events: [{
      kind: 'step_started',
      payload: encode({
        schema: 1,
        chunk: { type: 'step_started', runId: 'run-1', sessionId: id,
          step: { id: 'step-1', runId: 'run-1', sessionId: id, status: 'running', index: 1 },
        },
        state: {
          status: 'running', activeRunId: 'run-1', blockedReason: null,
          pendingResumeToken: null, updatedAt: '2026-11-18T00:00:02.000Z',
        },
      }),
    }],
  });
  
  await leaseTick(c, id, 1);
  await leaseTick(c, id, 2);
  const before = decode<{ session: { id: string; projectId: string } }>(await c.uiSnapshot(id));
  expect(before.session).toMatchObject({ id, projectId: 'project-created', title: 'Persisted title' });

  const restarted = await hardRestart();
  const row = (await listed(restarted)).find((item) => item.id === id);
  expect(row, 'the session is still listed while its row is rebuilt').toBeDefined();
  expect(row?.projectId).toBe('project-created');
  
  expect(decode<{ session: { id: string; projectId: string } }>(await restarted.uiSnapshot(id)).session)
    .toMatchObject({ id, projectId: before.session.projectId, title: 'Persisted title' });
  
  const deadline = Date.now() + 10_000;
  for (;;) {
    const current = (await listed(restarted)).find((item) => item.id === id);
    if (!current?.pending) break;
    if (Date.now() >= deadline) throw new Error('the rebuilt row never settled');
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}, 20_000);
