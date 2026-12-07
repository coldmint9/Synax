import fs from 'node:fs'
import { createRequire } from 'node:module'
import { BROWSER_MCP_ID, BROWSER_TOOLS } from '../../../../mcp/browser/browser-manifest.js'
import terminalUseManifest from '../../../../../electron/resources/mcp/terminal-use/manifest.json' with { type: 'json' }
import { runtimeAsset } from '../runtime-paths.js'
import { wireToolDescription } from '../../../modules/agent-runtime/wire-description.js'
import os from 'node:os'
import path from 'node:path'
import type { McpServerConfig } from './config-types.js'
import type { ShippedMcpManifest } from '../../mcp/mcp-manifest-types.js'
import { resolveDataRoot } from '../data-root.js'
import {
  HOST_ORIGIN_ENV,
  normalizeHostOrigin,
  readPublishedHostOrigin,
} from '../host-origin.js'
import { builtinPrefetchState } from './builtin-mcp-prefetch-state.js'












export const SERENA_MCP_ID = 'builtin-serena'
export const TERMINAL_USE_MCP_ID = 'builtin-synax-terminal-use'


export const MCP_RESOURCES_ENV = 'SYNAX_MCP_RESOURCES'

const TERMINAL_USE_SCRIPT = ['terminal-use', 'server.mjs']
export const SERENA_MCP_PACKAGE = 'serena-agent==2.1.0'

export interface BuiltinMcpOptions {
  env?: NodeJS.ProcessEnv
  
  resourcesPath?: string
  cwd?: string
  
  pythonRuntime?: string
  
  uvRuntime?: string | null
}

export interface UvLaunch {
  command: string
  
  prefixArgs: string[]
}

function isFile(candidate: string): boolean {
  try {
    return fs.statSync(candidate).isFile()
  } catch {
    return false
  }
}

function isExecutable(candidate: string): boolean {
  try {
    if (!fs.statSync(candidate).isFile()) return false
    fs.accessSync(
      candidate,
      process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK,
    )
    return true
  } catch {
    return false
  }
}


export function mcpResourceRoots(options: BuiltinMcpOptions = {}): string[] {
  const env = options.env ?? process.env
  const roots: string[] = []
  const configured = env[MCP_RESOURCES_ENV]?.trim()
  if (configured && path.isAbsolute(configured)) roots.push(configured)
  const resources =
    options.resourcesPath ??
    (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (resources) roots.push(path.join(resources, 'mcp'))
  if (options.cwd) {
    roots.push(path.join(options.cwd, 'mcp'), path.join(options.cwd, 'electron', 'resources', 'mcp'))
  } else {
    roots.push(runtimeAsset(import.meta.url, '../../../../../electron/resources/mcp', 'mcp'))
  }
  return [...new Set(roots)]
}

function bundledServerScript(
  script: readonly string[],
  options: BuiltinMcpOptions,
): string | undefined {
  for (const root of mcpResourceRoots(options)) {
    const candidate = path.join(root, ...script)
    if (isFile(candidate)) return candidate
  }
  return undefined
}

export function terminalUseServerScript(
  options: BuiltinMcpOptions = {},
): string | undefined {
  return bundledServerScript(TERMINAL_USE_SCRIPT, options)
}



function toolchainDirectories(home = os.homedir()): string[] {
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, '.cargo', 'bin'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
    '/usr/bin',
  ]
}








export function resolveUvLaunch(options: BuiltinMcpOptions = {}): UvLaunch | undefined {
  const env = options.env ?? process.env
  if (options.uvRuntime === null) return undefined
  const injected = options.uvRuntime?.trim()
  if (injected) return { command: injected, prefixArgs: [] }
  const override = env.SYNAX_UVX?.trim() || env.SYNAX_UV?.trim()
  if (override) {
    if (!path.isAbsolute(override)) return undefined
    return override.endsWith(`${path.sep}uv`)
      ? { command: override, prefixArgs: ['tool', 'run'] }
      : { command: override, prefixArgs: [] }
  }
  const names = process.platform === 'win32' ? ['uvx.exe', 'uv.exe'] : ['uvx', 'uv']
  const directories = [
    ...(env.PATH ?? '').split(path.delimiter),
    ...toolchainDirectories(),
  ]
    .filter((entry) => entry && path.isAbsolute(entry))
  for (const name of names) {
    for (const directory of directories) {
      const candidate = path.join(directory, name)
      if (!isExecutable(candidate)) continue
      return {
        command: candidate,
        prefixArgs: name === 'uv.exe' || name === 'uv' ? ['tool', 'run'] : [],
      }
    }
  }
  return undefined
}

