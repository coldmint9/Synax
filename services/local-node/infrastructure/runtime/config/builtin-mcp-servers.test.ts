import { BROWSER_MCP_ID } from '../../../../mcp/browser/browser-manifest.js'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  TERMINAL_USE_MCP_ID,
  SERENA_MCP_ID,
  builtinMcpServers,
  builtinMcpManifest,
  mergeBuiltinMcpServers,
  persistBuiltinMcpState,
  terminalUseServerScript,
} from './builtin-mcp-servers.js'
import {
  resetBuiltinPrefetchStates,
  setBuiltinPrefetchState,
} from './builtin-mcp-prefetch-state.js'
import type { McpServerConfig } from './config-types.js'
import { publishHostOrigin } from '../host-origin.js'

let base: string
let mcpResources: string


function writeBundledScript(root: string, name: string): string {
  const file = path.join(root, name, 'server.mjs')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, '// mcp\n', 'utf8')
  return file
}

function resolveIn(resourcesPath: string) {
  return {
    
    
    env: { DATA_ROOT: path.join(base, 'data') } as NodeJS.ProcessEnv,
    resourcesPath,
    cwd: path.join(base, 'empty'),
    pythonRuntime: '/opt/python3',
    uvRuntime: '/opt/uvx',
  }
}

beforeEach(() => {
  base = fs.mkdtempSync(path.join(os.tmpdir(), 'synax-mcp-resources-'))
  mcpResources = path.join(base, 'mcp')
  process.env.SYNAX_MCP_PREFETCH_STATE_DIR = path.join(base, 'prefetch')
})

afterEach(() => {
  resetBuiltinPrefetchStates()
  delete process.env.SYNAX_MCP_PREFETCH_STATE_DIR
  fs.rmSync(base, { recursive: true, force: true })
})

describe('builtinMcpServers', () => {
  it('ships Serena with a pinned launch, Browser, and Terminal Use', () => {
    const servers = builtinMcpServers(resolveIn(base))

    expect(servers.map((server) => server.id)).toEqual([
      SERENA_MCP_ID,
      BROWSER_MCP_ID,
      TERMINAL_USE_MCP_ID,
    ])
    const browser = servers.find(({ id }) => id === BROWSER_MCP_ID)
    expect(browser).toMatchObject({
      name: 'browser',
      command: process.execPath,
      enabled: true,
      env: { ELECTRON_RUN_AS_NODE: '1', SYNAX_MCP_SESSION_ID: '' },
    })
    expect(browser?.callTimeoutMs).toBeGreaterThan(120_000)
    expect(servers[0]).toMatchObject({
      name: 'serena',
      command: '/opt/uvx',
      cwd: '${workspaceFolder}',
      builtin: true,
      enabled: true,
      startupTimeoutMs: 240_000,
      callTimeoutMs: 300_000,
    })
    expect(servers[0].args).toEqual([
      '--from',
      'serena-agent==2.1.0',
      'serena',
      'start-mcp-server',
      '--project',
      '${workspaceFolder}',
      '--context',
      'ide',
      '--agent-interface',
      'tools',
      '--enable-web-dashboard',
      'False',
      '--open-web-dashboard',
      'False',
      '--log-level',
      'WARNING',
      '--tool-timeout',
      '235',
    ])
  })





  it('reports uv-dependent rows as unavailable without a launcher', () => {
    const servers = builtinMcpServers({ ...resolveIn(base), uvRuntime: null })
    expect(servers.find((server) => server.id === SERENA_MCP_ID)).toMatchObject({
      command: '',
      enabled: false,
      unavailableReason: expect.stringContaining('uv'),
    })
  })

  it('keeps Serena enabled by default once the background install is ready', () => {
    setBuiltinPrefetchState(SERENA_MCP_ID, {
      status: 'ready',
      startedAt: 1,
      finishedAt: 2,
    })
    const [serena] = mergeBuiltinMcpServers([], resolveIn(base)).filter(
      (server) => server.id === SERENA_MCP_ID,
    )
    expect(serena).toMatchObject({ enabled: true, enabledIntent: true })
    expect(serena.preparing).toBeUndefined()
  })

  it('holds Serena unmounted while the background install is running', () => {
    setBuiltinPrefetchState(SERENA_MCP_ID, { status: 'pending', startedAt: 1 })
    const [serena] = mergeBuiltinMcpServers([], resolveIn(base)).filter(
      (server) => server.id === SERENA_MCP_ID,
    )
    expect(serena).toMatchObject({
      enabled: false,
      enabledIntent: true,
      preparing: true,
    })
  })

  it('waits for the background install in production before enabling', () => {
    const previous = process.env.NODE_ENV
    process.env.NODE_ENV = 'development'
    try {
      const before = mergeBuiltinMcpServers([], resolveIn(base)).find(
        (server) => server.id === SERENA_MCP_ID,
      )
      expect(before).toMatchObject({
        preparing: true,
        enabled: false,
        enabledIntent: true,
      })
      setBuiltinPrefetchState(SERENA_MCP_ID, {
        status: 'ready',
        startedAt: 1,
        finishedAt: 2,
      })
      const after = mergeBuiltinMcpServers([], resolveIn(base)).find(
        (server) => server.id === SERENA_MCP_ID,
      )
      expect(after).toMatchObject({ enabled: true, enabledIntent: true })
    } finally {
      process.env.NODE_ENV = previous
    }
  })

  it('reports a failed background install and keeps the enable intent', () => {
    setBuiltinPrefetchState(SERENA_MCP_ID, {
      status: 'failed',
      error: 'offline',
      startedAt: 1,
      finishedAt: 2,
    })
    const [serena] = mergeBuiltinMcpServers([], resolveIn(base)).filter(
      (server) => server.id === SERENA_MCP_ID,
    )
    expect(serena).toMatchObject({
      enabled: false,
      enabledIntent: true,
      unavailableReason: expect.stringContaining('offline'),
    })
  })
})


