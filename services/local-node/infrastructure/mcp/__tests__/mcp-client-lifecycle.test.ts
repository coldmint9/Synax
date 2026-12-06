import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  clients: [] as Array<{ connect: ReturnType<typeof vi.fn>; listTools: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> }>,
  transports: [] as Array<{
    close: ReturnType<typeof vi.fn>;
    stderr: {
      resume: ReturnType<typeof vi.fn>;
      on: ReturnType<typeof vi.fn>;
      emit: (chunk: string) => void;
    };
  }>,
  listTools: undefined as (() => Promise<{ tools: Array<{ name: string }> }>) | undefined,
  globalEnabled: true as boolean | undefined,
  servers: [] as Array<{ id: string; name?: string; command: string; enabled?: boolean; cwd?: string; startupTimeoutMs?: number }>,
  projectEnabled: true,
  callTool: vi.fn(async () => ({ content: [{ type: 'text', text: 'ok' }] })),
}));

vi.mock('@modelcontextprotocol/sdk/client/index.js', () => ({
  Client: class {
    connect = vi.fn(async () => undefined);
    listTools = vi.fn(() => mocks.listTools?.() ?? Promise.resolve({ tools: [{ name: 'echo' }] }));
    close = vi.fn(async () => undefined);
    callTool = mocks.callTool;
    constructor() { mocks.clients.push(this); }
  },
}));
vi.mock('../mcp-transport.js', () => ({
  createMcpTransport: () => {
    const listeners: Array<(chunk: unknown) => void> = [];
    const stderr = {
      resume: vi.fn(),
      on: vi.fn((event: string, listener: (chunk: unknown) => void) => {
        if (event === 'data') listeners.push(listener);
      }),
      emit: (chunk: string) => { for (const listener of listeners) listener(chunk); },
    };
    const transport = { close: vi.fn(async () => undefined), stderr };
    mocks.transports.push(transport);
    return transport;
  },
}));
vi.mock('../runtime-cua-config.js', () => ({
  CUA_SERVER_ID: 'builtin-synax-computer-use',
  getRuntimeCuaConfig: () => ({ id: 'builtin-synax-computer-use', command: 'fixture', enabled: true }),
  getRuntimeCuaConnection: () => ({ generation: 'test', command: 'fixture', args: [], environment: [] }),
}));
vi.mock('../../runtime/config/project-settings-store.js', () => ({ getProjectSettings: () => ({ mcpServers: [], computerUse: { enabled: mocks.projectEnabled } }) }));
vi.mock('../../runtime/config/config-store.js', () => ({ getGlobalConfigForRuntime: () => ({ computerUse: { enabled: mocks.globalEnabled }, mcpServers: mocks.servers }) }));
vi.mock('../../../modules/extensions/extension-store.js', () => ({ extensionStore: { active: () => true } }));
vi.mock('../../../modules/project-workspace.js', () => ({ readWorkspaceProject: () => undefined }));

import { McpClientManager } from '../mcp-client-manager.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

let manager: McpClientManager;
const cua = 'builtin-synax-computer-use';
const warmup = () => manager.warmup([cua], 'project-a', 'session-a');
const cached = () => manager.getCachedTools(cua, 'project-a', 'session-a');

beforeEach(() => {
  mocks.clients.length = 0;
  mocks.transports.length = 0;
  mocks.listTools = undefined;
  mocks.globalEnabled = true;
  mocks.servers = [];
  mocks.projectEnabled = true;
  mocks.callTool.mockClear();
  manager = new McpClientManager();
});
afterEach(() => { manager.closeAll(); });

