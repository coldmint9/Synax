import net from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RuntimeSidecarClient, RuntimeSidecarError, RuntimeSidecarTransportError, NORMAL_REQUEST_LIMIT, PROJECTION_MISSING_TTL_MS, isCriticalControlOperation, isSessionEngineAnswerOperation, isSessionManagementOperation, isSidecarNotReady } from './sidecar-client.js';
import { decodeEnvelope, encodeEnvelope, type SidecarEnvelope } from './sidecar-protocol.js';
import { logger } from '../../../infrastructure/runtime/logger.js';

const sockets: Array<{ server: net.Server; root: string }> = [];

afterEach(async () => {
  await Promise.all(
    sockets.splice(0).map(
      ({ server, root }) => new Promise<void>((resolve) => server.close(() => { rmSync(root, { recursive: true, force: true }); resolve(); })),
    ),
  );
});

function startServer(handler: (socket: net.Socket, envelope: SidecarEnvelope) => void): Promise<{ path: string; server: net.Server }> {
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
  const root = mkdtempSync(join(tmpdir(), 'synax-sidecar-client-test-'));
  const socketPath = join(root, 'runtime.sock');
  sockets.push({ server, root });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(socketPath, () => resolve({ path: socketPath, server }));
  });
}

function send(socket: net.Socket, envelope: SidecarEnvelope): void {
  const body = Buffer.from(encodeEnvelope(envelope));
  const header = Buffer.alloc(4);
  header.writeUInt32BE(body.length);
  socket.write(Buffer.concat([header, body]));
}

