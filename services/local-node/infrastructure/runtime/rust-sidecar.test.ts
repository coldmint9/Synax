import { chmodSync, mkdtempSync, writeFileSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  RustRuntimeSupervisor,
  startGatewayCallbackServer,
  startRustRuntimeSidecar,
  toolHostGatewayEnvironment,
  type StartRustRuntimeSidecarOptions,
} from './rust-sidecar.js';
import { listApiLogs } from './log-store.js';
import {
  LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES,
  LOCAL_GATEWAY_DEFAULT_TOOL_IDS,
  READ_ONLY_AUTHORITY_TOOL_IDS,
} from '../../modules/agent-runtime/tool-placement.js';
import {
  GATEWAY_TOOL_EXECUTE_PATH,
  createToolExecuteRoutes,
  setToolHostControlToken,
  toolHostControlToken,
} from '../../modules/agent-runtime/tool-execute-route.js';
import { TOOL_HOST_TOKEN_ENV, parseGatewayTools } from '../../../tool-host/index.js';

const GATEWAY_ENV_KEYS = [
  'SYNAX_DEPLOYMENT',
  'SYNAX_TERMINAL_HOST_ORIGIN',
  'PORT',
  'SYNAX_TOOL_HOST_GATEWAY_URL',
  'SYNAX_TOOL_HOST_GATEWAY_TOKEN',
  'SYNAX_TOOL_HOST_GATEWAY_TOOLS',
  'SYNAX_TOOL_HOST_ENTRY',
  'SYNAX_TOOL_HOST',
  'SYNAX_RUNTIME_SIDECAR_BIN',
  'ENV_DUMP',
] as const;
const envBefore = new Map<string, string | undefined>();
beforeEach(() => {
  envBefore.clear();
  for (const key of GATEWAY_ENV_KEYS) envBefore.set(key, process.env[key]);
});

const resources: Array<{ root: string; supervisor: RustRuntimeSupervisor }> = [];
const spawnRoots: string[] = [];

function create(mode = 'ready', options: ConstructorParameters<typeof RustRuntimeSupervisor>[0] = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'synax-supervisor-unit-'));
  const fixture = path.join(root, 'child.cjs');
  writeFileSync(fixture, `
    process.stdin.resume();
    if (process.env.ENV_DUMP) require('node:fs').writeFileSync(process.env.ENV_DUMP, JSON.stringify(process.env));
    if (process.env.MODE === 'logs') {
      let stopping = false;
      const stop = () => {
        if (stopping) return;
        stopping = true;
        process.stderr.write(JSON.stringify({level:'WARN',fields:{message:'native shutdown drained',event:'runtime.stopped'}}), () => process.exit(0));
      };
      process.on('SIGINT', stop); process.stdin.on('end', stop);
    } else if (process.env.MODE === 'hang') process.on('SIGINT', () => {});
    else { process.on('SIGINT', () => process.exit(0)); process.stdin.on('end', () => process.exit(0)); }
    if (process.env.MODE !== 'hang') console.log('SYNAX_RUNTIME_READY:' + JSON.stringify({
      type: 'runtime_ready', protocol: process.env.MODE === 'bad' ? 'invalid' : 'synax.runtime.v2',
      pid: process.pid, port: 34567, providerPort: 34568, socket: process.env.SYNAX_RUNTIME_SIDECAR_SOCKET, capabilities: ['append_receipts'],
    }));
    if (process.env.MODE === 'crash') setTimeout(() => process.exit(17), 60);
    setInterval(() => {}, 1000);
  `);
  const supervisor = new RustRuntimeSupervisor({ binaryPath: process.execPath, args: [fixture], dataRoot: root,
    env: { MODE: mode, ENV_DUMP: path.join(root, 'env.json') }, startTimeoutMs: 2000, stopTimeoutMs: 50, restartDelaysMs: [5, 10],
    probe: async () => {}, ...options });
  resources.push({ root, supervisor });
  return supervisor;
}
afterEach(async () => {
  setToolHostControlToken(undefined);
  for (const { root, supervisor } of resources.splice(0)) {
    await supervisor.stop(); rmSync(root, { recursive: true, force: true });
  }
  for (const root of spawnRoots.splice(0)) rmSync(root, { recursive: true, force: true });
  for (const [key, value] of envBefore) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});
