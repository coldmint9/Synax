import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { RuntimeSidecarClient } from './sidecar-client.js';
import { RuntimeFacade } from './runtime-facade.js';
import { AgentValidationError } from '../runtime-errors.js';
import {
  decodeEnvelope,
  encodeEnvelope,
  type SidecarEnvelope,
} from './sidecar-protocol.js';

const sockets: Array<{ server: net.Server; root: string }> = [];

afterEach(async () => {
  await Promise.all(
    sockets.splice(0).map(
      ({ server, root }) =>
        new Promise<void>((resolve) =>
          server.close(() => {
            rmSync(root, { recursive: true, force: true });
            resolve();
          }),
        ),
    ),
  );
});

function startServer(
  handler: (socket: net.Socket, envelope: SidecarEnvelope) => void,
): Promise<{ path: string }> {
  const server = net.createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 4) {
        const size = buffer.readUInt32BE(0);
        if (buffer.length < size + 4) return;
        const frame = buffer.subarray(4, size + 4);
        buffer = buffer.subarray(size + 4);
        handler(socket, decodeEnvelope(frame));
      }
    });
  });
  const root = mkdtempSync(join(tmpdir(), 'synax-session-tail-test-'));
  const socketPath = join(root, 'runtime.sock');
  sockets.push({ server, root });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve({ path: socketPath }));
  });
}

function send(socket: net.Socket, envelope: SidecarEnvelope): void {
  const body = Buffer.from(encodeEnvelope(envelope));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  socket.write(Buffer.concat([header, body]));
}

function ready(socket: net.Socket): void {
  send(socket, {
    requestId: '',
    sessionId: '',
    epoch: 0,
    revision: 0,
    body: {
      type: 'ready',
      protocol: 'synax.runtime.v2',
      transport: 'unix',
      capabilities: ['control_state'],
    },
  });
}

function controlState(
  socket: net.Socket,
  envelope: SidecarEnvelope,
  value: unknown,
): void {
  const json = typeof value === 'string' ? value : JSON.stringify(value);
  send(socket, {
    ...envelope,
    body: {
      type: 'control_state',
      stateJson: new TextEncoder().encode(json),
    },
  });
}

interface TailRequest {
  requestId: string;
  epoch: number;
  revision: number;
  operation: string;
  payload: unknown;
}

function facadeWith(
  sessionTail: RuntimeSidecarClient['sessionTail'],
): { facade: RuntimeFacade; calls: Parameters<RuntimeSidecarClient['sessionTail']>[0][] } {
  const calls: Parameters<RuntimeSidecarClient['sessionTail']>[0][] = [];
  const client = new RuntimeSidecarClient({
    socketPath: join(tmpdir(), 'unused-runtime.sock'),
    token: 'token',
  });
  client.sessionTail = async (input) => {
    calls.push(input);
    return sessionTail.call(client, input);
  };
  return { facade: new RuntimeFacade(() => client), calls };
}

it('polls the run tail as an unfenced engine control command', async () => {
  const requests: TailRequest[] = [];
  const bound = await startServer((socket, envelope) => {
    if (envelope.body.type === 'hello') return ready(socket);
    if (envelope.body.type !== 'control_command')
      throw new Error(`unexpected ${envelope.body.type}`);
    requests.push({
      requestId: envelope.requestId,
      epoch: envelope.epoch,
      revision: envelope.revision,
      operation: envelope.body.operation,
      payload: JSON.parse(new TextDecoder().decode(envelope.body.payload)),
    });
    controlState(socket, envelope, {
      runId: 'run-1',
      state: 'streaming_text',
      events: [{ seq: 4, kind: 'message_delta', payload: { delta: 'hi' } }],
      text: { from: 3, to: 4, delta: 'hi' },
    });
  });
  const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
  try {
    const stateJson = await client.sessionTail({
      sessionId: 's',
      runId: 'run-1',
      after: 2,
      textAfter: 1,
    });
    expect(JSON.parse(Buffer.from(stateJson).toString('utf8'))).toMatchObject({
      runId: 'run-1',
      state: 'streaming_text',
    });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      epoch: 0,
      revision: 0,
      operation: 'session_tail',
      requestId: 'session-tail:s:run-1:2:1',
      payload: { sessionId: 's', runId: 'run-1', after: 2, textAfter: 1 },
    });
  } finally {
    client.close();
  }
});