describe('RuntimeSidecarClient', () => {
  it("reuses one capability handshake and sends one compact RPC for every record-state read", async () => {
    let handshakes = 0;
    const operations: string[] = [];
    const state = new TextEncoder().encode(
      JSON.stringify({
        status: "running",
        activeRunId: "r",
        pendingResumeToken: null,
        blockedReason: null,
        updatedAt: "now",
      }),
    );
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === "hello") {
        handshakes++;
        send(socket, {
          requestId: "",
          sessionId: "",
          epoch: 0,
          revision: 0,
          body: {
            type: "ready",
            protocol: "synax.runtime.v2",
            transport: "unix",
            capabilities: ["record_state_v1"],
          },
        });
      } else {
        operations.push(envelope.body.type);
        send(socket, {
          ...envelope,
          body:
            envelope.body.type === "record_state"
              ? { type: "record_state_response", stateJson: state }
              : {
                  type: "error",
                  code: "INVALID_COMMAND",
                  message: "only compact reads are expected",
                },
        });
      }
    });
    const client = new RuntimeSidecarClient({
      socketPath: bound.path,
      token: "token",
    });
    try {
      for (let index = 0; index < 3; index++) {
        expect((await client.connect()).capabilities).toContain(
          "record_state_v1",
        );
        expect(Array.from(await client.recordState("s"))).toEqual(Array.from(state));
      }
      expect(handshakes).toBe(1);
      expect(operations).toEqual([
        "record_state",
        "record_state",
        "record_state",
      ]);
    } finally {
      client.close();
    }
  });

  it('sends structured file.edit requests through the private sidecar capability', async () => {
    const state = new TextEncoder().encode(JSON.stringify({ ok: true, changed: true, replacements: 1, path: 'a.txt' }));
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['file_edit'] } });
      } else if (envelope.body.type === 'file_edit_command') {
        expect(envelope.body.operation).toBe('apply');
        expect(JSON.parse(new TextDecoder().decode(envelope.body.payload))).toMatchObject({ workspaceRoot: '/tmp/workspace' });
        send(socket, { ...envelope, body: { type: 'file_edit_state', stateJson: state } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      const result = await client.fileEditCommand('apply', { workspaceRoot: '/tmp/workspace', path: 'a.txt', edits: [] }, 'session-1');
      expect(Array.from(result)).toEqual(Array.from(state));
    } finally { client.close(); }
  });
  it('sends flow ledger operations and keeps the ledger error code', async () => {
    const reply = new TextEncoder().encode(JSON.stringify({ events: [], duplicates: [], headSeq: 0 }));
    const seen: Array<{ operation: string; payload: unknown }> = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['flow'] } });
      } else if (envelope.body.type === 'flow_command') {
        seen.push({
          operation: envelope.body.operation,
          payload: JSON.parse(new TextDecoder().decode(envelope.body.payload)),
        });
        if (envelope.body.operation === 'getChannel') {
          send(socket, { ...envelope, body: { type: 'error', code: 'NOT_FOUND', message: 'channel ch_x not found' } });
          return;
        }
        send(socket, { ...envelope, body: { type: 'flow_state', stateJson: reply } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      const result = await client.flowCommand('append', { channelId: 'ch_1', drafts: [] });
      expect(Array.from(result)).toEqual(Array.from(reply));
      await expect(client.flowCommand('getChannel', { channelId: 'ch_x' }))
        .rejects.toMatchObject({ code: 'NOT_FOUND' });
      expect(seen).toEqual([
        { operation: 'append', payload: { channelId: 'ch_1', drafts: [] } },
        { operation: 'getChannel', payload: { channelId: 'ch_x' } },
      ]);
    } finally { client.close(); }
  });

  it('refuses flow operations when the sidecar lacks the capability', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['health'] } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.flowCommand('getChannel', { channelId: 'ch_x' }))
        .rejects.toBeInstanceOf(RuntimeSidecarTransportError);
    } finally { client.close(); }
  });

  it('uses a separate connection and request budget for critical controls under ordinary saturation', async () => {
    const ordinary = new Set<net.Socket>();
    const critical = new Set<net.Socket>();
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['health', 'control_multiplex'] } });
      } else if (envelope.body.type === 'health') {
        critical.add(socket);
        send(socket, { ...envelope, body: { type: 'health_response', ok: true, protocol: 'synax.runtime.v2' } });
      } else { ordinary.add(socket); }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    const requests = Promise.allSettled(Array.from({ length: NORMAL_REQUEST_LIMIT }, (_, index) =>
      client.historyCommandGlobal({ sessionId: 's', requestId: `busy-${index}`, operation: 'history_sync' })));
    try {
      await expect(client.health()).resolves.toMatchObject({ ok: true });
      expect(critical.size).toBe(1);
      expect([...critical].some(socket => ordinary.has(socket))).toBe(false);
      await expect(client.snapshot('s')).rejects.toThrow('request queue is full');
    } finally { client.close(); await requests; }
  });
  it.each(['history_sync', 'object_value_chunk', 'head_read', 'message_content', 'context_measure'])('reads %s without first fetching an execution snapshot', async operation => {
    const operations: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['history_command'] } });
      } else {
        operations.push(envelope.body.type);
        send(socket, { ...envelope, body: envelope.body.type === 'history_command'
          ? { type: 'history_state', stateJson: new TextEncoder().encode('{"messages":[]}') }
          : { type: 'error', code: 'INVALID_COMMAND', message: 'execution state must remain cold' } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.historyCommand({ sessionId: 's', requestId: 'page', operation, payload: {} })).resolves.toBeInstanceOf(Uint8Array);
      expect(operations).toEqual(['history_command']);
    } finally { client.close(); }
  });
  it('classifies engine answers with the reserved lane, not the escape hatch', () => {
    for (const operation of ['session_answer_permission', 'session_answer_interaction']) {
      
      expect(isCriticalControlOperation(operation), operation).toBe(true);
      expect(isSessionEngineAnswerOperation(operation), operation).toBe(true);
      expect(isSessionManagementOperation('control_command', operation), operation).toBe(false);
    }
    
    for (const operation of ['read', 'run_patch', 'session_patch', 'session_answer']) {
      expect(isCriticalControlOperation(operation), operation).toBe(false);
      expect(isSessionEngineAnswerOperation(operation), operation).toBe(false);
    }
  });

  it('answers a parked call on the reserved lane and retries it under the same request id', async () => {
    const answers: Array<{ requestId: string; operation: string; payload: string }> = [];
    const answerSockets: net.Socket[] = [];
    let ordinarySocket: net.Socket | undefined;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['control_state'] } });
        return;
      }
      if (envelope.body.type !== 'control_command') throw new Error(`unexpected ${envelope.body.type}`);
      if (envelope.body.operation !== 'session_answer_permission') {
        ordinarySocket = socket;
        send(socket, { ...envelope, body: { type: 'control_state', stateJson: new TextEncoder().encode('{}') } });
        return;
      }
      answers.push({
        requestId: envelope.requestId,
        operation: envelope.body.operation,
        payload: new TextDecoder().decode(envelope.body.payload),
      });
      answerSockets.push(socket);
      if (answers.length === 1) {
        
        socket.destroy();
        return;
      }
      send(socket, { ...envelope, body: { type: 'control_state', stateJson: new TextEncoder().encode(JSON.stringify({
        sessionId: 's', runId: 'r', loopId: 'aloop', resumed: true, replayed: true,
      })) } });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token', requestTimeoutMs: 500, retryTimeoutMs: 2_000 });
    try {
      await client.controlCommand({ sessionId: 's', requestId: 'patch-1', epoch: 1, revision: 1,
        operation: 'session_patch', payload: { patch: { sessionMetadata: { archivedAt: null } } } });

      const receipt = await client.controlCommand({
        sessionId: 's', requestId: 'permission-answer:pd_1:once', epoch: 0, revision: 0,
        operation: 'session_answer_permission', payload: { permissionId: 'pd_1', reply: 'once' },
      });

      expect(JSON.parse(new TextDecoder().decode(receipt.stateJson))).toMatchObject({ resumed: true, replayed: true });
      expect(answers).toHaveLength(2);
      expect(answers[0].requestId).toBe('permission-answer:pd_1:once');
      
      expect(answers[1]).toEqual(answers[0]);
      
      for (const socket of answerSockets) expect(socket).not.toBe(ordinarySocket);
    } finally { client.close(); }
  });

  it('refuses to mint a request id for an engine answer', async () => {
    const client = new RuntimeSidecarClient({ socketPath: join(tmpdir(), 'missing-sidecar.sock'), token: 'token',
      requestTimeoutMs: 50, retryTimeoutMs: 100 });
    try {
      for (const operation of ['session_answer_permission', 'session_answer_interaction'])
        await expect(client.controlCommand({ sessionId: 's', requestId: '', epoch: 0, revision: 0, operation }))
          .rejects.toThrow(`${operation} requires the caller's request id`);
    } finally { client.close(); }
  });
  it('runs a history copy on its own connection so status reads keep flowing', async () => {
    const socketsByOperation = new Map<string, net.Socket>();
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['history_command'] } });
        return;
      }
      if (envelope.body.type === 'snapshot') {
        send(socket, { ...envelope, epoch: 1, revision: 2,
          body: { type: 'snapshot_response', epoch: 1, revision: 2, cursor: 0, retainedFrom: 0 } });
        return;
      }
      const operation = envelope.body.type === 'history_command' ? envelope.body.operation : envelope.body.type;
      socketsByOperation.set(operation, socket);
      setTimeout(
        () => send(socket, { ...envelope, body: { type: 'history_state', stateJson: new TextEncoder().encode('{}') } }),
        operation === 'fork_copy' ? 150 : 0,
      );
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      const copy = client.historyCommand({ sessionId: 'target', requestId: 'copy', operation: 'fork_copy', payload: {} });
      const status = client.historyCommand({ sessionId: 'target', requestId: 'status', operation: 'fork_status', payload: {} });
      await Promise.all([copy, status]);
      expect(socketsByOperation.get('fork_copy')).toBeDefined();
      expect(socketsByOperation.get('fork_status')).toBeDefined();
      expect(socketsByOperation.get('fork_copy')).not.toBe(socketsByOperation.get('fork_status'));
    } finally { client.close(); }
  });
  it('correlates a health request after the binary hello handshake', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, {
          requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['health'] },
        });
      } else if (envelope.body.type === 'health') {
        send(socket, {
          requestId: envelope.requestId, sessionId: '', epoch: 0, revision: 0,
          body: { type: 'health_response', ok: true, protocol: 'synax.runtime.v2' },
        });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    await expect(client.connect()).resolves.toMatchObject({ protocol: 'synax.runtime.v2' });
    await expect(client.health()).resolves.toMatchObject({ ok: true });
    client.close();
  });

  it('serializes repeated correlation IDs and lets Rust reject conflicting bodies', async () => {
    let inFlight = false;
    const hashes: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['admit_run'] } });
      } else if (envelope.body.type === 'admit_run') {
        expect(inFlight).toBe(false);
        inFlight = true;
        hashes.push(envelope.body.bodyHash);
        setTimeout(() => {
          inFlight = false;
          send(socket, { ...envelope, body: hashes.length === 1
            ? { type: 'run_admission', runId: 'accepted', reused: false, epoch: 1, revision: 1 }
            : { type: 'error', code: 'REQUEST_CONFLICT', message: 'different input' } });
        }, 10);
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      const input = { sessionId: 's', requestId: 'same-id', runId: 'proposed', epoch: 0, revision: 0 };
      const first = client.admitRun({ ...input, bodyHash: 'one' });
      const second = client.admitRun({ ...input, bodyHash: 'two' });
      const outcomes = await Promise.allSettled([first, second]);
      expect(outcomes[0]).toMatchObject({ status: 'fulfilled', value: { runId: 'accepted' } });
      expect(outcomes[1]).toMatchObject({ status: 'rejected', reason: { code: 'REQUEST_CONFLICT' } });
      expect(hashes).toEqual(['one', 'two']);
    } finally { client.close(); }
  });

  it('bounds an unanswered handshake and permits a fresh connection', async () => {
    let attempts = 0;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello' && ++attempts > 1) send(socket, {
        requestId: '', sessionId: '', epoch: 0, revision: 0,
        body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token', requestTimeoutMs: 50 });
    try {
      await expect(client.connect()).rejects.toThrow('handshake timed out');
      await expect(client.connect()).resolves.toMatchObject({ protocol: 'synax.runtime.v2' });
    } finally { client.close(); }
  });

  it('rejects an incompatible server before sending commands', async () => {
    const bound = await startServer((socket) => send(socket, {
      requestId: '', sessionId: '', epoch: 0, revision: 0,
      body: { type: 'ready', protocol: 'incompatible', transport: 'unix', capabilities: [] },
    }));
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try { await expect(client.health()).rejects.toThrow('Unsupported runtime sidecar protocol'); }
    finally { client.close(); }
  });

  it('retries an interrupted append with identical command bytes and correlation ID', async () => {
    const commands: SidecarEnvelope[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
        body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['append_receipts'] } });
      else if (envelope.body.type === 'append_stream') {
        commands.push(envelope);
        if (commands.length === 1) socket.destroy();
        else send(socket, { ...envelope, body: { type: 'ack', request: 'stream:1-1' } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token', requestTimeoutMs: 500, retryTimeoutMs: 1500 });
    try {
      await expect(client.appendStream({ sessionId: 's', runId: 'r', producerId: 'p', producerSequence: 1,
        epoch: 1, revision: 1, events: [{ kind: 'delta', payload: new Uint8Array([1, 2, 3]) }] })).resolves.toMatchObject({ request: 'stream:1-1' });
      expect(commands).toHaveLength(2);
      expect(commands[1]).toEqual(commands[0]);
    } finally { client.close(); }
  });

  it('does not reconnect after explicit disposal interrupts retry backoff', async () => {
    let connects = 0;
    const bound = await startServer((socket) => { connects++; socket.destroy(); });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token', requestTimeoutMs: 100, retryTimeoutMs: 1500 });
    const operation = client.health();
    const rejected = expect(operation).rejects.toThrow();
    await new Promise(resolve => setTimeout(resolve, 30));
    client.close(); await rejected;
    const stoppedAt = connects;
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(connects).toBe(stoppedAt);
  });

  it('maps sidecar errors while preserving expected and actual revisions', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, {
          requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] },
        });
      } else {
        send(socket, {
          requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
          body: { type: 'error', code: 'REVISION_CONFLICT', message: 'stale', expected: 2, actual: 3 },
        });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    await expect(client.health()).rejects.toBeInstanceOf(RuntimeSidecarError);
    client.close();
  });

  it('names the operation and session when a request never gets an answer', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') send(socket, {
        requestId: '', sessionId: '', epoch: 0, revision: 0,
        body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] },
      });
      
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token', requestTimeoutMs: 40, retryTimeoutMs: 90 });
    try {
      const failure = await client.snapshot('session-7').then(() => undefined, error => error as RuntimeSidecarTransportError);
      expect(failure).toBeInstanceOf(RuntimeSidecarTransportError);
      expect(failure?.operation).toBe('snapshot');
      expect(failure?.sessionId).toBe('session-7');
      expect(failure?.attempts).toBeGreaterThanOrEqual(1);
      expect(failure?.requestId).toMatch(/^[0-9a-f-]{36}$/);
      expect(failure?.message).toContain('operation=snapshot');
      expect(failure?.message).toContain('session=session-7');
    } finally { client.close(); }
  });

  it('round trips a fenced control command and returns the committed revision', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: ['control_state'] } });
      } else if (envelope.body.type === 'control_command') {
        expect(envelope.body.operation).toBe('stop_begin');
        expect(JSON.parse(new TextDecoder().decode(envelope.body.payload))).toEqual({ runId: 'r', reason: 'user' });
        send(socket, { requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 1, revision: 8,
          body: { type: 'control_state', stateJson: new TextEncoder().encode(JSON.stringify({ runtimeControl: { state: 'stopping' } })) } });
      }
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    await expect(client.controlCommand({ sessionId: 's', requestId: 'stop-1', epoch: 1, revision: 7,
      operation: 'stop_begin', payload: { runId: 'r', reason: 'user' } })).resolves.toMatchObject({ epoch: 1, revision: 8 });
    client.close();
  });

  it('stops replaying a session the sidecar reported unavailable', async () => {
    const requests: Array<{ type: string; sessionId: string }> = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      requests.push({ type: envelope.body.type, sessionId: envelope.sessionId });
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: envelope.sessionId === 'broken'
          ? { type: 'error', code: 'session_unavailable', message: 'corrupt history' }
          : { type: 'ui_snapshot_response', snapshotJson: new TextEncoder().encode('{}') },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.uiSnapshot('broken')).rejects.toMatchObject({
        name: 'RuntimeSidecarError', code: 'session_unavailable', message: 'corrupt history',
      });
      
      for (const call of [
        () => client.uiSnapshot('broken'),
        () => client.snapshot('broken'),
        () => client.controlCommand({ sessionId: 'broken', requestId: 'r', epoch: 0, revision: 0, operation: 'execution_check' }),
      ])
        await expect(call()).rejects.toMatchObject({ code: 'session_unavailable', message: 'corrupt history' });
      expect(requests).toEqual([{ type: 'ui_snapshot', sessionId: 'broken' }]);
      
      await expect(client.uiSnapshot('ok')).resolves.toBeInstanceOf(Uint8Array);
      expect(requests.at(-1)).toEqual({ type: 'ui_snapshot', sessionId: 'ok' });
    } finally { client.close(); }
  });

  it('releases an unavailable session only when a list row says it is available', async () => {
    let rows: unknown = [{ id: 'broken' }];
    let snapshotRequests = 0;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_list') {
        send(socket, {
          requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'session_list_response', sessionsJson: new TextEncoder().encode(JSON.stringify({ items: rows, next: null, loading: false })) },
        });
        return;
      }
      if (envelope.body.type === 'ui_snapshot') snapshotRequests++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.uiSnapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(1);

      
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(1);

      rows = [{ id: 'broken', unavailable: true }];
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(1);

      rows = [{ id: 'broken', unavailable: false }];
      await client.sessionList();
      await expect(client.uiSnapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(2);
    } finally { client.close(); }
  });

  it('learns and clears unserviceable sessions from a page-level list', async () => {
    let page: unknown = { items: [], next: null, loading: false, unavailable: [{ id: 'broken', reason: 'corrupt' }] };
    let snapshots = 0;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_list') {
        send(socket, {
          requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'session_list_response', sessionsJson: new TextEncoder().encode(JSON.stringify(page)) },
        });
        return;
      }
      if (envelope.body.type === 'ui_snapshot') snapshots++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshots).toBe(0);
      
      page = { items: [], next: null, loading: false, unavailable: [] };
      await client.sessionList();
      await expect(client.uiSnapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshots).toBe(1);
    } finally { client.close(); }
  });

  it('keeps a recorded session when a page carries markers on other rows only', async () => {
    let rows: unknown = [{ id: 'other', unavailable: true }, { id: 'broken' }];
    let snapshotRequests = 0;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_list') {
        send(socket, {
          requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'session_list_response', sessionsJson: new TextEncoder().encode(JSON.stringify({ items: rows, next: null, loading: false })) },
        });
        return;
      }
      if (envelope.body.type === 'ui_snapshot' || envelope.body.type === 'snapshot') snapshotRequests++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.uiSnapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(1);

      
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(1);

      rows = [{ id: 'other', unavailable: true }, { id: 'broken', unavailable: false }];
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(snapshotRequests).toBe(2);
    } finally { client.close(); }
  });

  it('short-circuits every session-level wire method once a session is recorded', async () => {
    const seen: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      seen.push(envelope.body.type);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.recordState('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(seen).toEqual(['record_state']);

      const calls: Array<[string, () => Promise<unknown>]> = [
        ['record_state', () => client.recordState('broken')],
        ['queue_read', () => client.queueRead('broken')],
        ['history', () => client.historyCommand({ sessionId: 'broken', requestId: 'r1', operation: 'head' })],
        ['replay', () => client.replay('broken', 0)],
        ['issue_ticket', () => client.issueTicket('broken', 'c1')],
      ];
      for (const [wire, call] of calls) {
        const before = seen.length;
        await expect(call()).rejects.toMatchObject({ code: 'session_unavailable' });
        expect(seen.length, wire).toBe(before);
      }
      expect(seen).toEqual(['record_state']);
    } finally { client.close(); }
  });

  it('still sends the operations that let the user get rid of an unavailable session', async () => {
    const seen: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'snapshot') {
        
        send(socket, { requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'snapshot_response', epoch: 0, revision: 0, cursor: 0, retainedFrom: 0 } });
        return;
      }
      seen.push(envelope.body.type === 'control_command' || envelope.body.type === 'history_command'
        ? `${envelope.body.type}:${envelope.body.operation}`
        : envelope.body.type);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.recordState('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(seen).toEqual(['record_state']);

      const escapes: Array<[string, () => Promise<unknown>]> = [
        ['control_command:session_patch', () => client.controlCommand({ sessionId: 'broken', requestId: 'm1',
          epoch: 0, revision: 0, operation: 'session_patch', payload: { patch: { sessionMetadata: { archivedAt: 'now' } } } })],
        ['control_command:stop_begin', () => client.controlCommand({ sessionId: 'broken', requestId: 'm2',
          epoch: 0, revision: 0, operation: 'stop_begin', payload: { runId: 'r', reason: 'user' } })],
        ['control_command:stop_unconfirmed', () => client.controlCommand({ sessionId: 'broken', requestId: 'm4',
          epoch: 0, revision: 0, operation: 'stop_unconfirmed', payload: { runId: 'r', reason: 'unconfirmed' } })],
        ['history_command:session_purge', () => client.historyCommand({ sessionId: 'broken', requestId: 'm5',
          operation: 'session_purge', payload: {} })],
      ];
      for (const [wire, call] of escapes) {
        await expect(call()).rejects.toMatchObject({ code: 'session_unavailable' });
        expect(seen, wire).toContain(wire);
      }

      
      const before = seen.length;
      for (const call of [
        () => client.uiSnapshot('broken'),
        () => client.snapshot('broken'),
        () => client.controlCommand({ sessionId: 'broken', requestId: 'm6', epoch: 0, revision: 0, operation: 'run_patch' }),
        () => client.historyCommand({ sessionId: 'broken', requestId: 'm7', operation: 'head' }),
      ])
        await expect(call()).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(seen.length).toBe(before);
    } finally { client.close(); }
  });

  it('treats a page-level unavailable list of id/kind entries as authoritative', async () => {
    const wire: string[] = [];
    let page: unknown = { items: [], next: null, loading: false };
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_list') {
        send(socket, { requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'session_list_response', sessionsJson: new TextEncoder().encode(JSON.stringify(page)) } });
        return;
      }
      wire.push(`${envelope.body.type}:${envelope.sessionId}`);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      
      page = { items: [], next: null, loading: false, unavailable: [{ id: 'page-broken', kind: 'corrupt_history' }] };
      await client.sessionList();
      await expect(client.recordState('page-broken')).rejects.toMatchObject({
        code: 'session_unavailable', kind: 'corrupt_history',
      });
      expect(wire).toEqual([]);

      
      page = {
        items: [{ id: 'row-broken', unavailable: true }],
        next: null,
        loading: false,
        unavailable: [{ id: 'page-broken', kind: 'corrupt_history' }],
      };
      await client.sessionList();
      await expect(client.recordState('row-broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(wire).toEqual(['record_state:row-broken']);

      
      wire.length = 0;
      page = { items: [], next: null, loading: false, unavailable: [] };
      await client.sessionList();
      await expect(client.recordState('page-broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(wire).toEqual(['record_state:page-broken']);
    } finally { client.close(); }
  });

  it('reads string entries in the page-level list and upgrades a recorded kind', async () => {
    const wire: string[] = [];
    let page: unknown = { items: [{ id: 'broken', unavailable: true }], next: null, loading: false };
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_list') {
        send(socket, { requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'session_list_response', sessionsJson: new TextEncoder().encode(JSON.stringify(page)) } });
        return;
      }
      wire.push(`${envelope.body.type}:${envelope.sessionId}`);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'session_unavailable', message: 'corrupt history' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(wire).toEqual([]);

      
      page = { items: [], next: null, loading: false, unavailable: ['broken'] };
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      expect(wire).toEqual([]);

      
      page = { items: [], next: null, loading: false, unavailable: [{ id: 'broken', kind: 'corrupt' }] };
      await client.sessionList();
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable', kind: 'corrupt' });
      expect(wire).toEqual([]);
    } finally { client.close(); }
  });

  it('keeps an optional kind on an unavailable session without requiring one', () => {
    expect(new RuntimeSidecarError({ type: 'error', code: 'session_unavailable', message: 'gone', kind: 'corrupt_history' }))
      .toMatchObject({ code: 'session_unavailable', kind: 'corrupt_history' });
    expect(new RuntimeSidecarError({ type: 'error', code: 'session_unavailable', message: 'gone' }).kind).toBeUndefined();
  });

  it('reads the import progress while every other command is refused', async () => {
    const refusals: string[] = [];
    let phase = 'importing';
    const activity = { stage: 'verifying', processed: 400, total: 1000 };
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'history_command' && envelope.body.operation === 'storage_upgrade_status') {
        
        send(socket, { ...envelope, body: { type: 'history_state',
          stateJson: new TextEncoder().encode(JSON.stringify({ phase, done: 7, total: 20, failed: 1, ...(phase === 'importing' && { activity }) })) } });
        return;
      }
      refusals.push(envelope.body.type);
      
      send(socket, { ...envelope, body: { type: 'error', code: 'upgrading', message: 'importing v2 sessions' } });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.storageUpgradeStatus()).resolves.toEqual({ phase: 'importing', done: 7, total: 20, failed: 1, activity });
      
      await expect(client.sessionList()).rejects.toMatchObject({ code: 'upgrading' });
      
      phase = 'starting';
      await expect(client.storageUpgradeStatus()).resolves.toMatchObject({ phase: 'starting' });
      phase = 'ready';
      await expect(client.storageUpgradeStatus()).resolves.toMatchObject({ phase: 'ready' });
      expect(refusals).toEqual(['session_list']);
    } finally { client.close(); }
  });

  it('treats an unknown import phase as finished', async () => {
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      send(socket, { ...envelope, body: { type: 'history_state',
        stateJson: new TextEncoder().encode(JSON.stringify({ phase: 'compacting', done: 1, total: 1, failed: 0 })) } });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      
      await expect(client.storageUpgradeStatus()).resolves.toMatchObject({ phase: 'ready' });
    } finally { client.close(); }
  });

  it('plans a repair with dry-run and applies it only when asked', async () => {
    const requests: Array<{ sessionId: string; dryRun: boolean }> = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type !== 'session_repair') throw new Error(`unexpected ${envelope.body.type}`);
      requests.push({ sessionId: envelope.sessionId, dryRun: envelope.body.dryRun });
      const result = envelope.body.dryRun
        ? { mode: 'truncate', keepFrames: 900, dropFrames: 37, keepCommit: 900, missingPayloads: 2 }
        : { mode: 'truncate', keepFrames: 900, dropFrames: 37, keepCommit: 900, missingPayloads: 2, quarantine: '/data/quarantine/ars_1-1' };
      send(socket, { ...envelope, body: { type: 'session_repair_state', resultJson: new TextEncoder().encode(JSON.stringify(result)) } });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.sessionRepair('ars_1')).resolves.toEqual(
        { mode: 'truncate', keepFrames: 900, dropFrames: 37, keepCommit: 900, missingPayloads: 2 },
      );
      const applied = await client.sessionRepair('ars_1', false);
      expect(applied.quarantine).toBe('/data/quarantine/ars_1-1');
      expect(requests).toEqual([
        { sessionId: 'ars_1', dryRun: true },
        { sessionId: 'ars_1', dryRun: false },
      ]);
    } finally { client.close(); }
  });

  it('repairs a session this process already recorded as unavailable', async () => {
    const wire: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') {
        send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
          body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });
        return;
      }
      if (envelope.body.type === 'session_repair') {
        wire.push('session_repair');
        send(socket, { ...envelope, body: { type: 'session_repair_state', resultJson: new TextEncoder().encode(JSON.stringify(
          { mode: 'truncate', keepFrames: 4, dropFrames: 0, keepCommit: 4, missingPayloads: 0 },
        )) } });
        return;
      }
      wire.push(envelope.body.type);
      send(socket, { ...envelope, body: { type: 'error', code: 'session_unavailable', message: 'corrupt history', kind: 'corrupt' } });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await client.sessionList().catch(() => undefined);
      await expect(client.snapshot('broken')).rejects.toMatchObject({ code: 'session_unavailable' });
      wire.length = 0;
      
      await expect(client.sessionRepair('broken', true)).resolves.toMatchObject({ dropFrames: 0 });
      expect(wire).toEqual(['session_repair']);
      
      expect(client.isSessionUnavailable('broken')).toBe(true);
      
      await client.sessionRepair('broken', false);
      expect(client.isSessionUnavailable('broken')).toBe(false);
    } finally { client.close(); }
  });
});

