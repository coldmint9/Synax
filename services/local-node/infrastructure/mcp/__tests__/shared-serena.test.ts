import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { AddressInfo, Server } from 'node:net';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { serve } from '@hono/node-server';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createSharedSerenaRoutes } from '../../../transport/http/shared-serena.js';
import { HOST_ORIGIN_ENV } from '../../runtime/host-origin.js';
import { resetBuiltinWarmupForTest } from '../builtin-mcp-warm.js';
import { SharedSerena } from '../shared-serena.js';
import {
  SHARED_SERENA_PATH,
  SHARED_SERENA_TOKEN_ENV,
  sharedSerenaTransport,
} from '../shared-serena-endpoint.js';

const token = 'serena-fixture-token';
const resources: Server[] = [];
const clients: Client[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(clients.splice(0).map(client => client.close()));
  await resetBuiltinWarmupForTest();
  await Promise.all(resources.splice(0).map(server => new Promise<void>((resolve) => {
    server.close(() => resolve());
  })));
  await Promise.all(directories.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

async function serveFixture(fetch: (request: Request) => Response | Promise<Response>): Promise<number> {
  const { promise, resolve } = Promise.withResolvers<number>();
  const listener = serve({ fetch, port: 0, hostname: '127.0.0.1' }, (addr: AddressInfo) => resolve(addr.port));
  resources.push(listener as Server);
  return await promise;
}

function textResult(text: string) {
  return { content: [{ type: 'text' as const, text }] };
}

it('uses one Serena process and keeps activation in the same turn as each tool call', async () => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'synax-shared-serena-')));
  directories.push(root);
  const a = path.join(root, 'workspace-a');
  const b = path.join(root, '工作区-b');
  await Promise.all([fs.mkdir(a), fs.mkdir(b)]);

  const activated: string[] = [];
  const requested: string[] = [];
  const firstEntered = Promise.withResolvers<void>();
  const firstMayFinish = Promise.withResolvers<void>();
  let active: string | undefined;
  const upstream = createSharedSerenaRoutes({
    async listTools() {
      return { tools: ['activate_project', 'get_workspace'].map(name => ({
        name, inputSchema: { type: 'object' as const },
      })) };
    },
    async callTool(_workspace, request) {
      if (request.name === 'activate_project') {
        active = String(request.arguments?.project);
        activated.push(active);
        return textResult(`The project with name 'fixture' at ${active} is activated.`);
      }
      requested.push(active!);
      if (requested.length === 1) {
        firstEntered.resolve();
        await firstMayFinish.promise;
      }
      return textResult(active!);
    },
  }, token);
  const upstreamPort = await serveFixture(request => {
    const headers = new Headers(request.headers);
    headers.set('authorization', `Bearer ${token}`);
    return upstream.fetch(new Request(new URL(SHARED_SERENA_PATH, request.url), {
      method: request.method, headers, body: request.body,
      ...(request.body ? { duplex: 'half' } : {}),
    } as RequestInit));
  });

  const process = {
    child: new EventEmitter() as ChildProcess,
    closed: Promise.resolve(),
    stop: vi.fn(async () => {}),
  };
  const launch = vi.fn(() => process);
  const service = new SharedSerena({
    uvRuntime: '/fixture/uvx',
    launch,
    deps: { allocatePort: async () => upstreamPort },
  });
  const broker = createSharedSerenaRoutes(service, token);
  const cancellationReached = Promise.withResolvers<void>();
  const cancellationDisconnected = Promise.withResolvers<void>();
  let observeCancellation = false;
  const brokerPort = await serveFixture(async (request) => {
    if (observeCancellation && request.method === 'POST') {
      observeCancellation = false;
      request.signal.addEventListener('abort', () => cancellationDisconnected.resolve(), { once: true });
      cancellationReached.resolve();
    }
    return broker.fetch(request);
  });
  vi.stubEnv(HOST_ORIGIN_ENV, `http://127.0.0.1:${brokerPort}`);
  vi.stubEnv(SHARED_SERENA_TOKEN_ENV, token);
  expect((await broker.request(SHARED_SERENA_PATH, { method: 'POST' })).status).toBe(401);

  const [first, second] = await Promise.all([a, b].map(async (workspace) => {
    const client = new Client({ name: 'workspace-fixture', version: '1' });
    clients.push(client);
    await client.connect(sharedSerenaTransport(workspace));
    return client;
  }));
  const list = await first.listTools();
  expect(list.tools.map(tool => tool.name)).toEqual(['get_workspace']);
  await expect(first.callTool({ name: 'activate_project', arguments: { project: b } }))
    .rejects.toThrow('runtime manages Serena project selection');

  const call = { name: 'get_workspace' };
  const firstResult = first.callTool(call, CallToolResultSchema);
  await firstEntered.promise;
  const cancellation = new AbortController();
  observeCancellation = true;
  const cancelled = second.callTool(call, CallToolResultSchema, { signal: cancellation.signal });
  try {
    
    await cancellationReached.promise;
    cancellation.abort(new Error('turn cancelled'));
    await expect(cancelled).rejects.toThrow('turn cancelled');
    await cancellationDisconnected.promise;
    expect(activated).toEqual([a]);
  } finally {
    firstMayFinish.resolve();
  }
  expect(await firstResult).toEqual(textResult(a));
  expect(await second.callTool(call, CallToolResultSchema)).toEqual(textResult(b));
  expect(activated).toEqual([a, b]);
  expect(requested).toEqual([a, b]);
  expect(launch).toHaveBeenCalledOnce();
  expect(process.stop).not.toHaveBeenCalled();
});
