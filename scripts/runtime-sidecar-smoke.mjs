import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { createConnection } from 'node:net';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const root = mkdtempSync(join(tmpdir(), 'synax-runtime-sidecar-smoke-'));
const socketPath = process.platform === 'win32'
  ? `\\\\.\\pipe\\synax-runtime-smoke-${process.pid}`
  : join(root, 'runtime.sock');
const binary = join(process.cwd(), 'runtime-sidecar', 'target', 'release', 'synax-runtime-sidecar');
const child = spawn(binary, [], {
  env: {
    ...process.env,
    SYNAX_RUNTIME_SIDECAR_SOCKET: socketPath,
    SYNAX_RUNTIME_SIDECAR_TOKEN: 'smoke-token',
    
    
    SYNAX_RUNTIME_STORE_PATH: join(root, 'store'),
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

const cleanup = () => {
  if (!child.killed && child.exitCode === null) child.kill('SIGKILL');
  if (process.platform !== 'win32') { try { unlinkSync(socketPath); } catch {} }
  rmSync(root, { recursive: true, force: true });
};
process.once('exit', cleanup);

const concat = (...parts) => Buffer.concat(parts.filter(Boolean));
const varint = value => {
  const bytes = [];
  let current = BigInt(value);
  do {
    let byte = Number(current & 0x7fn);
    current >>= 7n;
    if (current) byte |= 0x80;
    bytes.push(byte);
  } while (current);
  return Buffer.from(bytes);
};
const fieldBytes = (field, bytes) => concat(varint((field << 3) | 2), varint(bytes.length), bytes);
const fieldString = (field, value) => fieldBytes(field, Buffer.from(value));
const fieldUint = (field, value) => concat(varint(field << 3), varint(value));
const envelope = ({ requestId = '', sessionId = '', epoch = 0, revision = 0, bodyField, body = Buffer.alloc(0) }) => concat(
  requestId && fieldString(1, requestId),
  sessionId && fieldString(2, sessionId),
  epoch && fieldUint(3, epoch),
  revision && fieldUint(4, revision),
  fieldBytes(bodyField, body),
);
const hello = token => envelope({ bodyField: 10, body: fieldString(1, token) });
const health = () => envelope({ bodyField: 11 });
const shutdown = () => envelope({ bodyField: 12 });
const subscribe = ({ requestId, sessionId, after }) => envelope({
  requestId,
  sessionId,
  bodyField: 18,
  body: fieldUint(1, after),
});
const seedUi = ({ requestId, sessionId, sessionJson }) => envelope({
  requestId,
  sessionId,
  bodyField: 31,
  body: fieldString(1, sessionJson),
});


const executionStatus = runId => JSON.stringify({
  schema: 1,
  chunk: { type: 'execution_status', runId, execution: { phase: 'streaming' } },
  state: {
    status: 'running',
    activeRunId: runId,
    blockedReason: null,
    pendingResumeToken: null,
    updatedAt: '2026-11-17T00:00:00.000Z',
  },
});
const admitRun = ({ requestId, sessionId, epoch, revision, bodyHash, runId }) => envelope({
  requestId,
  sessionId,
  epoch,
  revision,
  bodyField: 14,
  body: concat(fieldString(1, bodyHash), fieldString(2, runId)),
});
const appendStream = ({ requestId, sessionId, epoch, revision, runId, producerId, producerSequence, kind, payload, durability = 'sync' }) => envelope({
  requestId,
  sessionId,
  epoch,
  revision,
  bodyField: 15,
  body: concat(
    fieldString(1, runId),
    fieldString(2, producerId),
    fieldUint(3, producerSequence),
    fieldBytes(4, concat(fieldString(1, kind), fieldBytes(2, Buffer.from(payload)))),
    durability === 'sync' ? Buffer.alloc(0) : fieldUint(5, durability === 'group_commit' ? 1 : 2),
  ),
});
const snapshot = ({ requestId, sessionId, epoch, revision }) => envelope({
  requestId,
  sessionId,
  epoch,
  revision,
  bodyField: 16,
});
const replay = ({ requestId, sessionId, after }) => envelope({
  requestId,
  sessionId,
  bodyField: 17,
  body: fieldUint(1, after),
});

const readVarint = (bytes, state) => {
  let result = 0n;
  let shift = 0n;
  while (state.offset < bytes.length) {
    const byte = bytes[state.offset++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) return result;
    shift += 7n;
  }
  throw new Error('truncated protobuf varint');
};
const hasField = (bytes, wanted) => {
  const state = { offset: 0 };
  while (state.offset < bytes.length) {
    const key = Number(readVarint(bytes, state));
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) {
      readVarint(bytes, state);
    } else if (wire === 2) {
      const length = Number(readVarint(bytes, state));
      const start = state.offset;
      state.offset += length;
      if (field === wanted) return bytes.subarray(start, state.offset);
    } else if (wire === 1) {
      state.offset += 8;
    } else if (wire === 5) {
      state.offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
  return null;
};
const fieldNumbers = bytes => {
  const seen = [];
  const state = { offset: 0 };
  while (state.offset < bytes.length) {
    const key = Number(readVarint(bytes, state));
    const field = key >>> 3;
    const wire = key & 7;
    seen.push(field);
    if (wire === 0) readVarint(bytes, state);
    else if (wire === 2) {
      
      
      const length = Number(readVarint(bytes, state));
      state.offset += length;
    } else if (wire === 1) state.offset += 8;
    else if (wire === 5) state.offset += 4;
    else break;
  }
  return seen;
};

const readUintField = (bytes, wanted) => {
  const state = { offset: 0 };
  while (state.offset < bytes.length) {
    const key = Number(readVarint(bytes, state));
    const field = key >>> 3;
    const wire = key & 7;
    if (wire === 0) {
      const value = Number(readVarint(bytes, state));
      if (field === wanted) return value;
    } else if (wire === 2) {
      const length = Number(readVarint(bytes, state));
      state.offset += length;
    } else if (wire === 1) {
      state.offset += 8;
    } else if (wire === 5) {
      state.offset += 4;
    } else {
      throw new Error(`unsupported protobuf wire type ${wire}`);
    }
  }
  return null;
};

const firstStringField = (bytes, wanted) => {
  const value = hasField(bytes, wanted);
  return value ? value.toString('utf8') : '';
};


const describeFrame = frame => {
  const fields = fieldNumbers(frame).join(',') || 'none';
  const error = hasField(frame, 23);
  return error
    ? `error ${firstStringField(error, 1) || 'UNKNOWN'}: ${firstStringField(error, 2)}, body fields ${fields}`
    : `body fields ${fields}`;
};

const toBuffer = async value => {
  if (value instanceof Blob) return Buffer.from(await value.arrayBuffer());
  if (value instanceof ArrayBuffer) return Buffer.from(value);
  return Buffer.from(value);
};

function connectUnix() {
  const socket = createConnection(socketPath);
  let pending = Buffer.alloc(0);
  const readFrame = () => new Promise((resolve, reject) => {
    const onData = chunk => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length < 4) return;
      const size = pending.readUInt32BE(0);
      if (pending.length < 4 + size) return;
      const frame = pending.subarray(4, 4 + size);
      pending = pending.subarray(4 + size);
      socket.off('data', onData);
      resolve(frame);
    };
    socket.on('data', onData);
    socket.once('error', reject);
  });
  const sendFrame = payload => {
    const header = Buffer.alloc(4);
    header.writeUInt32BE(payload.length);
    socket.write(Buffer.concat([header, payload]));
  };
  const connected = new Promise((resolve, reject) => {
    socket.once('connect', resolve);
    socket.once('error', reject);
  });
  return { socket, readFrame, sendFrame, connected };
}

async function connectWebSocket(port) {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/runtime`);
  const messages = [];
  const waitFor = predicate => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('WebSocket response timed out')), 5_000);
    const onMessage = async event => {
      try {
        const message = await toBuffer(event.data);
        messages.push(message);
        if (predicate(message)) {
          clearTimeout(timer);
          socket.removeEventListener('message', onMessage);
          resolve(message);
        }
      } catch (error) { reject(error); }
    };
    socket.addEventListener('message', onMessage);
    socket.addEventListener('error', reject, { once: true });
    });
  };
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  socket.send(hello('smoke-token'));
  await waitFor(message => Boolean(hasField(message, 19)));
  return { socket, messages, waitFor };
}

try {
  const ready = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('sidecar startup timed out')), 10_000);
    let output = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      output += chunk;
      const line = output.split('\n').find(value => value.startsWith('SYNAX_RUNTIME_READY:'));
      if (!line) return;
      clearTimeout(timer);
      resolve(JSON.parse(line.slice('SYNAX_RUNTIME_READY:'.length)));
    });
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`sidecar exited before READY (${code})`)));
  });

  const control = await connectWebSocket(ready.port);
  const healthWait = control.waitFor(message => Boolean(hasField(message, 20)));
  control.socket.send(health());
  await healthWait;
  control.socket.close();
  console.log('websocket protobuf health passed');

  
  
  
  const unix = connectUnix();
  await unix.connected;
  unix.sendFrame(hello('smoke-token'));
  if (!hasField(await unix.readFrame(), 19)) throw new Error('unix READY missing');
  unix.sendFrame(seedUi({
    requestId: 'unix-seed',
    sessionId: 'unix-session',
    sessionJson: JSON.stringify({
      id: 'unix-session',
      projectId: 'smoke',
      status: 'queued',
      updatedAt: '2026-11-17T00:00:00.000Z',
    }),
  }));
  const seedFrame = await unix.readFrame();
  if (!hasField(seedFrame, 33))
    throw new Error(`unix seed_ui missing (${describeFrame(seedFrame)})`);

  const subscription = await connectWebSocket(ready.port);
  const snapshotWait = subscription.waitFor(message => Boolean(hasField(message, 25)));
  subscription.socket.send(subscribe({ requestId: 'sub-1', sessionId: 'unix-session', after: 0 }));
  const snapshotResponse = await snapshotWait;
  if (!hasField(snapshotResponse, 25)) throw new Error('subscription snapshot missing');

  
  
  const snapshotBody = hasField(snapshotResponse, 25) ?? Buffer.alloc(0);
  const initialState = {
    epoch: readUintField(snapshotBody, 1) ?? 0,
    revision: readUintField(snapshotBody, 2) ?? 0,
  };
  unix.sendFrame(admitRun({ requestId: 'unix-req', sessionId: 'unix-session', epoch: initialState.epoch, revision: initialState.revision, bodyHash: 'unix-body', runId: 'unix-run' }));
  const admissionFrame = await unix.readFrame();
  const admissionBody = hasField(admissionFrame, 24);
  if (!admissionBody)
    throw new Error(`unix admission missing (${describeFrame(admissionFrame)})`);
  if (hasField(admissionBody, 1)?.toString() !== 'unix-run') throw new Error('unix admission run id mismatch');
  const admission = {
    epoch: readUintField(admissionBody, 2) ?? initialState.epoch,
    revision: readUintField(admissionBody, 3) ?? initialState.revision,
  };
  const liveWait = subscription.waitFor(message => Boolean(hasField(message, 26)));
  unix.sendFrame(appendStream({
    requestId: 'unix-append',
    sessionId: 'unix-session',
    epoch: admission.epoch,
    revision: admission.revision,
    runId: 'unix-run',
    producerId: 'producer-1',
    producerSequence: 1,
    kind: 'execution_status',
    payload: executionStatus('unix-run'),
    durability: 'group_commit',
  }));
  if (!hasField(await unix.readFrame(), 22)) throw new Error('unix append ack missing');
  const liveEvent = await liveWait;
  if (!hasField(liveEvent, 26)) throw new Error('subscription live event missing');
  subscription.socket.close();

  unix.sendFrame(replay({ requestId: 'unix-replay', sessionId: 'unix-session', after: 0 }));
  if (!hasField(await unix.readFrame(), 26)) throw new Error('unix replay missing');
  unix.sendFrame(snapshot({ requestId: 'unix-snapshot', sessionId: 'unix-session', epoch: admission.epoch, revision: admission.revision }));
  const afterBody = hasField(await unix.readFrame(), 25);
  if (!afterBody) throw new Error('unix snapshot missing');
  
  
  if ((readUintField(afterBody, 4) ?? 0) <= 0) throw new Error('unix append did not advance the stream cursor');
  if (firstStringField(afterBody, 3) !== 'unix-run') throw new Error('unix snapshot lost the active run');
  unix.sendFrame(shutdown());
  if (!hasField(await unix.readFrame(), 22)) throw new Error('unix shutdown ack missing');
  unix.socket.destroy();

  await new Promise((resolve, reject) => {
    child.once('exit', resolve);
    setTimeout(() => reject(new Error('sidecar shutdown timed out')), 5_000);
  });
  console.log('unix protobuf command/replay/subscription smoke passed');
} finally {
  cleanup();
}