interface BuiltinMcpDefinition {
  id: string
  name: string
  description: string
  
  useWhen?: string
  resolve(options: BuiltinMcpOptions): {
    config: McpServerConfig
    available: boolean
    reason?: string
  }
}

function unavailable(
  base: McpServerConfig,
  reason: string,
): ReturnType<BuiltinMcpDefinition['resolve']> {
  return {
    config: {
      ...base,
      command: '',
      enabled: false,
      
      
      enabledIntent: base.enabled !== false,
      unavailableReason: reason,
    },
    available: false,
    reason,
  }
}


function internalHostServer(
  id: string, name: string, description: string,
  options: { originEnv: string; callTimeoutMs: number; sessionScoped?: boolean; useWhen?: string },
): BuiltinMcpDefinition {
  return {
    id, name, description,
    ...(options.useWhen ? { useWhen: options.useWhen } : {}),
    resolve(runtime) {
      const base: McpServerConfig = {
        id, name, description, command: '', builtin: true, enabled: true, enabledIntent: true,
        startupTimeoutMs: 20_000, callTimeoutMs: options.callTimeoutMs,
      }
      const script = bundledServerScript([name, 'server.mjs'], runtime)
      if (!script) return unavailable(base, `The bundled ${name} server script is missing.`)
      const source = runtime.env ?? process.env
      const dataRoot = resolveDataRoot(source)
      
      const origin = normalizeHostOrigin(source[HOST_ORIGIN_ENV]) ?? readPublishedHostOrigin(dataRoot)
      return {
        config: {
          ...base, command: process.execPath, args: [script],
          env: {
            ELECTRON_RUN_AS_NODE: '1', SYNAX_DATA_ROOT: dataRoot,
            ...(origin ? { [options.originEnv]: origin } : {}),
            ...(options.sessionScoped ? { SYNAX_MCP_SESSION_ID: '' } : {}),
          },
        },
        available: true,
      }
    },
  }
}

function browser(options: BuiltinMcpOptions): ReturnType<BuiltinMcpDefinition['resolve']> {
  const base: McpServerConfig = {
    id: BROWSER_MCP_ID, name: 'browser', description: 'Browser preview and testing with a session-scoped Chromium',
    command: '', builtin: true, enabled: true, enabledIntent: true,
    startupTimeoutMs: 20_000, callTimeoutMs: 150_000,
  }
  const entry = runtimeAsset(import.meta.url, '../../../../mcp/browser/server.ts', 'workers/browser-mcp.cjs')
  if (!isFile(entry)) return unavailable(base, 'The bundled browser MCP server is missing.')
  const args = import.meta.url ? ['--import', createRequire(import.meta.url).resolve('tsx'), entry] : [entry]
  const source = options.env ?? process.env
  const env: Record<string, string> = { ELECTRON_RUN_AS_NODE: '1', SYNAX_MCP_SESSION_ID: '' }
  for (const key of ['SYNAX_BROWSER_PATH', 'SYNAX_BROWSER_HEADLESS', 'PLAYWRIGHT_BROWSERS_PATH'] as const) {
    if (source[key] !== undefined) env[key] = source[key]
  }
  return { config: { ...base, command: process.execPath, args, env }, available: true }
}