describe('builtin terminal-use', () => {
  const HOST_ORIGIN = 'http://127.0.0.1:43123'

  function terminalOptions() {
    return {
      ...resolveIn(base),
      env: {
        DATA_ROOT: path.join(base, 'data'),
        SYNAX_TERMINAL_HOST_ORIGIN: HOST_ORIGIN,
      } as NodeJS.ProcessEnv,
    }
  }

  function terminalRow(options: Parameters<typeof builtinMcpServers>[0] = terminalOptions()) {
    const terminal = builtinMcpServers(options).find(
      (server) => server.id === TERMINAL_USE_MCP_ID,
    )
    if (!terminal) throw new Error('builtin terminal-use row is missing')
    return terminal
  }

  it('runs the bundled script on the runtime binary with its own origin env', () => {
    const script = writeBundledScript(mcpResources, 'terminal-use')
    const terminal = terminalRow()

    expect(terminal).toMatchObject({
      name: 'terminal-use',
      description: expect.stringContaining('可视化终端'),
      command: process.execPath,
      args: [script],
      builtin: true,
      enabled: true,
      enabledIntent: true,
      startupTimeoutMs: 20_000,
    })
    
    expect(terminal.env).toEqual({
      ELECTRON_RUN_AS_NODE: '1',
      SYNAX_TERMINAL_USE_HOST_ORIGIN: HOST_ORIGIN,
      SYNAX_DATA_ROOT: path.join(base, 'data'),
      SYNAX_MCP_SESSION_ID: '',
    })
  })

  it('keeps the call ceiling above the terminal_wait long-poll limit', () => {
    writeBundledScript(mcpResources, 'terminal-use')
    const terminal = terminalRow()
    
    expect(terminal.callTimeoutMs).toBe(130_000)
    expect(terminal.callTimeoutMs).toBeGreaterThan(120_000)
    expect(terminal.startupTimeoutMs).toBe(20_000)
  })

  it('resolves the bundled script through the shared resource roots', () => {
    const script = writeBundledScript(mcpResources, 'terminal-use')
    expect(terminalUseServerScript(terminalOptions())).toBe(script)
    expect(
      terminalUseServerScript({ env: { SYNAX_MCP_RESOURCES: mcpResources } }),
    ).toBe(script)
  })

  it('explains a missing script instead of advertising a launch', () => {
    const servers = builtinMcpServers({
      ...terminalOptions(),
      resourcesPath: path.join(base, 'missing'),
    })
    expect(servers.find((server) => server.id === TERMINAL_USE_MCP_ID)).toMatchObject({
      command: '',
      enabled: false,
      builtin: true,
      unavailableReason: expect.stringContaining('terminal-use'),
    })
  })

  it('ships a preview manifest for all eleven tools with the read-only flags', () => {
    const manifest = builtinMcpManifest(TERMINAL_USE_MCP_ID)
    expect(manifest).toBeDefined()
    expect(manifest!.tools.map((tool) => tool.name)).toEqual([
      'terminal_open',
      'terminal_list',
      'terminal_info',
      'terminal_read',
      'terminal_write',
      'terminal_run',
      'terminal_wait',
      'terminal_resize',
      'terminal_interrupt',
      'terminal_close',
      'terminal_secret_bind',
    ])
    const readOnly = manifest!.tools
      .filter((tool) => tool.readOnly === true)
      .map((tool) => tool.name)
    expect(readOnly).toEqual([
      'terminal_list',
      'terminal_info',
      'terminal_read',
      'terminal_wait',
    ])
    
    const summaries = manifest!.tools.map((tool) => tool.summary).join(' ').toLowerCase()
    for (const forbidden of ['password', 'passphrase', 'otp'])
      expect(summaries).not.toContain(forbidden)
  })

  it('is on by default and persists only its enable flag', () => {
    writeBundledScript(mcpResources, 'terminal-use')
    const [terminal] = mergeBuiltinMcpServers([], terminalOptions()).filter(
      (server) => server.id === TERMINAL_USE_MCP_ID,
    )
    expect(terminal).toMatchObject({
      enabled: true,
      enabledIntent: true,
      command: process.execPath,
    })
    expect(persistBuiltinMcpState([terminal])).toEqual([
      { id: TERMINAL_USE_MCP_ID, name: 'terminal-use', command: '', enabled: true },
    ])
  })
})