it('kills and reaps a child that never reaches READY', async () => {
  const supervisor = create('hang', { startTimeoutMs: 80 });
  await expect(supervisor.start()).rejects.toThrow('startup timed out');
  expect(supervisor.process.exitCode !== null || supervisor.process.signalCode !== null).toBe(true);
  expect(supervisor.status).toBe('failed');
});
it('drains the final native stderr record before stop resolves', async () => {
  const supervisor = create('logs');
  await supervisor.start();
  await supervisor.stop();
  const rows = await listApiLogs();
  expect(rows.find(row => row.message === 'native shutdown drained')).toMatchObject({
    level: 'warn', context: { source: 'rust-runtime', sidecarPid: supervisor.process.pid,
      generation: 1, event: 'runtime.stopped' },
  });
});
it('rejects incompatible READY and cleans up its process', async () => {
  const supervisor = create('bad');
  await expect(supervisor.start()).rejects.toThrow('incompatible READY');
  expect(supervisor.process.exitCode !== null || supervisor.process.signalCode !== null).toBe(true);
});
it('does not unlink an endpoint it never owned after a failed startup', async () => {
  const supervisor = create('bad');
  writeFileSync(supervisor.socketPath, 'another owner');
  try {
    await expect(supervisor.start()).rejects.toThrow('incompatible READY');
    await supervisor.stop();
    expect(readFileSync(supervisor.socketPath, 'utf8')).toBe('another owner');
  } finally { rmSync(supervisor.socketPath, { force: true }); }
});
it('cancels an in-progress health probe during shutdown', async () => {
  let entered!: () => void;
  const probing = new Promise<void>(resolve => { entered = resolve; });
  const supervisor = create('ready', { probe: async () => { entered(); await new Promise(() => {}); } });
  const starting = supervisor.start();
  const rejected = expect(starting).rejects.toThrow('cancelled');
  await probing; await supervisor.stop(); await rejected;
  expect(supervisor.status).toBe('stopped');
  expect(supervisor.process.exitCode !== null || supervisor.process.signalCode !== null).toBe(true);
});
it('cancels a scheduled restart and rejects readiness waiters on stop', async () => {
  const supervisor = create('ready', { restartDelaysMs: [100] });
  await supervisor.start();
  const child = supervisor.process;
  child.kill('SIGKILL'); await once(child, 'exit');
  expect(supervisor.status).toBe('backoff');
  const rejected = expect(supervisor.waitUntilReady()).rejects.toThrow('stopped');
  await supervisor.stop(); await rejected;
  await new Promise(resolve => setTimeout(resolve, 150));
  expect(supervisor.process).toBe(child);
  expect(supervisor.status).toBe('stopped');
  expect(process.env.SYNAX_RUNTIME_SIDECAR_TOKEN).not.toBe(supervisor.token);
});
it('bounds repeated crashes instead of restarting forever', async () => {
  const supervisor = create('ready');
  await supervisor.start();
  for (let count = 0; count < 3; count++) {
    const child = supervisor.process;
    child.kill('SIGKILL'); await once(child, 'exit');
    if (count < 2) await supervisor.waitUntilReady();
  }
  expect(supervisor.status).toBe('failed');
  expect(supervisor.generation).toBe(3);
  await expect(supervisor.waitUntilReady()).rejects.toThrow('exited');
});

