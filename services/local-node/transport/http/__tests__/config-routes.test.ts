import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const refreshProviderContextLimits = vi.hoisted(() => vi.fn(async () => 0))

vi.mock('../../../modules/agent-runtime/analytics-service.js', () => ({
  refreshProviderContextLimits,
}))

describe('config routes', () => {
  it('saves and clears the optional supplier output limit', async () => {
    const { configRoutes } = await import('../config.js');
    for (const maxOutputTokens of [65_536, undefined]) {
      const response = await configRoutes.request('http://localhost/global', {
        method: 'PUT', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ providerConnections: { openai: { providerId: 'openai', baseUrl: 'https://api.example.test/v1', apiKey: 'fixture-key', extra: { kind: 'api', model: 'gpt-4o-mini', maxOutputTokens } } } }),
      });
      const body = await response.json();
      expect(response.status, JSON.stringify(body)).toBe(200);
      expect(body.config.providerConnections.openai.extra.maxOutputTokens).toBe(maxOutputTokens);
    }
  });

  it.each([0, -1, 1.5, 10_000_001, '8192'])('rejects invalid supplier output limit %j', async maxOutputTokens => {
    const { configRoutes } = await import('../config.js');
    const response = await configRoutes.request('http://localhost/global', {
      method: 'PUT', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ providerConnections: { openai: { providerId: 'openai', baseUrl: 'https://api.example.test/v1', apiKey: 'fixture-key', extra: { model: 'gpt-4o-mini', maxOutputTokens } } } }),
    });
    expect(response.status).toBe(400);
  });

  it('returns global provider list from config-store view', async () => {
    const { configRoutes } = await import('../config.js')
    const res = await configRoutes.request('http://localhost/global/providers')
    const body = await res.json()

    expect(res.status).toBe(200)
    expect(Array.isArray(body.providers)).toBe(true)
    expect(body.providers).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai',
          kind: 'api',
          models: expect.arrayContaining([
            expect.objectContaining({ id: 'gpt-4o-mini' }),
          ]),
        }),
      ]),
    )
  })

  it('returns 404 for removed provider-models legacy endpoint', async () => {
    const { configRoutes } = await import('../config.js')
    const missing = await configRoutes.request('http://localhost/global/providers/unknown/models')

    expect(missing.status).toBe(404)
  })

  it('persists the super coding pool, task routes and a full budget', async () => {
    const { configRoutes } = await import('../config.js')
    const superCoding = {
      models: [
        {
          id: 'openai/gpt-4o-mini',
          label: 'OpenAI · GPT-4o mini',
          enabled: true,
          tags: ['fast-edit', 'tool-use'],
        },
      ],
      routes: [{ taskTypes: ['implement'], model: 'openai/gpt-4o-mini' }],
      defaultModel: 'openai/gpt-4o-mini',
      maxNodes: 20,
      maxConcurrent: 12,
    }
    const saved = await configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ superCoding }),
    })
    expect(saved.status).toBe(200)
    expect((await saved.json()).config.superCoding).toEqual(superCoding)

    const read = await configRoutes.request('http://localhost/global')
    expect((await read.json()).config.superCoding).toEqual(superCoding)
  })

  it('rejects a super node budget outside the contract', async () => {
    const { configRoutes } = await import('../config.js')
    const res = await configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        superCoding: {
          models: [],
          routes: [],
          defaultModel: '',
          maxNodes: 3,
          maxConcurrent: 2,
        },
      }),
    })
    expect(res.status).toBe(400)
  })
})

it.each([
  { enabledAcpProviderIds: ['codex-acp'] },
  { defaultProviderId: 'cursor-acp' },
  { providers: [{ id: 'retired', label: 'Retired ACP', status: 'live', kind: 'acp', caps: { canFollowUp: true, canCancel: true }, models: [] }] },
])('rejects retired ACP configuration %j', async patch => {
  const { configRoutes } = await import('../config.js');
  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(patch),
  });
  expect(response.status).toBe(400);
});