function serena(options: BuiltinMcpOptions): ReturnType<BuiltinMcpDefinition['resolve']> {
  const base: McpServerConfig = {
    id: SERENA_MCP_ID,
    name: 'serena',
    description: 'First choice for reading and changing code: LSP symbols, references, diagnostics and safe edits',
    command: '',
    builtin: true,
    
    
    enabled: true,
    enabledIntent: true,
    cwd: '${workspaceFolder}',
    startupTimeoutMs: 240_000,
    callTimeoutMs: 300_000,
  }
  const uv = resolveUvLaunch(options)
  if (!uv) return unavailable(base, 'Install uv (uvx) to enable Serena.')
  const prefetch = builtinPrefetchState(SERENA_MCP_ID)
  if (prefetch?.status === 'failed')
    return unavailable(
      base,
      `Background download failed: ${prefetch.error ?? 'unknown error'}`,
    )
  
  
  const prefetchEnabled =
    process.env.SYNAX_MCP_PREFETCH !== '0' && process.env.NODE_ENV !== 'test'
  const preparing = prefetch
    ? prefetch.status === 'pending'
    : prefetchEnabled
  const config: McpServerConfig = {
    ...base,
    command: uv.command,
    args: [
        ...uv.prefixArgs,
        '--from',
        SERENA_MCP_PACKAGE,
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
      ],
      env: {
        UV_HTTP_TIMEOUT: '120',
        NO_COLOR: '1',
      },
  }
  return {
    config: preparing ? { ...config, preparing: true } : config,
    available: true,
  }
}









const BUILTIN_MCP_MANIFESTS: Readonly<Record<string, ShippedMcpManifest>> = {
  [SERENA_MCP_ID]: {
    revision: 1,
    tools: [
      { name: 'initial_instructions', summary: "Read Serena's operating manual before the first symbolic operation.", readOnly: true },
      { name: 'find_symbol', summary: 'Find a symbol by name path across the workspace.', readOnly: true },
      { name: 'find_declaration', summary: 'Find the declaration of a symbol used in an expression.', readOnly: true },
      { name: 'find_implementations', summary: 'List implementations of an interface or abstract method.', readOnly: true },
      { name: 'find_referencing_symbols', summary: 'Find references to a symbol with surrounding code.', readOnly: true },
      { name: 'get_symbols_overview', summary: 'List the symbols defined in a file or module.', readOnly: true },
      { name: 'get_diagnostics_for_file', summary: 'Read language-server diagnostics for a file.', readOnly: true },
      { name: 'rename_symbol', summary: 'Rename a symbol across the workspace.' },
      { name: 'replace_symbol_body', summary: "Replace a symbol's implementation by name path." },
      { name: 'insert_before_symbol', summary: 'Insert code before a symbol definition.' },
      { name: 'insert_after_symbol', summary: 'Insert code after a symbol definition.' },
      { name: 'list_memories', summary: 'List project memories stored by Serena.', readOnly: true },
      { name: 'read_memory', summary: 'Read one project memory.', readOnly: true },
      { name: 'write_memory', summary: 'Write a project memory.' },
      { name: 'edit_memory', summary: 'Edit a project memory by pattern.' },
      { name: 'rename_memory', summary: 'Rename or move a project memory.' },
      { name: 'delete_memory', summary: 'Delete a project memory.' },
      { name: 'onboarding', summary: 'Draft the first project memory set for a new repository.' },
    ],
  },
  [BROWSER_MCP_ID]: {
    revision: 1,
    tools: BROWSER_TOOLS.map(({ name, description, annotations }) => ({
      name, summary: wireToolDescription(description).slice(0, 100) || name, ...(annotations?.readOnlyHint ? { readOnly: true } : {}),
    })),
  },
  [TERMINAL_USE_MCP_ID]: {
    revision: terminalUseManifest.revision,
    tools: terminalUseManifest.tools.map(({ name, summary, readOnly }) => ({
      name, summary, ...(readOnly ? { readOnly: true as const } : {}),
    })),
  },
}

export function builtinMcpManifest(id: string): ShippedMcpManifest | undefined {
  return Object.hasOwn(BUILTIN_MCP_MANIFESTS, id) ? BUILTIN_MCP_MANIFESTS[id] : undefined
}


export function builtinMcpToolIsReadOnly(config: Pick<McpServerConfig, 'id' | 'builtin'>, toolName: string): boolean {
  return config.builtin === true &&
    builtinMcpManifest(config.id)?.tools.some(tool => tool.name === toolName && tool.readOnly === true) === true
}