it('points the sidecar at the jsonl store and passes a per-host stable ticket secret', async () => {
  const supervisor = create('ready');
  await supervisor.start();
  const first = JSON.parse(readFileSync(path.join(supervisor.storePath, '..', '..', 'env.json'), 'utf8'));
  expect(first.SYNAX_RUNTIME_STORE_PATH).toBe(supervisor.storePath);
  expect(first.SYNAX_RUNTIME_LOG_DIR).toBe(path.join(supervisor.storePath, '..', '..', 'logs'));
  expect(existsSync(path.dirname(supervisor.storePath))).toBe(true);
  expect(first.SYNAX_RUNTIME_TICKET_SECRET).toBe(supervisor.ticketSecret);
  expect(supervisor.ticketSecret).toMatch(/^[0-9a-f]{64}$/);
  expect(first.SYNAX_RUNTIME_HOT_PATH).toBeUndefined();
  expect(first.SYNAX_RUNTIME_HISTORY_PATH).toBeUndefined();
  expect(process.env.SYNAX_RUNTIME_STORE_PATH).toBe(supervisor.storePath);
  const child = supervisor.process;
  child.kill('SIGKILL');
  await once(child, 'exit');
  await supervisor.waitUntilReady();
  expect(supervisor.process).not.toBe(child);
  const second = JSON.parse(readFileSync(path.join(supervisor.storePath, '..', '..', 'env.json'), 'utf8'));
  expect(second.SYNAX_RUNTIME_TICKET_SECRET).toBe(supervisor.ticketSecret);
  expect(second.SYNAX_RUNTIME_STORE_PATH).toBe(supervisor.storePath);
  const other = create('ready');
  expect(other.ticketSecret).not.toBe(supervisor.ticketSecret);
});


const TOOL_HOST_FIXTURE = `
const http = require('node:http');
const fs = require('node:fs');
const socket = process.env.SYNAX_TOOL_HOST_SOCKET;
const token = process.env.SYNAX_TOOL_HOST_TOKEN;
if (process.env.ENV_DUMP) fs.writeFileSync(process.env.ENV_DUMP, JSON.stringify(process.env));
try { fs.unlinkSync(socket); } catch {}
const server = http.createServer((request, response) => {
  if (request.headers.authorization !== 'Bearer ' + token) { response.writeHead(401); response.end(); return; }
  response.writeHead(200, { 'content-type': 'application/json' });
  response.end('{"ok":true}');
});
server.listen(socket);
const stop = () => server.close(() => { try { fs.unlinkSync(socket); } catch {} process.exit(0); });
process.on('SIGTERM', stop);
process.stdin.resume();
process.stdin.on('end', stop);
`;


function gatewaySpawnFixture(): string {
  const root = mkdtempSync(path.join(tmpdir(), 'synax-gateway-spawn-'));
  spawnRoots.push(root);
  const entry = path.join(root, 'tool-host.cjs');
  writeFileSync(entry, TOOL_HOST_FIXTURE);
  const sidecar = path.join(root, 'sidecar');
  writeFileSync(sidecar, '#!/bin/sh\nexit 1\n');
  chmodSync(sidecar, 0o755);
  const dump = path.join(root, 'tool-host-env.json');
  process.env.SYNAX_TOOL_HOST_ENTRY = entry;
  process.env.SYNAX_RUNTIME_SIDECAR_BIN = sidecar;
  process.env.ENV_DUMP = dump;
  delete process.env.SYNAX_TOOL_HOST;
  return dump;
}

const posixIt = it.skipIf(process.platform === 'win32');

async function spawnToolHostEnv(options: StartRustRuntimeSidecarOptions = {}): Promise<Record<string, string>> {
  const dump = gatewaySpawnFixture();
  await expect(startRustRuntimeSidecar(undefined, options)).rejects.toThrow('exited before READY');
  return JSON.parse(readFileSync(dump, 'utf8')) as Record<string, string>;
}

function clearGatewayConfig(): void {
  delete process.env.SYNAX_TERMINAL_HOST_ORIGIN;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_URL;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOKEN;
  delete process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS;
}