it('excludes retired providers and connections when normalizing persisted settings', async () => {
  const { updateGlobalConfig, getGlobalConfigForRuntime } = await import('../../../infrastructure/runtime/config/config-store.js');
  updateGlobalConfig({ providers: [{ id: 'codex-acp', label: 'Old', kind: 'acp', status: 'live', caps: { canFollowUp: true, canCancel: true }, models: [] }],
    defaultProviderId: 'codex-acp', enabledAcpProviderIds: ['codex-acp'],
    providerConnections: { 'codex-acp': { providerId: 'codex-acp', extra: { kind: 'acp' } } } } as unknown as Parameters<typeof updateGlobalConfig>[0], 'migration-test');
  const current = getGlobalConfigForRuntime();
  expect(current.providers.every(provider => provider.kind === 'api')).toBe(true);
  expect(current.providerConnections).not.toHaveProperty('codex-acp');
  expect(current.defaultProviderId).toBe('openai');
  expect(current).not.toHaveProperty('enabledAcpProviderIds');
});

it('persists the local memory switch and reports it to the composition root', async () => {
  const { configRoutes } = await import('../config.js');
  const { readMemoryConfig } = await import('../../../composition/memory.js');

  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ memoryEnabled: false }),
  });
  const body = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(200);
  expect(body.config.memoryEnabled).toBe(false);
  expect(readMemoryConfig().mode).toBe('off');
});

it('accepts remote HTTP MCP servers in the global list', async () => {
  const { configRoutes } = await import('../config.js');
  const mcpServers = [
    { id: 'remote-docs', name: 'Remote Docs', transport: 'http', url: 'https://mcp.example.test/mcp', headers: { Authorization: 'Bearer fixture' } },
    { id: 'local-docs', name: 'Local Docs', command: 'npx', args: ['-y', 'docs-mcp'], env: { DOCS_TOKEN: 'fixture-env-secret' } },
    { id: 'builtin-serena', name: 'serena', command: '', builtin: true, enabled: true },
  ];
  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ mcpServers }),
  });
  const body = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(200);
  const remote = body.config.mcpServers.find((server: { id: string }) => server.id === 'remote-docs');
  expect(remote).toMatchObject({
    id: 'remote-docs',
    transport: 'http',
    command: '',
    url: 'https://mcp.example.test/mcp',
  });
  expect(remote.headers.Authorization).not.toContain('fixture');
  expect(JSON.stringify(body)).not.toContain('Bearer fixture');
  expect(JSON.stringify(body)).not.toContain('fixture-env-secret');
  const local = body.config.mcpServers.find((server: { id: string }) => server.id === 'local-docs');
  expect(local.env.DOCS_TOKEN).not.toContain('fixture-env-secret');
  const { readFileSync } = await import('node:fs');
  const { getGlobalConfigForRuntime, getGlobalConfigFilePath } = await import('../../../infrastructure/runtime/config/config-store.js');
  const stored = readFileSync(getGlobalConfigFilePath(), 'utf8');
  expect(stored).not.toContain('Bearer fixture');
  expect(stored).not.toContain('fixture-env-secret');
  expect(stored).toContain('enc:v1:');
  expect(
    getGlobalConfigForRuntime().mcpServers
      .find((server) => server.id === 'remote-docs')
      ?.headers?.Authorization,
  ).toBe('Bearer fixture');
  expect(
    getGlobalConfigForRuntime().mcpServers.find(
      (server) => server.id === 'local-docs',
    )?.env?.DOCS_TOKEN,
  ).toBe('fixture-env-secret');
  expect(body.config.mcpServers).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'local-docs', command: 'npx' }),
  ]));
});


it('rejects a remote MCP server without an endpoint', async () => {
  const { configRoutes } = await import('../config.js');
  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mcpServers: [{ id: 'remote', name: 'Remote', transport: 'http', url: '' }],
    }),
  });

  expect(response.status).toBe(400);
});