const BUILTIN_MCP_DEFINITIONS: readonly BuiltinMcpDefinition[] = [
  {
    id: SERENA_MCP_ID, name: 'serena', description: 'First choice for reading and changing code (LSP symbols, references, diagnostics, safe edits)', resolve: serena,
    useWhen: 'Code in this workspace: where a symbol is defined or implemented, who calls it, call chains, impact of a change, rename, diagnostics, symbol-level edits',
  },
  {
    id: BROWSER_MCP_ID, name: 'browser', description: 'Browser preview and testing with a session-scoped Chromium', resolve: browser,
    useWhen: 'Open and test web pages or a local preview, inspect accessibility, console or network logs, and capture screenshots',
  },
  internalHostServer(TERMINAL_USE_MCP_ID, 'terminal-use', '可视化终端：SSH 远程长会话与本地/容器交互式终端',
    {
      
      originEnv: 'SYNAX_TERMINAL_USE_HOST_ORIGIN', callTimeoutMs: 130_000, sessionScoped: true,
      useWhen: 'Long-lived terminal interaction: SSH remote shell, container shell, REPL (psql/redis-cli), watch logs, keep cwd/env across commands',
    }),
]

export const BUILTIN_MCP_SERVER_IDS: ReadonlySet<string> = new Set(
  BUILTIN_MCP_DEFINITIONS.map((definition) => definition.id),
)

function isRemovedBuiltinMcpServer(server: McpServerConfig): boolean {
  return !isBuiltinMcpServerId(server.id) &&
    (server.builtin === true ||
      (server.id.startsWith('builtin-') && !server.command && !server.url))
}


export function builtinMcpRoutingHints(): ReadonlyArray<{ id: string; name: string; useWhen: string }> {
  return BUILTIN_MCP_DEFINITIONS.flatMap((definition) =>
    definition.useWhen
      ? [{ id: definition.id, name: definition.name, useWhen: definition.useWhen }]
      : [],
  )
}

export function builtinMcpDefinition(id: string): { id: string; name: string; description: string } | undefined {
  const definition = BUILTIN_MCP_DEFINITIONS.find((candidate) => candidate.id === id)
  return definition
    ? { id: definition.id, name: definition.name, description: definition.description }
    : undefined
}


export function builtinMcpServers(
  options: BuiltinMcpOptions = {},
): McpServerConfig[] {
  return BUILTIN_MCP_DEFINITIONS.map((definition) => {
    const resolved = definition.resolve(options)
    return {
      ...resolved.config,
      builtin: true,
    }
  })
}











export function mergeBuiltinMcpServers(
  servers: McpServerConfig[],
  options: BuiltinMcpOptions = {},
): McpServerConfig[] {
  const builtins = builtinMcpServers(options)
  const persisted = new Map(servers.map((server) => [server.id, server]))
  const merged = builtins.map((server) => {
    const override = persisted.get(server.id)
    const wantsEnabled =
      override?.enabledIntent !== undefined
        ? override.enabledIntent !== false
        : override?.enabled !== undefined
          ? override.enabled !== false
          : server.enabledIntent ?? server.enabled !== false
    return {
      ...server,
      enabled:
        server.unavailableReason || server.preparing ? false : wantsEnabled,
      enabledIntent: wantsEnabled,
    }
  })
  return [
    ...merged,
    ...servers.filter(
      (server) =>
        !isBuiltinMcpServerId(server.id) && !isRemovedBuiltinMcpServer(server),
    ),
  ]
}


export function persistBuiltinMcpState(
  servers: McpServerConfig[],
): McpServerConfig[] {
  const builtinIndexes = new Map<string, number>()
  const persisted: McpServerConfig[] = []
  for (const server of servers) {
    if (isRemovedBuiltinMcpServer(server)) continue
    if (!isBuiltinMcpServerId(server.id)) {
      if (server.enabledIntent === undefined) {
        persisted.push(server)
        continue
      }
      
      const { enabledIntent: _intent, ...rest } = server
      persisted.push(rest)
      continue
    }
    
    
    const stub: McpServerConfig = {
      id: server.id,
      name: server.name,
      command: '',
      enabled: server.enabledIntent ?? server.enabled !== false,
    }
    const existing = builtinIndexes.get(server.id)
    if (existing === undefined) {
      builtinIndexes.set(server.id, persisted.length)
      persisted.push(stub)
    } else {
      persisted[existing] = stub
    }
  }
  return persisted
}

export function isBuiltinMcpServerId(id: string): boolean {
  return BUILTIN_MCP_SERVER_IDS.has(id)
}