it('answers a fake request with the handler output and closes on stop', async () => {
  const calls: Array<{ method: string; path: string; authorization: string | null; body: string }> = [];
  const server = await startGatewayCallbackServer(async request => {
    calls.push({
      method: request.method,
      path: new URL(request.url).pathname,
      authorization: request.headers.get('authorization'),
      body: await request.text(),
    });
    return new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"type":"progress"}\n'));
        controller.enqueue(new TextEncoder().encode('{"type":"result"}\n'));
        controller.close();
      },
    }), { status: 202, headers: { 'content-type': 'application/x-ndjson' } });
  });
  expect(server.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);

  const response = await fetch(`${server.origin}${GATEWAY_TOOL_EXECUTE_PATH}`, {
    method: 'POST',
    headers: { authorization: 'Bearer fake', 'content-type': 'application/json' },
    body: '{"sessionId":"s1"}',
  });
  expect(response.status).toBe(202);
  expect(await response.text()).toBe('{"type":"progress"}\n{"type":"result"}\n');
  expect(calls).toEqual([{
    method: 'POST', path: GATEWAY_TOOL_EXECUTE_PATH, authorization: 'Bearer fake', body: '{"sessionId":"s1"}',
  }]);

  await server.close();
  await expect(fetch(`${server.origin}${GATEWAY_TOOL_EXECUTE_PATH}`)).rejects.toThrow();
});

it('authenticates the callback with the registered control token', async () => {
  setToolHostControlToken('control-token-0123456789');
  const routes = createToolExecuteRoutes();
  const server = await startGatewayCallbackServer(request => routes.fetch(request));
  try {
    const unauthorized = await fetch(`${server.origin}${GATEWAY_TOOL_EXECUTE_PATH}`, {
      method: 'POST',
      headers: { authorization: 'Bearer wrong-token', 'content-type': 'application/json' },
      body: '{}',
    });
    expect(unauthorized.status).toBe(401);
    const malformed = await fetch(`${server.origin}${GATEWAY_TOOL_EXECUTE_PATH}`, {
      method: 'POST',
      headers: { authorization: 'Bearer control-token-0123456789', 'content-type': 'application/json' },
      body: '{',
    });
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
  } finally { await server.close(); }
});

posixIt('points the local tool host at the callback server and shares its token', async () => {
  process.env.SYNAX_DEPLOYMENT = 'local';
  process.env.PORT = '45231';
  clearGatewayConfig();
  const callbackOrigin = 'http://127.0.0.1:54321';
  let started = 0;
  const env = await spawnToolHostEnv({
    gatewayCallback: async () => { started++; return { origin: callbackOrigin, close: async () => {} }; },
  });
  expect(started).toBe(1);
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).toBe(callbackOrigin);
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).not.toBe('http://127.0.0.1:45231');
  expect(env.SYNAX_TOOL_HOST_GATEWAY_TOKEN).toBe(env.SYNAX_TOOL_HOST_TOKEN);
  expect(toolHostControlToken()).toBe(env.SYNAX_TOOL_HOST_TOKEN);
  expect(env.SYNAX_TOOL_HOST_TOKEN).toMatch(/^[0-9a-f]{64}$/);
});

posixIt('starts the default local callback server on an ephemeral loopback port', async () => {
  process.env.SYNAX_DEPLOYMENT = 'local';
  process.env.PORT = '45231';
  clearGatewayConfig();
  const env = await spawnToolHostEnv();
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).not.toBe('http://127.0.0.1:45231');
  expect(env.SYNAX_TOOL_HOST_GATEWAY_TOKEN).toBe(env.SYNAX_TOOL_HOST_TOKEN);
});


posixIt('carries the placement mutability and both names on the local allowlist entries', async () => {
  process.env.SYNAX_DEPLOYMENT = 'local';
  clearGatewayConfig();
  const env = await spawnToolHostEnv();
  const entries = JSON.parse(env.SYNAX_TOOL_HOST_GATEWAY_TOOLS) as Array<{ name: string; modelName: string; mutability: string }>;
  expect(entries).toEqual([...LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES]);
  expect(entries.map(entry => entry.name)).toEqual([...LOCAL_GATEWAY_DEFAULT_TOOL_IDS]);
  expect(entries.find(entry => entry.name === 'plan.propose')).toMatchObject({
    name: 'plan.propose', modelName: 'plan_propose', mutability: 'write',
  });
  expect(entries.find(entry => entry.name === 'session.list')?.mutability).toBe('read');
  expect(entries.find(entry => entry.name === 'git.pr.read')?.mutability).toBe('read');
  expect(entries.find(entry => entry.name === 'task.create')?.mutability).toBe('write');
  expect(entries.find(entry => entry.name === 'computer.use')?.mutability).toBe('write');
  for (const id of READ_ONLY_AUTHORITY_TOOL_IDS) expect(LOCAL_GATEWAY_DEFAULT_TOOL_IDS).toContain(id);
  expect(READ_ONLY_AUTHORITY_TOOL_IDS.has('task.create')).toBe(false);
  expect(READ_ONLY_AUTHORITY_TOOL_IDS.has('mode.switch')).toBe(false);
});