it('retries a tail transport failure once under the same deterministic request id', async () => {
  let attempts = 0;
  const ids: string[] = [];
  const bound = await startServer((socket, envelope) => {
    if (envelope.body.type === 'hello') return ready(socket);
    attempts += 1;
    ids.push(envelope.requestId);
    if (attempts === 1) {
      socket.destroy();
      return;
    }
    controlState(socket, envelope, { runId: 'run-1', state: 'working', events: [] });
  });
  const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
  try {
    const stateJson = await client.sessionTail({
      sessionId: 's',
      runId: 'run-1',
      after: 0,
      textAfter: 0,
    });
    expect(JSON.parse(Buffer.from(stateJson).toString('utf8'))).toMatchObject({
      state: 'working',
    });
    expect(attempts).toBe(2);
    expect(ids).toHaveLength(2);
    expect(ids[1]).toBe(ids[0]);
  } finally {
    client.close();
  }
});

it('gives up after the single retry', async () => {
  let attempts = 0;
  const bound = await startServer((socket, envelope) => {
    if (envelope.body.type === 'hello') return ready(socket);
    attempts += 1;
    socket.destroy();
  });
  const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
  try {
    await expect(
      client.sessionTail({ sessionId: 's', runId: 'run-1', after: 0, textAfter: 0 }),
    ).rejects.toThrow('Runtime sidecar connection closed.');
    expect(attempts).toBe(2);
  } finally {
    client.close();
  }
});

it('maps successive tail snapshots through the facade', async () => {
  const snapshots = [
    {
      runId: 'run-1',
      state: 'streaming_text',
      events: [{ seq: 3, kind: 'message_delta', payload: { delta: 'he' } }],
      text: { from: 3, to: 3, delta: 'he' },
    },
    {
      runId: 'run-1',
      state: 'streaming_text',
      events: [{ seq: 5, kind: 'message_delta', payload: { delta: 'llo' } }],
      text: { from: 4, to: 5, delta: 'llo' },
    },
    { runId: 'run-1', state: 'working', events: [], reset: true },
  ];
  const { facade, calls } = facadeWith(async () =>
    new TextEncoder().encode(JSON.stringify(snapshots.shift())),
  );

  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: 0, textAfter: 0 }),
  ).resolves.toMatchObject({ state: 'streaming_text', text: { delta: 'he' } });
  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: 3, textAfter: 3 }),
  ).resolves.toMatchObject({ text: { delta: 'llo' } });
  const reset = await facade.sessionTail({
    sessionId: 's',
    runId: 'run-1',
    after: 5,
    textAfter: 5,
  });

  expect(reset.reset).toBe(true);
  expect(reset.events).toEqual([]);
  expect(calls).toEqual([
    { sessionId: 's', runId: 'run-1', after: 0, textAfter: 0 },
    { sessionId: 's', runId: 'run-1', after: 3, textAfter: 3 },
    { sessionId: 's', runId: 'run-1', after: 5, textAfter: 5 },
  ]);
});

it.each([
  'not json',
  [],
  { state: 'finished', events: [] },
  { runId: 'run-1', state: 'streaming', events: [] },
  { runId: 'run-1', state: 'finished', events: [{ seq: 'x', kind: 'message_delta' }] },
  { runId: 'run-1', state: 'finished', events: [], text: { from: 4, to: 2, delta: 'bad' } },
  { runId: 'run-1', state: 'finished', events: [], reset: 'yes' },
])('rejects a malformed tail payload %#', async payload => {
  const { facade } = facadeWith(async () => new TextEncoder().encode(JSON.stringify(payload)));
  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: 0, textAfter: 0 }),
  ).rejects.toBeInstanceOf(AgentValidationError);
});

it('rejects a tail payload that answers for another run', async () => {
  const { facade } = facadeWith(async () =>
    new TextEncoder().encode(
      JSON.stringify({ runId: 'run-2', state: 'finished', events: [] }),
    ),
  );
  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: 0, textAfter: 0 }),
  ).rejects.toBeInstanceOf(AgentValidationError);
});

it('rejects invalid cursors before polling', async () => {
  const { facade, calls } = facadeWith(async () =>
    new TextEncoder().encode(JSON.stringify({ runId: 'run-1', state: 'finished', events: [] })),
  );
  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: -1, textAfter: 0 }),
  ).rejects.toBeInstanceOf(AgentValidationError);
  await expect(
    facade.sessionTail({ sessionId: 's', runId: 'run-1', after: 0.5, textAfter: 0 }),
  ).rejects.toBeInstanceOf(AgentValidationError);
  await expect(
    facade.sessionTail({ sessionId: 's', runId: '  ', after: 0, textAfter: 0 }),
  ).rejects.toBeInstanceOf(AgentValidationError);
  expect(calls).toEqual([]);
});
