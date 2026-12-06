import { beforeEach, expect, it, vi } from 'vitest';
import type { PermissionRule } from '../../../modules/agent-runtime/contracts.js';

const mocks = vi.hoisted(() => ({
  serverId: 'fixture',
  toolName: 'echo',
  builtin: false,
  enabled: true,
  callTool: vi.fn(async () => ({ ok: true, text: 'echoed' })),
  warmup: vi.fn(async () => {}),
  getCachedTools: vi.fn(() => [{ name: 'echo', inputSchema: { type: 'object' as const } }]),
  isReady: vi.fn(() => true),
  lastError: vi.fn((..._args: unknown[]): string | undefined => undefined),
  metadataWrites: vi.fn(),
  sessions: new Map<string, { projectId: string; sessionMetadata: Record<string, unknown> | null; permissionRules?: PermissionRule[] }>(),
}));

vi.mock('../../../modules/agent-runtime/turn-reference-state.js', () => ({ effectiveTurnMcpIds: () => [mocks.serverId] }));
vi.mock('../../../modules/agent-runtime/session-store.js', () => ({ agentRuntimeStore: {
  getSession: (id: string) => mocks.sessions.get(id) ?? { projectId: 'project-a', sessionMetadata: null },
  updateSessionMetadata: (id: string, patch: Record<string, unknown>) => {
    mocks.metadataWrites(id, patch);
    const session = mocks.sessions.get(id) ?? { projectId: 'project-a', sessionMetadata: null };
    session.sessionMetadata = { ...(session.sessionMetadata ?? {}), ...patch };
    mocks.sessions.set(id, session);
    return session;
  },
} }));
vi.mock('../../runtime/config/global-mcp-store.js', () => ({
  listGlobalMcpServers: () => [
    { id: mocks.serverId, name: mocks.serverId, command: 'run', enabled: mocks.enabled, builtin: mocks.builtin },
  ],
}));
vi.mock('../runtime-cua-config.js', () => ({ CUA_SERVER_ID: 'builtin-synax-computer-use', getRuntimeCuaConfig: () => null }));
vi.mock('../mcp-client-manager.js', async (importOriginal) => ({
  ...await importOriginal<typeof import('../mcp-client-manager.js')>(),
  mcpClientManager: {
    getCachedTools: mocks.getCachedTools,
    isReady: mocks.isReady,
    lastError: mocks.lastError,
    callTool: mocks.callTool,
    warmup: mocks.warmup,
  },
}));

import { mcpClientManager } from '../mcp-client-manager.js';
import { mcpSessionToolProvider, warmupMcpForSession } from '../mcp-session-tool-provider.js';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.serverId = 'fixture';
  mocks.toolName = 'echo';
  mocks.builtin = false;
  mocks.enabled = true;
  mocks.getCachedTools.mockImplementation(() => [{ name: mocks.toolName, inputSchema: { type: 'object' } }]);
  mocks.isReady.mockReturnValue(true);
  mocks.lastError.mockReturnValue(undefined);
  mocks.sessions.clear();
  mocks.sessions.set('session-a', { projectId: 'project-a', sessionMetadata: null });
  mocks.sessions.set('session-b', { projectId: 'project-a', sessionMetadata: null });
});

it('defers discovery finishing after a turn to the next context instead of queueing a stale worker write', async () => {
  let release!: () => void;
  mocks.warmup.mockImplementationOnce(() => new Promise<void>(resolve => { release = resolve; }));
  const warming = warmupMcpForSession('session-a');
  
  expect(mocks.metadataWrites).not.toHaveBeenCalled();
  release();
  await warming;
  expect(mocks.metadataWrites).not.toHaveBeenCalled();
  
  expect(mcpSessionToolProvider.getTools('session-a')).toHaveLength(1);
  expect(mocks.metadataWrites).toHaveBeenCalledExactlyOnceWith('session-a',
    expect.objectContaining({ mcpToolDefinitions: expect.objectContaining({ version: 1 }) }));
});

it('projects only exact built-in reads for a read-only session, regardless of advisory hints', async () => {
  mocks.serverId = 'builtin-serena';
  mocks.builtin = true;
  mocks.sessions.get('session-a')!.permissionRules = [{ gate: 'write', pattern: '*', action: 'deny' }];
  vi.mocked(mcpClientManager.getCachedTools).mockReturnValue([
    { name: 'find_symbol', inputSchema: { type: 'object' } },
    { name: 'find_declaration', readOnlyHint: true },
    { name: 'replace_symbol_body', readOnlyHint: true },
    { name: 'unknown_read', readOnlyHint: true },
  ]);
  expect(mcpSessionToolProvider.getTools('session-a').map(({ id, mutability }) => ({ id, mutability }))).toEqual([
    { id: 'mcp.builtin-serena.find_symbol', mutability: 'read' },
    { id: 'mcp.builtin-serena.find_declaration', mutability: 'read' },
  ]);
  await warmupMcpForSession('session-a');
  expect(mocks.warmup).toHaveBeenCalledExactlyOnceWith(['builtin-serena'], 'project-a', 'session-a');
  mocks.builtin = false;
  expect(mcpSessionToolProvider.getTools('session-a')).toEqual([]);
  await warmupMcpForSession('session-a');
  expect(mocks.warmup).toHaveBeenCalledTimes(1);
  mocks.builtin = true;
  mocks.enabled = false;
  expect(mcpSessionToolProvider.getTools('session-a')).toEqual([]);
  await warmupMcpForSession('session-a');
  expect(mocks.warmup).toHaveBeenCalledTimes(1);
});