posixIt('lets an operator-provided allowlist win over the local default', async () => {
  process.env.SYNAX_DEPLOYMENT = 'local';
  process.env.PORT = '45231';
  clearGatewayConfig();
  process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify(['session.list']);
  const env = await spawnToolHostEnv();
  expect(JSON.parse(env.SYNAX_TOOL_HOST_GATEWAY_TOOLS)).toEqual([
    { name: 'session.list', modelName: 'session_list' },
  ]);
});

posixIt('starts no callback server for a cloud deployment', async () => {
  process.env.SYNAX_DEPLOYMENT = 'cloud';
  clearGatewayConfig();
  let started = 0;
  const env = await spawnToolHostEnv({
    gatewayCallback: async () => { started++; return { origin: 'http://127.0.0.1:1', close: async () => {} }; },
  });
  expect(started).toBe(0);
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).toBeUndefined();
  expect(env.SYNAX_TOOL_HOST_GATEWAY_TOKEN).toBeUndefined();
  expect(env.SYNAX_TOOL_HOST_GATEWAY_TOOLS).toBeUndefined();
  expect(toolHostControlToken()).toBeUndefined();
});

posixIt('forwards operator gateway config for a cloud deployment', async () => {
  process.env.SYNAX_DEPLOYMENT = 'cloud';
  clearGatewayConfig();
  process.env.SYNAX_TOOL_HOST_GATEWAY_URL = 'https://gateway.example';
  process.env.SYNAX_TOOL_HOST_GATEWAY_TOKEN = 'delegated-secret';
  process.env.SYNAX_TOOL_HOST_GATEWAY_TOOLS = JSON.stringify([{ name: 'session.list' }]);
  const env = await spawnToolHostEnv({
    gatewayCallback: async () => { throw new Error('cloud must not start a local callback server'); },
  });
  expect(env.SYNAX_TOOL_HOST_GATEWAY_URL).toBe('https://gateway.example');
  expect(env.SYNAX_TOOL_HOST_GATEWAY_TOKEN).toBe('delegated-secret');
  expect(JSON.parse(env.SYNAX_TOOL_HOST_GATEWAY_TOOLS)).toEqual([{ name: 'session.list' }]);
  expect(toolHostControlToken()).toBe('delegated-secret');
});

it('targets the callback origin for local and forwards only operator config for cloud', () => {
  const supervisorEnv = { [TOOL_HOST_TOKEN_ENV]: 'control-token' };
  const local = toolHostGatewayEnvironment('local', supervisorEnv, { PORT: '3211' }, 'http://127.0.0.1:4567');
  expect(local.SYNAX_TOOL_HOST_GATEWAY_URL).toBe('http://127.0.0.1:4567');
  expect(local.SYNAX_TOOL_HOST_GATEWAY_TOKEN).toBe('control-token');
  expect(parseGatewayTools(local.SYNAX_TOOL_HOST_GATEWAY_TOOLS!)).toEqual([...LOCAL_GATEWAY_DEFAULT_TOOL_ENTRIES]);
  expect(() => toolHostGatewayEnvironment('local', supervisorEnv, { PORT: '3211' })).toThrow('callback server origin');
  expect(toolHostGatewayEnvironment('cloud', supervisorEnv, {
    SYNAX_TOOL_HOST_GATEWAY_URL: 'https://gateway.example', SYNAX_TOOL_HOST_GATEWAY_TOKEN: 'delegated-secret',
  }, 'http://127.0.0.1:4567')).toEqual({
    SYNAX_TOOL_HOST_GATEWAY_URL: 'https://gateway.example',
    SYNAX_TOOL_HOST_GATEWAY_TOKEN: 'delegated-secret',
  });
});