describe('MCP startup resource ownership', () => {
  it.each([undefined, false])('blocks direct CUA calls with global enabled=%s despite project opt-in', async (enabled) => {
    mocks.globalEnabled = enabled;
    await warmup();
    const result = await manager.callTool(cua, 'echo', {}, 'project-a', 'session-a');
    expect(result.ok).toBe(false);
    expect(mocks.clients).toHaveLength(0);
    expect(mocks.callTool).not.toHaveBeenCalled();
  });

  it('allows projects to disable globally enabled CUA', async () => {
    mocks.projectEnabled = false;
    await warmup();
    expect((await manager.callTool(cua, 'echo', {}, 'project-a', 'session-a')).ok).toBe(false);
    expect(mocks.clients).toHaveLength(0);
  });

  it('never replays a write tool after a transport failure', async () => {
    mocks.servers = [{ id: 'fixture', name: 'Fixture', command: 'fixture', enabled: true }];
    mocks.listTools = async () => ({
      tools: [
        { name: 'write_tool', annotations: { readOnlyHint: false } },
        { name: 'read_tool', annotations: { readOnlyHint: true } },
      ],
    });
    await manager.warmup(['fixture']);
    mocks.callTool.mockRejectedValueOnce(new Error('connection lost'));

    const failed = await manager.callTool('fixture', 'write_tool', {});
    expect(failed.ok).toBe(false);
    expect(failed.error).toContain('may have executed');
    expect(mocks.callTool).toHaveBeenCalledTimes(1);
    expect(mocks.clients).toHaveLength(1);

    const read = await manager.callTool('fixture', 'read_tool', {});
    expect(read.ok).toBe(true);
    expect(mocks.callTool).toHaveBeenCalledTimes(2);
    expect(mocks.clients).toHaveLength(2);
  });

  it('blocks cached and queued calls after the global switch is turned off', async () => {
    await warmup();
    const pending = deferred<{ content: Array<{ type: string; text: string }> }>();
    mocks.callTool.mockImplementationOnce(() => pending.promise);
    const first = manager.callTool(cua, 'echo', {}, 'project-a', 'session-a');
    await vi.waitFor(() => expect(mocks.callTool).toHaveBeenCalledOnce());
    const queued = manager.callTool(cua, 'echo', {}, 'project-a', 'session-a');
    mocks.globalEnabled = false;
    pending.resolve({ content: [{ type: 'text', text: 'ok' }] });
    expect((await first).ok).toBe(true);
    expect((await queued).ok).toBe(false);
    expect((await manager.callTool(cua, 'echo', {}, 'project-a', 'session-a')).ok).toBe(false);
    expect(mocks.callTool).toHaveBeenCalledOnce();
  });

  it('shares one connection across concurrent warmups', async () => {
    await Promise.all(Array.from({ length: 12 }, warmup));
    expect(mocks.clients).toHaveLength(1);
    expect(mocks.transports).toHaveLength(1);
    expect(mocks.transports[0].stderr.resume).toHaveBeenCalledOnce();
    expect(cached()).toEqual([expect.objectContaining({ name: 'echo' })]);
    manager.closeAll();
    expect(mocks.clients[0].close).toHaveBeenCalledOnce();
    expect(mocks.transports[0].close).toHaveBeenCalledOnce();
  });

  it.each(['server', 'cua', 'all'] as const)('reclaims an in-flight startup on close %s', async (scope) => {
    const listed = deferred<{ tools: Array<{ name: string }> }>();
    mocks.listTools = () => listed.promise;
    const startup = warmup();
    await vi.waitFor(() => expect(mocks.clients[0].listTools).toHaveBeenCalledOnce());
    if (scope === 'server') manager.closeServer(cua, 'project-a', 'session-a');
    else if (scope === 'cua') manager.closeCua();
    else manager.closeAll();
    expect(mocks.transports[0].close).toHaveBeenCalled();
    listed.resolve({ tools: [{ name: 'stale' }] });
    await startup;
    expect(mocks.clients[0].close).toHaveBeenCalled();
    expect(cached()).toEqual([]);
  });

  it('prevents an old completion from replacing or untracking a new startup', async () => {
    const old = deferred<{ tools: Array<{ name: string }> }>();
    mocks.listTools = () => old.promise;
    const first = warmup();
    await vi.waitFor(() => expect(mocks.clients[0].listTools).toHaveBeenCalledOnce());
    manager.closeCua();
    const next = deferred<{ tools: Array<{ name: string }> }>();
    mocks.listTools = () => next.promise;
    const second = warmup();
    await vi.waitFor(() => expect(mocks.clients[1].listTools).toHaveBeenCalledOnce());
    old.resolve({ tools: [{ name: 'stale' }] });
    await first;
    const third = warmup();
    expect(mocks.clients).toHaveLength(2);
    next.resolve({ tools: [{ name: 'fresh' }] });
    await Promise.all([second, third]);
    expect(cached()).toEqual([expect.objectContaining({ name: 'fresh' })]);
    expect(mocks.clients[0].close).toHaveBeenCalled();
    expect(mocks.clients[1].close).not.toHaveBeenCalled();
  });

  it('closes both client and transport when tool discovery fails', async () => {
    mocks.listTools = async () => { throw new Error('discovery failed'); };
    await warmup();
    expect(mocks.clients[0].close).toHaveBeenCalledOnce();
    expect(mocks.transports[0].close).toHaveBeenCalledOnce();
    expect(cached()).toEqual([]);
    mocks.listTools = undefined;
    await manager.warmup([cua], 'project-a', 'session-a', { force: true });
    expect(mocks.clients).toHaveLength(2);
    expect(cached()).toHaveLength(1);
  });

  it('backs off a failed server until an explicit force retry', async () => {
    mocks.listTools = async () => {
      throw new Error('discovery failed');
    };
    await warmup();
    expect(mocks.clients).toHaveLength(1);

    await warmup();
    expect(mocks.clients).toHaveLength(1);
    expect(manager.retryAfterMs(cua, 'project-a', 'session-a')).toBeGreaterThan(0);

    await manager.warmup([cua], 'project-a', 'session-a', { force: true });
    expect(mocks.clients).toHaveLength(2);
  });

  it('closes only the session-scoped server that asked to be disabled', async () => {
    mocks.servers = [{ id: 'fixture', name: 'Fixture', command: 'fixture', cwd: '/' }];
    await Promise.all([
      manager.warmup(['fixture'], 'project-a', 'session-a'),
      manager.warmup(['fixture'], 'project-a', 'session-b'),
    ]);
    expect(mocks.clients).toHaveLength(2);
    expect(manager.getCachedTools('fixture', 'project-a', 'session-a')).toHaveLength(1);
    expect(manager.getCachedTools('fixture', 'project-a', 'session-b')).toHaveLength(1);

    manager.closeServer('fixture', 'project-a', 'session-a');

    expect(manager.getCachedTools('fixture', 'project-a', 'session-a')).toEqual([]);
    expect(manager.isReady('fixture', 'project-a', 'session-a')).toBe(false);
    expect(manager.getCachedTools('fixture', 'project-a', 'session-b')).toEqual([
      expect.objectContaining({ name: 'echo' }),
    ]);
    expect(manager.isReady('fixture', 'project-a', 'session-b')).toBe(true);
    expect(mocks.clients.filter((client) => client.close.mock.calls.length > 0)).toHaveLength(1);

    const result = await manager.callTool('fixture', 'echo', {}, 'project-a', 'session-b');
    expect(result).toMatchObject({ ok: true, text: 'ok' });
    expect(mocks.clients).toHaveLength(2);
  });

  it('passes each server startup timeout to connect and tool discovery', async () => {
    mocks.servers = [{ id: 'fixture', name: 'Fixture', command: 'fixture', cwd: '/', startupTimeoutMs: 1234 }];
    await manager.warmup(['fixture'], 'project-a', 'session-a');
    expect(mocks.clients[0].connect).toHaveBeenCalledWith(mocks.transports[0], { timeout: 1234 });
    expect(mocks.clients[0].listTools).toHaveBeenCalledWith(undefined, { timeout: 1234 });
  });

  it("reports the child's stderr in the last discovery error", async () => {
    mocks.servers = [{ id: 'fixture', name: 'Fixture', command: 'fixture', cwd: '/' }];
    mocks.listTools = async () => {
      mocks.transports[0].stderr.emit('language server failed to start\n');
      throw new Error('discovery failed');
    };
    await manager.warmup(['fixture']);
    const error = manager.lastError('fixture');
    expect(error).toContain('discovery failed');
    expect(error).toContain('language server failed to start');
    expect(manager.isReady('fixture')).toBe(false);
    expect(manager.getCachedTools('fixture')).toEqual([]);
  });

  it('releases the process after discovery when a tool host owns execution', async () => {
    mocks.servers = [{ id: 'fixture', name: 'Fixture', command: 'fixture', cwd: '/' }];
    const { setActiveToolHost } = await import('../../runtime/tool-host-handle.js');
    const previousChildFlag = process.env.SYNAX_AGENT_SESSION_CHILD;
    delete process.env.SYNAX_AGENT_SESSION_CHILD;
    setActiveToolHost({ socketPath: '/tmp/synax-test-tool-host.sock', token: 'test-token' });
    try {
      await manager.warmup(['fixture'], 'project-a', 'session-a');
      expect(mocks.clients[0].close).toHaveBeenCalledOnce();
      expect(mocks.transports[0].close).toHaveBeenCalledOnce();
      expect(manager.getCachedTools('fixture', 'project-a', 'session-a')).toEqual([
        expect.objectContaining({ name: 'echo' }),
      ]);
      expect(manager.isReady('fixture', 'project-a', 'session-a')).toBe(true);
      expect(manager.ownsConnections()).toBe(false);
    } finally {
      setActiveToolHost(null);
      if (previousChildFlag === undefined) delete process.env.SYNAX_AGENT_SESSION_CHILD;
      else process.env.SYNAX_AGENT_SESSION_CHILD = previousChildFlag;
    }
  });
});

it('starts independent MCP servers concurrently even when one discovery is stalled', async () => {
  mocks.servers = [{ id: 'slow', command: 'fixture' }, { id: 'fast', command: 'fixture' }];
  const pending = deferred<{ tools: Array<{ name: string }> }>();
  let calls = 0;
  mocks.listTools = () => ++calls === 1 ? pending.promise : Promise.resolve({ tools: [{ name: 'fast_tool' }] });
  let completed = false;
  const warming = manager.warmup(['slow', 'fast']).then(() => { completed = true; });
  try {
    await vi.waitFor(() => expect(manager.getCachedTools('fast')).toEqual([expect.objectContaining({ name: 'fast_tool' })]));
    expect(completed).toBe(false);
  } finally {
    pending.resolve({ tools: [{ name: 'slow_tool' }] });
    await warming;
  }
  expect(manager.getCachedTools('slow')).toEqual([expect.objectContaining({ name: 'slow_tool' })]);
});
