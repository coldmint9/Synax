import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  session: {
    id: 'session-a',
    projectId: 'project-a',
    mcpServerIds: [] as string[],
    permissionRules: [] as Array<{
      gate: string;
      pattern: string;
      action: string;
    }>,
  },
  updateSession: vi.fn(),
  warmup: vi.fn(async () => {}),
  probe: vi.fn(
    async (): Promise<{
      ok: boolean;
      tools: Array<{ name: string; description?: string }>;
    }> => ({ ok: true, tools: [] }),
  ),
  closeServer: vi.fn(),
  retryAfterMs: vi.fn((): number | undefined => undefined),
  tools: [] as Array<{ name: string; description?: string }>,
  ready: true,
  lastError: vi.fn((): string | undefined => undefined),
  enabled: vi.fn(),
  capabilityView: {
    capabilities: 'unknown' as 'unknown' | 'known',
    source: 'none' as 'none' | 'live' | 'manifest' | 'shipped',
    count: 0,
    tools: [] as Array<{ name: string; summary: string; readOnly?: true }>,
    truncated: false,
  },
  catalog: [] as Array<{
    id: string;
    name: string;
    command: string;
    args?: string[];
    enabled?: boolean;
    description?: string;
    transport?: string;
    url?: string;
    unavailableReason?: string;
  }>,
}));

vi.mock('../session-store.js', () => ({
  agentRuntimeStore: {
    getSession: () => mocks.session,
    updateSession: (_id: string, patch: { mcpServerIds?: string[] }) => {
      mocks.updateSession(patch);
      mocks.session.mcpServerIds = patch.mcpServerIds ?? [];
      return mocks.session;
    },
  },
}));
vi.mock('../../../infrastructure/mcp/effective-mcp-servers.js', () => ({
  effectiveMcpServers: () => mocks.catalog,
  enabledMcpServers: () => mocks.enabled(),
}));
vi.mock('../../../infrastructure/mcp/mcp-client-manager.js', () => ({
  mcpClientManager: {
    warmup: mocks.warmup,
    probe: mocks.probe,
    closeServer: mocks.closeServer,
    getCachedTools: () => mocks.tools,
    isReady: () => mocks.ready,
    lastError: mocks.lastError,
    retryAfterMs: mocks.retryAfterMs,
  },
  mcpLaunchIdentityConfig: (config: unknown) => config,
  mcpToolId: (serverId: string, toolName: string) =>
    `mcp.${serverId.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 96)}.${toolName
      .replace(/[^a-zA-Z0-9._:-]/g, '_')
      .slice(0, 96)}`,
}));
vi.mock('../../../infrastructure/mcp/mcp-capability-view.js', () => ({
  capabilityViewForServer: () => mocks.capabilityView,
  boundCapabilityView: (
    view: typeof mocks.capabilityView,
    maxTools: number,
  ) => {
    const tools = view.tools.slice(0, maxTools);
    return {
      ...view,
      tools,
      truncated: Math.max(0, view.count - tools.length),
    };
  },
}));
vi.mock('../../../infrastructure/mcp/mcp-tool-manifest.js', () => ({
  mcpManifestIdentity: () => 'identity-a',
  mcpManifestsEnabled: () => process.env.SYNAX_MCP_MANIFESTS !== '0',
  redactManifestText: (value: string) => value,
  sanitizeManifestToolName: (value: string) =>
    value.replace(/[^a-zA-Z0-9._:-]/g, '_').slice(0, 96),
}));

import {
  mcpDisableTool,
  mcpEnableTool,
  mcpInspectTool,
  mcpListTool,
  resetMcpInspectionStateForTest,
} from './mcp.js';

const input = (args: unknown) => ({
  sessionId: 'session-a',
  runId: null,
  stepId: null,
  toolCallId: 'call-1',
  toolId: 'mcp.enable',
  category: 'context' as const,
  mutability: 'read' as const,
  args,
});