it('does not count built-in MCP servers against the user limit', async () => {
  const { configRoutes } = await import('../config.js');
  const userServers = (count: number) =>
    Array.from({ length: count }, (_, index) => ({
      id: `user-${index}`,
      name: `User ${index}`,
      command: 'npx',
      args: ['-y', 'mcp'],
    }));
  
  
  const { BUILTIN_MCP_SERVER_IDS, builtinMcpDefinition } = await import(
    '../../../infrastructure/runtime/config/builtin-mcp-servers.js'
  );
  const builtinIds = [...BUILTIN_MCP_SERVER_IDS].sort();
  
  const builtins = builtinIds.map((id) => ({
    id,
    name: builtinMcpDefinition(id)?.name ?? id,
    command: '',
    enabled: id !== 'builtin-serena',
  }));
  const put = (mcpServers: unknown[]) =>
    configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mcpServers }),
    });

  try {
    const atLimit = await put([...builtins, ...userServers(64)]);
    const atLimitBody = await atLimit.json();
    expect(atLimit.status, JSON.stringify(atLimitBody)).toBe(200);
    expect(
      atLimitBody.config.mcpServers
        .map((server: { id: string }) => server.id)
        .filter((id: string) => id.startsWith('builtin-'))
        .sort(),
    ).toEqual(builtinIds);

    const overLimit = await put([...builtins, ...userServers(65)]);
    expect(overLimit.status).toBe(400);

    const withoutBuiltins = await put(userServers(65));
    expect(withoutBuiltins.status).toBe(400);
  } finally {
    await put([]);
  }
});

it('persists a built-in enable intent while the server is unavailable', async () => {
  const { configRoutes } = await import('../config.js');
  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      mcpServers: [
        {
          id: 'builtin-serena',
          name: 'serena',
          command: '',
          enabled: false,
          enabledIntent: true,
        },
      ],
    }),
  });
  const body = await response.json();

  expect(response.status, JSON.stringify(body)).toBe(200);
  const server = body.config.mcpServers.find(
    (item: { id: string }) => item.id === 'builtin-serena',
  );
  expect(server.enabledIntent).toBe(true);

  const { getGlobalConfigForRuntime } = await import(
    '../../../infrastructure/runtime/config/config-store.js'
  );
  expect(
    getGlobalConfigForRuntime().mcpServers.find(
      (item) => item.id === 'builtin-serena',
    )?.enabledIntent,
  ).toBe(true);
});

it('does not duplicate built-in MCP rows after repeated saves', async () => {
  const { configRoutes } = await import('../config.js');
  const save = (mcpServers: unknown[]) =>
    configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ mcpServers }),
    });
  const builtinIds = (servers: Array<{ id: string }>) =>
    servers.filter((server) => server.id.startsWith('builtin-')).map((server) => server.id);

  const first = await save([]);
  const firstBody = await first.json();
  expect(first.status, JSON.stringify(firstBody)).toBe(200);

  const second = await save(firstBody.config.mcpServers);
  const secondBody = await second.json();
  expect(second.status, JSON.stringify(secondBody)).toBe(200);

  const third = await save(secondBody.config.mcpServers);
  const thirdBody = await third.json();
  expect(third.status, JSON.stringify(thirdBody)).toBe(200);

  expect(builtinIds(secondBody.config.mcpServers)).toEqual(
    builtinIds(firstBody.config.mcpServers),
  );
  expect(builtinIds(thirdBody.config.mcpServers)).toEqual(
    builtinIds(firstBody.config.mcpServers),
  );
  expect(new Set(builtinIds(thirdBody.config.mcpServers)).size).toBe(
    builtinIds(thirdBody.config.mcpServers).length,
  );
  expect(thirdBody.config.mcpServers).toHaveLength(
    firstBody.config.mcpServers.length,
  );
});