it('maps server annotations onto the mutability the engine gates on', () => {
  
  
  vi.mocked(mcpClientManager.getCachedTools).mockReturnValue([
    { name: 'search', readOnlyHint: true, inputSchema: { type: 'object' } },
    { name: 'write_row', inputSchema: { type: 'object' } },
    { name: 'drop_table', destructiveHint: true, inputSchema: { type: 'object' } },
  ]);

  expect(
    mcpSessionToolProvider
      .getTools('session-a')
      .map(({ id, mutability }) => ({ id, mutability })),
  ).toEqual([
    { id: 'mcp.fixture.search', mutability: 'read' },
    
    { id: 'mcp.fixture.write_row', mutability: 'write' },
    
    
    { id: 'mcp.fixture.drop_table', mutability: 'task' },
  ]);
});

it.each([
  ['fixture', 'echo'],
  ['com.example.mcp', 'echo'],
  ['fixture', 'namespace/echo'],
  ['fixture', 'echo'.repeat(30)],
])('calls the original MCP target for server %s and tool %s', async (serverId, toolName) => {
  mocks.serverId = serverId;
  mocks.toolName = toolName;
  const [tool] = mcpSessionToolProvider.getTools('session-a');
  const args = { text: 'hello' };
  const abortSignal = new AbortController().signal;
  const result = await tool.execute({
    sessionId: 'session-a', runId: null, stepId: null, toolCallId: 'call-a',
    toolId: tool.id, category: tool.category, mutability: tool.mutability,
    args, abortSignal,
  });
  expect(result.result).toMatchObject({ ok: true, text: 'echoed' });
  expect(mocks.callTool).toHaveBeenCalledExactlyOnceWith(serverId, toolName, args, 'project-a', 'session-a', abortSignal, undefined);
});

it('reuses discovered tool schemas and refreshes them when discovery replaces a tool', () => {
  const discovered = { name: 'echo', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };
  const cached = vi.spyOn(mcpClientManager, 'getCachedTools').mockReturnValue([discovered]);
  try {
    const [first] = mcpSessionToolProvider.getTools('session-a');
    const [next] = mcpSessionToolProvider.getTools('session-b');
    expect(next.inputSchema).toBe(first.inputSchema);
    cached.mockReturnValue([{ ...discovered, inputSchema: { type: 'object', properties: { count: { type: 'number' } } } }]);
    const [updated] = mcpSessionToolProvider.getTools('session-a');
    expect(updated.inputSchema).not.toBe(first.inputSchema);
    expect(updated.inputSchema?.parse({ count: 2 })).toEqual({ count: 2 });
  } finally { cached.mockRestore(); }
});

it('restores the last discovered tools from the session after an MCP cache reset', () => {
  const discovered = { name: 'echo', title: 'Echo', description: 'Echo text', inputSchema: { type: 'object', properties: { text: { type: 'string' } } } };
  const cached = vi.spyOn(mcpClientManager, 'getCachedTools').mockReturnValue([discovered]);
  const ready = vi.spyOn(mcpClientManager, 'isReady').mockReturnValue(true);
  try {
    const [first] = mcpSessionToolProvider.getTools('session-a');
    expect(first.id).toBe('mcp.fixture.echo');
    const persisted = mocks.sessions.get('session-a')?.sessionMetadata?.mcpToolDefinitions;
    expect(persisted).toMatchObject({ version: 1, servers: { fixture: [{ name: 'echo' }] } });

    cached.mockReturnValue([]);
    ready.mockReturnValue(false);
    const [restored] = mcpSessionToolProvider.getTools('session-a');
    expect(restored.id).toBe(first.id);
    expect(restored.inputSchema?.parse({ text: 'hello' })).toEqual({ text: 'hello' });
  } finally {
    cached.mockRestore();
    ready.mockRestore();
  }
});

it('does not register persisted tools after this session discovery failed', () => {
  const persisted = {
    version: 1,
    servers: { fixture: [{ name: 'stale-tool' }] },
  };
  mocks.sessions.set('session-a', {
    projectId: 'project-a',
    sessionMetadata: { mcpToolDefinitions: persisted },
  });
  mocks.sessions.set('session-b', {
    projectId: 'project-a',
    sessionMetadata: { mcpToolDefinitions: persisted },
  });
  mocks.getCachedTools.mockReturnValue([]);
  mocks.isReady.mockReturnValue(false);
  mocks.lastError.mockImplementation((...args: unknown[]) =>
    args[2] === 'session-a' ? 'discovery failed\nMCP stderr:\nlanguage server failed to start' : undefined);

  expect(mcpSessionToolProvider.getTools('session-a')).toEqual([]);
  expect(mocks.metadataWrites).not.toHaveBeenCalled();
  
  expect(mcpSessionToolProvider.getTools('session-b').map((tool) => tool.id)).toEqual([
    'mcp.fixture.stale-tool',
  ]);
});