describe('project settings integration', () => {
  it('adds built-in servers to every project and keeps the stored enable flag', () => {
    writeBundledScript(mcpResources, 'terminal-use')
    const persisted: McpServerConfig[] = [
      { id: 'user-server', name: 'mine', command: 'npx', args: ['mine'] },
      { id: SERENA_MCP_ID, name: 'serena', command: '', enabled: false },
    ]
    const merged = mergeBuiltinMcpServers(persisted, resolveIn(base))
    expect(merged.map((server) => server.id)).toEqual([
      SERENA_MCP_ID,
      BROWSER_MCP_ID,
      TERMINAL_USE_MCP_ID,
      'user-server',
    ])
    expect(merged[0]).toMatchObject({ command: '/opt/uvx', enabled: false })
    expect(merged.find(({ id }) => id === TERMINAL_USE_MCP_ID)).toMatchObject({ command: process.execPath, enabled: true })
    expect(merged.at(-1)).toMatchObject({ command: 'npx', args: ['mine'] })
  })


  it('persists one stub per built-in even when the input repeats it', () => {
    const stored = persistBuiltinMcpState([
      {
        id: SERENA_MCP_ID,
        name: 'serena',
        command: 'python3',
        builtin: true,
        enabled: false,
      },
      {
        id: SERENA_MCP_ID,
        name: 'serena',
        command: '',
        enabled: true,
      },
      {
        id: 'user-server',
        name: 'mine',
        command: 'npx',
        enabledIntent: false,
      },
    ])
    expect(stored).toEqual([
      {
        id: SERENA_MCP_ID,
        name: 'serena',
        command: '',
        enabled: true,
      },
      { id: 'user-server', name: 'mine', command: 'npx' },
    ])
  })

  it('ignores removed built-ins on read and drops them on save', () => {
    const activeState = { id: SERENA_MCP_ID, name: 'serena', command: '', enabled: true }
    const userServer = {
      id: 'builtin-user-server',
      name: 'mine',
      command: '',
      transport: 'http',
      url: 'https://mcp.example.com',
    } satisfies McpServerConfig
    const persisted: McpServerConfig[] = [
      activeState,
      { id: 'builtin-removed', name: 'removed', command: '', enabled: true },
      { id: 'builtin-retired', name: 'retired', command: 'old-launcher', builtin: true },
      userServer,
    ]
    const merged = mergeBuiltinMcpServers(persisted, resolveIn(base))
    expect(merged.map((server) => server.id)).toEqual([
      SERENA_MCP_ID,
      BROWSER_MCP_ID,
      TERMINAL_USE_MCP_ID,
      userServer.id,
    ])
    expect(persistBuiltinMcpState(persisted)).toEqual([activeState, userServer])
  })

  it('stays stable across repeated list -> save -> list cycles', () => {
    const options = resolveIn(base)
    let servers: McpServerConfig[] = [
      { id: 'user-server', name: 'mine', command: 'npx', args: ['mine'] },
    ]
    const snapshots: string[][] = []
    for (let cycle = 0; cycle < 3; cycle++) {
      servers = mergeBuiltinMcpServers(persistBuiltinMcpState(servers), options)
      snapshots.push(servers.map((server) => server.id))
    }

    expect(snapshots[0]).toEqual([
      SERENA_MCP_ID,
      BROWSER_MCP_ID,
      TERMINAL_USE_MCP_ID,
      'user-server',
    ])
    expect(snapshots[1]).toEqual(snapshots[0])
    expect(snapshots[2]).toEqual(snapshots[0])
    expect(
      persistBuiltinMcpState(servers).filter(
        (server) => server.id !== 'user-server',
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: SERENA_MCP_ID, command: '' }),
        expect.objectContaining({ id: BROWSER_MCP_ID, command: '' }),
        expect.objectContaining({ id: TERMINAL_USE_MCP_ID, command: '' }),
      ]),
    )
  })



  it('never lets persisted built-in launch config shadow the live definition', () => {
    const merged = mergeBuiltinMcpServers(
      [
        {
          id: SERENA_MCP_ID,
          name: 'serena',
          command: '/old/uvx',
          args: ['old-package'],
          env: { STALE: '1' },
          enabled: true,
        },
      ],
      resolveIn(base),
    )

    const serena = merged.find((server) => server.id === SERENA_MCP_ID)
    expect(serena).toMatchObject({
      command: '/opt/uvx',
      enabled: true,
      startupTimeoutMs: 240_000,
      callTimeoutMs: 300_000,
    })
    expect(serena?.env).toEqual({ UV_HTTP_TIMEOUT: '120', NO_COLOR: '1' })
  })

  it('does not let an id-only stub override the current default', () => {
    const merged = mergeBuiltinMcpServers(
      [{ id: SERENA_MCP_ID, name: 'serena', command: '' }],
      resolveIn(base),
    )
    expect(merged.find((server) => server.id === SERENA_MCP_ID)).toMatchObject({
      enabled: true,
      enabledIntent: true,
    })
  })
})

describe('shipped MCP capability previews', () => {
  it('ships unique, bounded summaries for the curated built-ins', () => {
    for (const id of [SERENA_MCP_ID, BROWSER_MCP_ID, TERMINAL_USE_MCP_ID]) {
      const manifest = builtinMcpManifest(id)
      expect(manifest, id).toBeDefined()
      expect(manifest!.revision).toBeGreaterThan(0)
      expect(manifest!.tools.length).toBeGreaterThan(0)
      const names = manifest!.tools.map((tool) => tool.name)
      expect(new Set(names).size, id).toBe(names.length)
      for (const tool of manifest!.tools) {
        expect(tool.name, id).toMatch(/^[A-Za-z0-9._:-]{1,96}$/)
        expect(tool.summary.length, tool.name).toBeLessThanOrEqual(100)
      }
    }
  })

  it('leaves an unknown server without a shipped manifest', () => {
    expect(builtinMcpManifest('builtin-removed')).toBeUndefined()
  })
})