describe('projection negative cache', () => {
  const ready = (socket: net.Socket) =>
    send(socket, { requestId: '', sessionId: '', epoch: 0, revision: 0,
      body: { type: 'ready', protocol: 'synax.runtime.v2', transport: 'unix', capabilities: [] } });

  it('sends one ui_snapshot per window and probes once after the TTL', async () => {
    let snapshots = 0;
    let reply: 'missing' | 'available' = 'missing';
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      if (envelope.body.type === 'ui_snapshot') snapshots++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: reply === 'missing'
          ? { type: 'error', code: 'PROJECTION_MISSING', message: 'no projection' }
          : { type: 'ui_snapshot_response', snapshotJson: new TextEncoder().encode('{}') },
      });
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      for (let attempt = 0; attempt < 10; attempt++)
        await expect(client.uiSnapshotIfPresent('history')).resolves.toBeNull();
      expect(snapshots).toBe(1);
      expect(client.isProjectionMissing('history')).toBe(true);
      
      await expect(client.uiSnapshot('history')).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
      expect(snapshots).toBe(1);

      
      now.mockReturnValue(1_000_000 + PROJECTION_MISSING_TTL_MS + 1);
      reply = 'available';
      await expect(client.uiSnapshotIfPresent('history')).resolves.toBeInstanceOf(Uint8Array);
      expect(snapshots).toBe(2);
      expect(client.isProjectionMissing('history')).toBe(false);

      
      await expect(client.uiSnapshot('history')).resolves.toBeInstanceOf(Uint8Array);
      expect(snapshots).toBe(3);
    } finally { client.close(); now.mockRestore(); }
  });

  it('applies the same window to record_state reads', async () => {
    let states = 0;
    let reply: 'missing' | 'available' = 'missing';
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      if (envelope.body.type === 'record_state') states++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: reply === 'missing'
          ? { type: 'error', code: 'PROJECTION_MISSING', message: 'no projection' }
          : { type: 'record_state_response', stateJson: new TextEncoder().encode('{}') },
      });
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.recordStateIfPresent('history')).resolves.toBeNull();
      await expect(client.recordState('history')).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
      
      await expect(client.uiSnapshotIfPresent('history')).resolves.toBeNull();
      expect(states).toBe(1);

      now.mockReturnValue(1_000_000 + PROJECTION_MISSING_TTL_MS + 1);
      reply = 'available';
      await expect(client.recordStateIfPresent('history')).resolves.toBeInstanceOf(Uint8Array);
      expect(states).toBe(2);
    } finally { client.close(); now.mockRestore(); }
  });

  it('does not remember any other failure code', async () => {
    let snapshots = 0;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      if (envelope.body.type === 'ui_snapshot') snapshots++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'FORBIDDEN', message: 'not allowed' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      for (let attempt = 0; attempt < 2; attempt++)
        await expect(client.uiSnapshotIfPresent('s')).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(snapshots).toBe(2);
      expect(client.isProjectionMissing('s')).toBe(false);
    } finally { client.close(); }
  });

  it('sends one probe when the expired window is observed by concurrent readers', async () => {
    let snapshots = 0;
    let reply: 'missing' | 'available' = 'missing';
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      if (envelope.body.type === 'ui_snapshot') snapshots++;
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: reply === 'missing'
          ? { type: 'error', code: 'PROJECTION_MISSING', message: 'no projection' }
          : { type: 'ui_snapshot_response', snapshotJson: new TextEncoder().encode('{}') },
      });
    });
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      await expect(client.uiSnapshotIfPresent('history')).resolves.toBeNull();
      expect(snapshots).toBe(1);

      
      now.mockReturnValue(1_000_000 + PROJECTION_MISSING_TTL_MS + 1);
      const results = await Promise.all(
        Array.from({ length: 8 }, () => client.uiSnapshotIfPresent('history')),
      );
      expect(results).toEqual(Array.from({ length: 8 }, () => null));
      expect(snapshots).toBe(2);

      
      now.mockReturnValue(1_000_000 + 2 * (PROJECTION_MISSING_TTL_MS + 1));
      reply = 'available';
      const served = await Promise.all(
        Array.from({ length: 8 }, () => client.uiSnapshotIfPresent('history')),
      );
      expect(served.every(value => value instanceof Uint8Array)).toBe(true);
      expect(snapshots).toBe(3);
      expect(client.isProjectionMissing('history')).toBe(false);
    } finally { client.close(); now.mockRestore(); }
  });

  it('re-probes when a seed on another connection clears a read already in flight', async () => {
    
    let snapshots = 0;
    let arrived: (() => void) | undefined;
    const firstFrame = new Promise<void>((resolve) => { arrived = resolve; });
    let held: { socket: net.Socket; envelope: SidecarEnvelope } | undefined;
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      if (envelope.body.type === 'seed_ui')
        return send(socket, {
          requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
          body: { type: 'ui_snapshot_response', snapshotJson: new TextEncoder().encode('{"seeded":true}') },
        });
      if (envelope.body.type !== 'ui_snapshot') return;
      snapshots += 1;
      if (snapshots === 1) { held = { socket, envelope }; arrived?.(); return; }
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId, epoch: 0, revision: 0,
        body: { type: 'ui_snapshot_response', snapshotJson: new TextEncoder().encode('{}') },
      });
    });
    const reader = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    const seeder = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    try {
      const read = reader.uiSnapshotIfPresent('history');
      await firstFrame;
      expect(held).toBeDefined();
      await seeder.seedUi('history', new TextEncoder().encode('{}'));
      send(held!.socket, { ...held!.envelope, body: { type: 'error', code: 'PROJECTION_MISSING', message: 'no projection' } });
      await expect(read).resolves.toBeInstanceOf(Uint8Array);
      expect(snapshots).toBe(2);
      expect(reader.isProjectionMissing('history')).toBe(false);
      
      await expect(reader.uiSnapshot('history')).resolves.toBeInstanceOf(Uint8Array);
      expect(snapshots).toBe(3);
    } finally { reader.close(); seeder.close(); }
  });

  it('never gates control reads on the projection miss cache', async () => {
    const frames: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      frames.push(`${envelope.body.type}:${envelope.sessionId}`);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'PROJECTION_MISSING', message: 'no projection' },
      });
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    const read = () => client.controlCommand({
      sessionId: 'history', requestId: 'r1', epoch: 1, revision: 1, operation: 'read_current',
    });
    try {
      
      await expect(read()).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
      expect(client.isProjectionMissing('history')).toBe(false);
      await expect(read()).rejects.toMatchObject({ code: 'PROJECTION_MISSING' });
      expect(frames).toEqual(['control_command:history', 'control_command:history']);
    } finally { client.close(); warn.mockRestore(); }
  });

  it('does not record a refused control read for any other code', async () => {
    const frames: string[] = [];
    const bound = await startServer((socket, envelope) => {
      if (envelope.body.type === 'hello') return ready(socket);
      frames.push(envelope.body.type);
      send(socket, {
        requestId: envelope.requestId, sessionId: envelope.sessionId,
        epoch: envelope.epoch, revision: envelope.revision,
        body: { type: 'error', code: 'FORBIDDEN', message: 'not allowed' },
      });
    });
    const client = new RuntimeSidecarClient({ socketPath: bound.path, token: 'token' });
    const read = () => client.controlCommand({
      sessionId: 's', requestId: 'r2', epoch: 1, revision: 1, operation: 'read',
    });
    try {
      for (let attempt = 0; attempt < 2; attempt++)
        await expect(read()).rejects.toMatchObject({ code: 'FORBIDDEN' });
      expect(frames).toEqual(['control_command', 'control_command']);
      expect(client.isProjectionMissing('s')).toBe(false);
    } finally { client.close(); }
  });
});

describe('isSidecarNotReady', () => {
  it.each(['starting', 'STORAGE_UNAVAILABLE', 'storage_unavailable', 'upgrading'])(
    'classifies %s as the store still coming up',
    (code) => {
      expect(isSidecarNotReady(new RuntimeSidecarError({ type: 'error', code, message: 'not ready' }))).toBe(true);
    },
  );

  it.each([
    new RuntimeSidecarError({ type: 'error', code: 'DISK_FULL', message: 'no space' }),
    new RuntimeSidecarError({ type: 'error', code: 'session_unavailable', message: 'corrupt' }),
    new Error('plain'),
    undefined,
  ])('leaves %s as an ordinary failure', (error) => {
    expect(isSidecarNotReady(error)).toBe(false);
  });
});