beforeEach(() => {
  vi.clearAllMocks();
  resetMcpInspectionStateForTest();
  mocks.session.mcpServerIds = [];
  mocks.session.permissionRules = [];
  mocks.tools = [{ name: 'search', description: 'Search docs' }];
  mocks.ready = true;
  mocks.lastError.mockReturnValue(undefined);
  mocks.retryAfterMs.mockReturnValue(undefined);
  mocks.capabilityView = {
    capabilities: 'unknown',
    source: 'none',
    count: 0,
    tools: [],
    truncated: false,
  };
  mocks.probe.mockResolvedValue({ ok: true, tools: [] });
  mocks.catalog = [
    {
      id: 'docs',
      name: 'Docs',
      command: '/opt/synax/bin/run-docs',
      args: ['--api-key', 'sk-live-secret'],
      enabled: true,
    },
    { id: 'broken', name: 'Broken', command: 'run-broken', enabled: true },
    {
      id: 'off',
      name: 'Off',
      command: 'run-off',
      enabled: false,
      unavailableReason: 'Set the code knowledge token in Settings, or CODE_KB_TOKEN.',
    },
  ];
  mocks.enabled.mockReturnValue([mocks.catalog[0]]);
});

describe('MCP on-demand tools', () => {
  it('mounts an enabled server for this session and reports its tools', async () => {
    const result = await mcpEnableTool.execute(input({ serverId: 'docs' }));

    expect(mocks.updateSession).toHaveBeenCalledWith({
      mcpServerIds: ['docs'],
    });
    expect(mocks.warmup).toHaveBeenCalledWith(
      ['docs'],
      'project-a',
      'session-a',
      { force: true },
    );
    expect(result.displaySummary).toContain('Docs');
    expect(result.result).toMatchObject({
      server: { id: 'docs', name: 'Docs' },
      ready: true,
      tools: [{ id: 'mcp.docs.search', name: 'search' }],
    });
  });

  it('refuses a server that is not enabled in global settings', async () => {
    await expect(
      mcpEnableTool.execute(input({ serverId: 'off' })),
    ).rejects.toThrow(/not mountable/);
    expect(mocks.updateSession).not.toHaveBeenCalled();
  });

  it('unmounts and closes only the session mount', async () => {
    mocks.session.mcpServerIds = ['docs', 'other'];

    const result = await mcpDisableTool.execute(input({ serverId: 'docs' }));

    expect(mocks.updateSession).toHaveBeenCalledWith({
      mcpServerIds: ['other'],
    });
    expect(mocks.closeServer).toHaveBeenCalledWith(
      'docs',
      'project-a',
      'session-a',
    );
    expect(result.displaySummary).toContain('docs');
  });

  it('lists the global catalog with mount state, readiness and errors', async () => {
    mocks.session.mcpServerIds = ['docs'];

    const result = await mcpListTool.execute(input({}));
    const servers = (result.result as { servers: Array<Record<string, unknown>> })
      .servers;

    expect(servers).toEqual([
      expect.objectContaining({
        id: 'docs',
        mounted: true,
        ready: true,
        toolCount: 1,
        description: 'run-docs',
      }),
      expect.objectContaining({
        id: 'broken',
        mounted: false,
        ready: false,
        toolCount: 0,
        description: 'run-broken',
      }),
      expect.objectContaining({
        id: 'off',
        enabled: false,
        mounted: false,
        ready: false,
        error: 'Set the code knowledge token in Settings, or CODE_KB_TOKEN.',
      }),
    ]);
    
    expect(mocks.warmup).not.toHaveBeenCalled();
  });

  it("reports a mounted server's discovery failure", async () => {
    mocks.session.mcpServerIds = ['docs'];
    mocks.ready = false;
    mocks.lastError.mockReturnValue('spawn uvx ENOENT');

    const result = await mcpListTool.execute(input({}));
    const servers = (result.result as { servers: Array<Record<string, unknown>> })
      .servers;

    expect(servers[0]).toMatchObject({
      id: 'docs',
      mounted: true,
      ready: false,
      error: 'spawn uvx ENOENT',
    });
    expect(mocks.lastError).toHaveBeenCalledWith('docs', 'project-a', 'session-a');
  });

  it('never exposes launch arguments or the full executable path', async () => {
    mocks.session.mcpServerIds = ['docs'];

    const result = await mcpListTool.execute(input({}));
    const serialized = JSON.stringify(result.result);
    const servers = (result.result as { servers: Array<Record<string, unknown>> })
      .servers;

    expect(serialized).not.toContain('sk-live-secret');
    expect(serialized).not.toContain('--api-key');
    expect(serialized).not.toContain('/opt/synax/bin/run-docs');
    expect(servers[0]).not.toHaveProperty('args');
    expect(servers[0]?.description).toBe('run-docs');
  });

  it('returns the discovery error from mcp.enable when the server is not ready', async () => {
    mocks.ready = false;
    mocks.lastError.mockReturnValue('spawn uvx ENOENT');

    const result = await mcpEnableTool.execute(input({ serverId: 'docs' }));

    expect(mocks.updateSession).toHaveBeenCalledWith({
      mcpServerIds: ['docs'],
    });
    expect(mocks.lastError).toHaveBeenCalledWith('docs', 'project-a', 'session-a');
    expect(result.result).toMatchObject({
      server: { id: 'docs', name: 'Docs' },
      ready: false,
      error: 'spawn uvx ENOENT',
      tools: [{ id: 'mcp.docs.search', name: 'search' }],
    });
    expect(result.displaySummary).toContain('not ready');
    expect(result.displaySummary).toContain('spawn uvx ENOENT');
    expect(result.artifacts[0]).toMatchObject({
      summary: expect.stringContaining('spawn uvx ENOENT'),
    });
  });

  it('refuses an unknown server id with a distinct message', async () => {
    await expect(
      mcpEnableTool.execute(input({ serverId: 'missing' })),
    ).rejects.toThrow(/not configured/);
  });

  it('returns a bounded capability summary for one server', async () => {
    mocks.capabilityView = {
      capabilities: 'known',
      source: 'manifest',
      count: 30,
      tools: Array.from({ length: 30 }, (_, index) => ({
        name: `tool_${index}`,
        summary: 'x'.repeat(80),
      })),
      truncated: false,
    };

    const result = await mcpListTool.execute(input({ serverId: 'docs' }));
    const [row] = (result.result as { servers: Array<Record<string, unknown>> })
      .servers;

    expect(row).toMatchObject({
      id: 'docs',
      capabilities: 'known',
      capabilitySource: 'manifest',
      capabilityCount: 30,
      truncated: 10,
    });
    expect(row.tools).toHaveLength(20);
    expect((row.tools as Array<{ id: string }>)[0]?.id).toBe(
      'mcp.docs.tool_0',
    );
    expect(JSON.stringify(result.result).length).toBeLessThan(4000);
  });

  it('returns cached evidence from inspect without spawning', async () => {
    mocks.capabilityView = {
      capabilities: 'known',
      source: 'manifest',
      count: 2,
      tools: [
        { name: 'search', summary: 'Search docs' },
        { name: 'read', summary: 'Read docs' },
      ],
      truncated: false,
    };

    const result = await mcpInspectTool.execute(input({ serverId: 'docs' }));

    expect(mocks.probe).not.toHaveBeenCalled();
    expect(result.result).toMatchObject({
      capabilities: 'known',
      source: 'manifest',
      count: 2,
      spawned: false,
    });
  });

  it('does not spawn an inspection in a read-only session', async () => {
    mocks.session.permissionRules = [
      { gate: 'write', pattern: '*', action: 'deny' },
    ];

    const result = await mcpInspectTool.execute(input({ serverId: 'docs' }));

    expect(mocks.probe).not.toHaveBeenCalled();
    expect(result.result).toMatchObject({
      spawned: false,
      errorKind: 'read_only',
    });
  });

  it('spawns one discovery-only inspection and reports the capture', async () => {
    mocks.probe.mockImplementation(async () => {
      mocks.capabilityView = {
        capabilities: 'known',
        source: 'manifest',
        count: 1,
        tools: [{ name: 'search', summary: 'Search docs' }],
        truncated: false,
      };
      return { ok: true, tools: [{ name: 'search', description: 'Search docs' }] };
    });

    const result = await mcpInspectTool.execute(
      input({ serverId: 'docs', force: true }),
    );

    expect(mocks.probe).toHaveBeenCalledTimes(1);
    expect(mocks.probe).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'docs' }),
      { captureManifest: true, source: 'probe' },
    );
    expect(result.result).toMatchObject({
      capabilities: 'known',
      spawned: true,
      count: 1,
    });
  });

  it('reports a disabled server without spawning an inspection', async () => {
    const result = await mcpInspectTool.execute(input({ serverId: 'off' }));

    expect(mocks.probe).not.toHaveBeenCalled();
    expect(result.result).toMatchObject({
      spawned: false,
      errorKind: 'unavailable',
    });
  });

  it('does not spawn an inspection for an already mounted server', async () => {
    mocks.session.mcpServerIds = ['docs'];

    const result = await mcpInspectTool.execute(
      input({ serverId: 'docs', force: true }),
    );

    expect(mocks.probe).not.toHaveBeenCalled();
    expect(result.result).toMatchObject({
      server: { id: 'docs', mounted: true },
      spawned: false,
    });
  });

  it('rate-limits forced mount retries', async () => {
    for (let attempt = 0; attempt < 4; attempt += 1)
      await mcpEnableTool.execute(input({ serverId: 'docs' }));

    const options = (
      mocks.warmup.mock.calls as unknown as Array<
        [string[], string, string, { force: boolean }]
      >
    ).map((call) => call[3]);

    expect(options.slice(0, 3)).toEqual([
      { force: true },
      { force: true },
      { force: true },
    ]);
    expect(options[3]).toEqual({ force: false });
  });

  it('honours the manifest kill switch', async () => {
    const previous = process.env.SYNAX_MCP_MANIFESTS;
    process.env.SYNAX_MCP_MANIFESTS = '0';
    try {
      const result = await mcpInspectTool.execute(
        input({ serverId: 'docs', force: true }),
      );

      expect(mocks.probe).not.toHaveBeenCalled();
      expect(result.result).toMatchObject({
        spawned: false,
        errorKind: 'disabled',
      });
    } finally {
      if (previous === undefined) delete process.env.SYNAX_MCP_MANIFESTS;
      else process.env.SYNAX_MCP_MANIFESTS = previous;
    }
  });

  it('bounds the full catalog to the model-facing size', async () => {
    mocks.catalog = Array.from({ length: 60 }, (_, index) => ({
      id: `server-${index}`,
      name: `Server ${index}`,
      command: `run-${index}`,
      description: 'A configured MCP server with a long description. '.repeat(3),
      enabled: true,
    }));

    const result = await mcpListTool.execute(input({}));

    expect(JSON.stringify(result.result).length).toBeLessThan(4000);
    expect(
      (result.result as { omitted: number }).omitted,
    ).toBeGreaterThan(0);
  });

  it('sanitizes tool names in the enable result', async () => {
    mocks.tools = [
      { name: `bad\nname${'x'.repeat(120)}`, description: 'x' },
    ];

    const result = await mcpEnableTool.execute(input({ serverId: 'docs' }));
    const [tool] = (result.result as {
      tools: Array<{ id: string; name: string }>;
    }).tools;

    expect(tool?.name).toMatch(/^[A-Za-z0-9._:-]{1,96}$/);
    expect(tool?.id).toMatch(/^mcp\.docs\.[A-Za-z0-9._:-]{1,96}$/);
  });

  it('bounds the enable result tool list', async () => {
    mocks.tools = Array.from({ length: 100 }, (_, index) => ({
      name: `tool_${index}`,
      description: 'x'.repeat(200),
    }));

    const result = await mcpEnableTool.execute(input({ serverId: 'docs' }));

    expect((result.result as { tools: unknown[] }).tools).toHaveLength(24);
    expect((result.result as { truncated: number }).truncated).toBe(76);
    expect(JSON.stringify(result.result).length).toBeLessThan(4000);
  });

  it('classifies mounting as a read so a read-only session can mount', () => {
    expect(mcpListTool.mutability).toBe('read');
    expect(mcpInspectTool.mutability).toBe('read');
    
    
    expect(mcpEnableTool.mutability).toBe('read');
    expect(mcpDisableTool.mutability).toBe('write');
  });
});