it('masks MCP discovery secrets in the HTTP response', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-discovery-route-'));
  const previousHome = process.env.HOME;
  const previousClaudeConfig = process.env.CLAUDE_CONFIG_DIR;
  const previousXdgConfig = process.env.XDG_CONFIG_HOME;
  try {
    fs.mkdirSync(path.join(root, '.claude'), { recursive: true });
    fs.writeFileSync(
      path.join(root, '.claude', 'settings.json'),
      JSON.stringify({
        mcpServers: {
          'secret-server': {
            command: 'npx',
            env: { API_TOKEN: 'route-discovery-secret' },
          },
          'secret-remote': {
            url: 'https://example.test/mcp',
            headers: { Authorization: 'Bearer route-discovery-header' },
          },
        },
      }),
    );
    process.env.HOME = root;
    delete process.env.CLAUDE_CONFIG_DIR;
    delete process.env.XDG_CONFIG_HOME;

    const { configRoutes } = await import('../config.js');
    const response = await configRoutes.request('http://localhost/mcp/discovery');
    const body = await response.json();

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(JSON.stringify(body)).not.toContain('route-discovery-secret');
    expect(JSON.stringify(body)).not.toContain('route-discovery-header');
    const server = body.servers.find(
      (item: { server: { name: string } }) => item.server.name === 'secret-server',
    );
    expect(server.server.env.API_TOKEN).toBeTruthy();
    expect(server.server.env.API_TOKEN).not.toBe('route-discovery-secret');
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousClaudeConfig === undefined) delete process.env.CLAUDE_CONFIG_DIR;
    else process.env.CLAUDE_CONFIG_DIR = previousClaudeConfig;
    if (previousXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = previousXdgConfig;
    fs.rmSync(root, { recursive: true, force: true });
  }
});

  it('round-trips the memory profile and correction switches through /global', async () => {
    const { configRoutes } = await import('../config.js')
    const put = await configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        memoryProfilesEnabled: true,
        memoryCorrectionsEnabled: true,
        memorySubjectId: 'profile-owner',
      }),
    })
    const putBody = await put.json()
    expect(put.status, JSON.stringify(putBody)).toBe(200)
    expect(putBody.config).toMatchObject({
      memoryProfilesEnabled: true,
      memoryCorrectionsEnabled: true,
      memorySubjectId: 'profile-owner',
    })

    const get = await configRoutes.request('http://localhost/global')
    const getBody = await get.json()
    expect(get.status).toBe(200)
    expect(getBody.config).toMatchObject({
      memoryProfilesEnabled: true,
      memoryCorrectionsEnabled: true,
      memorySubjectId: 'profile-owner',
    })
  })

  it('persists the experimental Flow entry switch', async () => {
    const { configRoutes } = await import('../config.js')
    const put = await configRoutes.request('http://localhost/global', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ flow: { enabled: true } }),
    })
    const putBody = await put.json()
    expect(put.status, JSON.stringify(putBody)).toBe(200)

    const get = await configRoutes.request('http://localhost/global')
    const getBody = await get.json()
    expect(get.status).toBe(200)
    expect(getBody.config.flow).toEqual({ enabled: true })
  })

it('refreshes measured session windows when a provider save changes one', async () => {
  const { configRoutes } = await import('../config.js')
  const current = await (await configRoutes.request('http://localhost/global')).json()
  const providers = current.config.providers.map(
    (provider: { models: Array<Record<string, unknown>> }) => ({
      ...provider,
      models: provider.models.map(model => ({ ...model, contextLimit: 1_000_000 })),
    }),
  )

  const response = await configRoutes.request('http://localhost/global', {
    method: 'PUT',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ providers }),
  })
  expect(response.status, JSON.stringify(await response.json())).toBe(200)

  
  await vi.waitFor(() => expect(refreshProviderContextLimits).toHaveBeenCalledTimes(1))
})
