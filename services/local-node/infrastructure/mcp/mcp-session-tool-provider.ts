import { browserToolId } from '../../../mcp/browser/browser-manifest.js';
import { bindValidatedAssets, getAsset } from '../../modules/agent-runtime/media-assets.js';
import { createHash } from 'node:crypto';
import { effectiveTurnMcpIds } from '../../modules/agent-runtime/turn-reference-state.js';
import { z } from 'zod/v4'
import { CUA_SERVER_ID, getRuntimeCuaConfig, getRuntimeCuaConnection } from './runtime-cua-config.js'
import {
  BUILTIN_COMPUTER_USE_TOOLS,
  COMPUTER_USE_TOOL_SURFACE_VERSION,
  readComputerUseToolsSnapshot,
} from './computer-use-tools-snapshot.js'
import { describeComputerUseStrategyMismatch, resolveComputerUseStrategy, type ComputerUseSettings } from '../../modules/computer-use/strategy.js'
import { canUseDirectFallback } from '../../modules/computer-use/fallback.js'
import type {
  RegisteredTool,
  SessionToolProvider,
  ToolExecutionInput,
  ToolExecutionResult,
} from '../../modules/agent-runtime/contracts.js'
import { effectiveMcpServers } from './effective-mcp-servers.js'
import { agentRuntimeStore } from '../../modules/agent-runtime/session-store.js'
import { logger } from '../runtime/logger.js'
import { outsideExecutionContext } from '../runtime/execution-context.js';
import { mcpClientManager, mcpToolId, type McpRuntimeToolDef } from './mcp-client-manager.js'
import { resolveEffectiveComputerUseSettings } from '../../modules/computer-use/effective-settings.js';
import { sessionAccess } from '../../modules/agent-runtime/permission-tiers.js';
import { builtinMcpManifest, builtinMcpToolIsReadOnly } from '../runtime/config/builtin-mcp-servers.js';

export const MCP_TOOL_PROVIDER_ID = 'synax-mcp'
const SUMMARY_LIMIT = 1200
const JEV_OBSERVATION_TOOLS = new Set(['list_apps', 'list_windows', 'get_window_state', 'get_accessibility_tree', 'get_desktop_state', 'get_screen_size']);
const PERSISTED_MCP_TOOLS_VERSION = 1;
const PERSISTED_MCP_TOOLS_KEY = 'mcpToolDefinitions';
const MAX_PERSISTED_TOOLS_PER_SERVER = 256;
const MAX_PERSISTED_TOOL_BYTES = 16 * 1024;
const MAX_PERSISTED_SERVER_BYTES = 128 * 1024;
const MAX_PERSISTED_TOTAL_BYTES = 512 * 1024;
const reportedStrategyMismatch = new Set<string>();






function reportStrategyMismatch(projectId: string, settings: ComputerUseSettings): void {
  const message = describeComputerUseStrategyMismatch(settings);
  if (!message || reportedStrategyMismatch.has(projectId)) return;
  reportedStrategyMismatch.add(projectId);
  logger.warn({ projectId }, `[mcp] ${message}`);
}

function cuaExposure(sessionId: string, projectId: string): 'disabled' | 'direct' | 'observation' {
  if (!getRuntimeCuaConfig()) return 'disabled';
  try {
    const settings = resolveEffectiveComputerUseSettings(projectId);
    reportStrategyMismatch(projectId, settings);
    const strategy = resolveComputerUseStrategy(settings);
    if (strategy === 'direct' || (strategy === 'jev' && settings.jev?.fallback === 'direct' && canUseDirectFallback(sessionId))) return 'direct';
    return strategy === 'jev' ? 'observation' : 'disabled';
  } catch { return 'disabled'; }
}

function truncate(value: string): string {
  return value.length <= SUMMARY_LIMIT ? value : `${value.slice(0, SUMMARY_LIMIT)}…`
}

type PersistedMcpToolDefinitions = {
  version: typeof PERSISTED_MCP_TOOLS_VERSION;
  servers: Record<string, McpRuntimeToolDef[]>;
};

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function persistedTool(value: unknown): McpRuntimeToolDef | null {
  if (!record(value) || typeof value.name !== 'string' || !value.name) return null;
  const tool: McpRuntimeToolDef = { name: value.name };
  if (typeof value.title === 'string') tool.title = value.title;
  if (typeof value.description === 'string') tool.description = value.description;
  if (value.readOnlyHint === true) tool.readOnlyHint = true;
  if (value.destructiveHint === true) tool.destructiveHint = true;
  if (record(value.inputSchema)) tool.inputSchema = value.inputSchema;
  if (record(value.outputSchema)) tool.outputSchema = value.outputSchema;
  return tool;
}

function readPersistedTools(sessionId: string): Record<string, McpRuntimeToolDef[]> {
  const value = agentRuntimeStore.getSession(sessionId).sessionMetadata?.[PERSISTED_MCP_TOOLS_KEY];
  if (!record(value) || value.version !== PERSISTED_MCP_TOOLS_VERSION || !record(value.servers)) return {};
  const servers: Record<string, McpRuntimeToolDef[]> = {};
  let totalBytes = 0;
  for (const [serverId, tools] of Object.entries(value.servers)) {
    if (!Array.isArray(tools)) continue;
    const parsed = tools.map(persistedTool).filter((tool): tool is McpRuntimeToolDef => Boolean(tool));
    const bounded = boundTools(parsed);
    const size = Buffer.byteLength(JSON.stringify(bounded));
    if (totalBytes + size > MAX_PERSISTED_TOTAL_BYTES) continue;
    totalBytes += size;
    if (bounded.length) servers[serverId] = bounded;
  }
  return servers;
}

function boundTools(tools: McpRuntimeToolDef[]): McpRuntimeToolDef[] {
  let bytes = 0;
  const bounded: McpRuntimeToolDef[] = [];
  for (const tool of tools.slice(0, MAX_PERSISTED_TOOLS_PER_SERVER)) {
    const compact: McpRuntimeToolDef = {
      name: tool.name,
      ...(tool.title ? { title: tool.title } : {}),
      ...(tool.description ? { description: tool.description.slice(0, 4_000) } : {}),
      ...(tool.readOnlyHint ? { readOnlyHint: true } : {}),
      ...(tool.destructiveHint ? { destructiveHint: true } : {}),
    };
    const candidate = Buffer.byteLength(JSON.stringify(tool)) <= MAX_PERSISTED_TOOL_BYTES ? tool : compact;
    const size = Buffer.byteLength(JSON.stringify(candidate));
    if (size > MAX_PERSISTED_TOOL_BYTES || bytes + size > MAX_PERSISTED_SERVER_BYTES) continue;
    bytes += size;
    bounded.push(candidate);
  }
  return bounded;
}

function boundServers(serverId: string, servers: Record<string, McpRuntimeToolDef[]>): Record<string, McpRuntimeToolDef[]> {
  let bytes = 0;
  const ordered = [
    [serverId, servers[serverId]] as const,
    ...Object.entries(servers).filter(([id]) => id !== serverId),
  ];
  const bounded: Record<string, McpRuntimeToolDef[]> = {};
  for (const [id, tools] of ordered) {
    if (!tools?.length) continue;
    const size = Buffer.byteLength(JSON.stringify(tools));
    if (bytes + size > MAX_PERSISTED_TOTAL_BYTES) continue;
    bounded[id] = tools;
    bytes += size;
  }
  return bounded;
}

function readyForSession(serverId: string, projectId: string, sessionId: string): boolean {
  return mcpClientManager.isReady(serverId, projectId, sessionId);
}


function computerUseSnapshotKey(): { generation: string; surface: number } {
  return {
    generation: getRuntimeCuaConnection()?.generation ?? 'none',
    surface: COMPUTER_USE_TOOL_SURFACE_VERSION,
  };
}









function computerUseToolDefs(persisted: McpRuntimeToolDef[]): McpRuntimeToolDef[] {
  const snapshot = readComputerUseToolsSnapshot(computerUseSnapshotKey());
  if (snapshot?.length) return snapshot as McpRuntimeToolDef[];
  if (persisted.length) return persisted;
  return BUILTIN_COMPUTER_USE_TOOLS as unknown as McpRuntimeToolDef[];
}



function persistTools(sessionId: string, serverId: string, tools: McpRuntimeToolDef[]): void {
  const session = agentRuntimeStore.getSession(sessionId);
  const current = readPersistedTools(sessionId);
  const next = { ...current };
  if (tools.length === 0) delete next[serverId];
  else next[serverId] = boundTools(tools);
  const value: PersistedMcpToolDefinitions = {
    version: PERSISTED_MCP_TOOLS_VERSION,
    servers: boundServers(serverId, next),
  };
  if (JSON.stringify(session.sessionMetadata?.[PERSISTED_MCP_TOOLS_KEY]) === JSON.stringify(value)) return;
  agentRuntimeStore.updateSessionMetadata(sessionId, { [PERSISTED_MCP_TOOLS_KEY]: value });
}


const registeredTools = new WeakMap<McpRuntimeToolDef, Map<string, RegisteredTool>>()

function uniqueToolId(serverId: string, toolName: string, usedIds: Set<string>): string {
  const base = mcpToolId(serverId, toolName)
  const preferred = usedIds.has(base)
    ? `${base.slice(0, 87)}_${createHash('sha256').update(`${serverId}\0${toolName}`).digest('hex').slice(0, 8)}`
    : base
  let id = preferred
  let attempt = 2
  while (usedIds.has(id)) id = `${preferred.slice(0, 90)}_${attempt++}`
  usedIds.add(id)
  return id
}


















function toolMutability(
  tool: McpRuntimeToolDef,
  trustedRead: boolean,
): { mutability: RegisteredTool['mutability']; readOnly: boolean } {
  if (trustedRead || tool.readOnlyHint === true) return { mutability: 'read', readOnly: true };
  if (tool.destructiveHint === true) return { mutability: 'task', readOnly: false };
  return { mutability: 'write', readOnly: false };
}

function buildTool(serverId: string, tool: McpRuntimeToolDef, serverName: string, usedIds: Set<string>, mutability: { mutability: RegisteredTool['mutability']; readOnly: boolean }): RegisteredTool {
  const id = uniqueToolId(serverId, tool.name, usedIds)
  const cacheKey = JSON.stringify([serverId, serverName, id, mutability.mutability])
  const cached = registeredTools.get(tool)?.get(cacheKey)
  if (cached) return cached
  const registered: RegisteredTool = {
    id,
    label: `${tool.title || tool.name} (MCP ${serverName})`,
    description: tool.description ?? `Call MCP tool ${tool.name} on server ${serverId}.`,
    category: 'mcp',
    discoveryGroup: `mcp.${serverId}`,
    codeModeReadOnly: mutability.readOnly,
    mutability: mutability.mutability,
    resumeBehavior: 'wait_permission',
    progressiveDetails: `Executes MCP tool ${tool.name} on configured server ${serverName} (${serverId}).`,
    inputSchema: (() => {
      try { return tool.inputSchema ? z.fromJSONSchema(tool.inputSchema) : z.object({}).catchall(z.unknown()); }
      catch { return z.object({}).catchall(z.unknown()); }
    })(),
    execute: async (input: ToolExecutionInput): Promise<ToolExecutionResult> => {
      if (input.toolId !== id) {
        throw new Error(`Invalid MCP tool id: ${input.toolId}`)
      }
      const session = agentRuntimeStore.getSession(input.sessionId)
      if (serverId === CUA_SERVER_ID) {
        const exposure = cuaExposure(input.sessionId, session.projectId);
        if (exposure === 'disabled' || (exposure === 'observation' && !JEV_OBSERVATION_TOOLS.has(tool.name))) {
          throw new Error('Computer Use is unavailable');
        }
      }
      const result = await mcpClientManager.callTool(
        serverId, tool.name, input.args, session.projectId, input.sessionId, input.abortSignal,
        serverId === CUA_SERVER_ID ? () => input.onCommandStarted?.() : undefined,
      )
      if (!result.ok) {
        return {
          contentParts: result.contentParts,
          result: { ok: false, error: result.error ?? 'MCP tool failed', structuredContent: result.structuredContent },
          displaySummary: truncate(result.error ?? 'MCP tool failed'),
          artifacts: [],
        }
      }
      if (id === browserToolId('screenshot')) {
        const image = result.contentParts?.find((part) => part.type === 'image')
        if (!image || image.type !== 'image') throw new Error('Browser MCP returned no screenshot image.')
        const asset = getAsset(image.assetId, session.projectId)
        await bindValidatedAssets(input.sessionId, [asset])
        const metadata = record(result.structuredContent) ? result.structuredContent : {}
        const url = typeof metadata.url === 'string' ? metadata.url : undefined
        const displaySummary = url ? `Screenshot of ${url}` : 'Browser screenshot'
        return {
          contentParts: result.contentParts,
          result: { ok: true, text: result.text, structuredContent: result.structuredContent, asset },
          displaySummary,
          artifacts: [{
            kind: 'evidence', title: 'Browser screenshot', summary: displaySummary, risk: 'low',
            metadata: { assetId: asset.id, url },
          }],
        }
      }
      return {
        contentParts: result.contentParts,
        result: { ok: true, text: result.text, structuredContent: result.structuredContent },
        displaySummary: truncate(result.text || '(empty result)'),
        artifacts: [],
      }
    },
  }
  let entries = registeredTools.get(tool)
  if (!entries) registeredTools.set(tool, entries = new Map())
  entries.set(cacheKey, registered)
  return registered
}

class McpSessionToolProvider implements SessionToolProvider {
  readonly id = MCP_TOOL_PROVIDER_ID

  getTools(sessionId: string): RegisteredTool[] {
    let serverIds: string[]
    try {
      const session = agentRuntimeStore.getSession(sessionId)
      serverIds = effectiveTurnMcpIds(sessionId)
      if (cuaExposure(sessionId, session.projectId) !== 'disabled')
        serverIds = [...new Set([...serverIds, CUA_SERVER_ID])];
    } catch {
      serverIds = []
    }
    if (serverIds.length === 0) return []

    const session = agentRuntimeStore.getSession(sessionId)
    const readOnlySession = sessionAccess(session.permissionRules ?? []) === 'readOnly'
    const persisted = readPersistedTools(sessionId)
    const byId = new Map<string, import('../runtime/config/config-types.js').McpServerConfig>()
    try {
      for (const server of effectiveMcpServers()) byId.set(server.id, server)
      const cua = getRuntimeCuaConfig();
      if (cua) byId.set(CUA_SERVER_ID, cua)
    } catch {  }
    const tools: RegisteredTool[] = []
    const usedIds = new Set<string>()
    for (const serverId of serverIds) {
      const config = byId.get(serverId)
      if (!config || config.enabled === false) continue
      const exposure = serverId === CUA_SERVER_ID ? cuaExposure(sessionId, session.projectId) : 'direct';
      if (exposure === 'disabled') continue;
      const cached = mcpClientManager.getCachedTools(serverId, session.projectId, sessionId);
      const ready = readyForSession(serverId, session.projectId, sessionId);
      const failure = mcpClientManager.lastError(serverId, session.projectId, sessionId);
      
      
      
      const defs = serverId === CUA_SERVER_ID
        ? (cached.length ? cached : computerUseToolDefs(persisted[serverId] ?? []))
        : cached.length || ready
          ? cached
          : failure
            ? []
            : (persisted[serverId] ?? []);
      if (cached.length || ready) persistTools(sessionId, serverId, cached);
      const seenTools = new Set<string>();
      for (const def of defs) {
        if (seenTools.has(def.name)) continue;
        seenTools.add(def.name);
        if (exposure === 'observation' && !JEV_OBSERVATION_TOOLS.has(def.name)) continue;
        const trustedRead = (serverId === CUA_SERVER_ID && JEV_OBSERVATION_TOOLS.has(def.name)) ||
          builtinMcpToolIsReadOnly(config, def.name);
        if (readOnlySession && !trustedRead) continue;
        tools.push(buildTool(serverId, def, config.name, usedIds, toolMutability(def, trustedRead)))
      }
    }
    return tools
  }

  getHooks(): never[] {
    return []
  }
}

export const mcpSessionToolProvider = new McpSessionToolProvider()








export async function warmupMcpForSession(sessionId: string): Promise<void> {
  let serverIds: string[]
  try {
    serverIds = effectiveTurnMcpIds(sessionId).filter(id => id !== CUA_SERVER_ID)
  } catch {
    serverIds = []
  }
  if (serverIds.length === 0) return
  try {
    const session = agentRuntimeStore.getSession(sessionId)
    if (sessionAccess(session.permissionRules ?? []) === 'readOnly') {
      const readable = new Set(effectiveMcpServers()
        .filter(server => server.enabled !== false && server.builtin === true && builtinMcpManifest(server.id)?.tools.some(tool => tool.readOnly === true))
        .map(server => server.id));
      serverIds = serverIds.filter(id => readable.has(id));
    }
    if (serverIds.length === 0) return;
    
    await outsideExecutionContext(async () => {
      await mcpClientManager.warmup(serverIds, session.projectId, sessionId)
    });
  } catch (err) {
    logger.warn({ sessionId, err: err instanceof Error ? err.message : String(err) }, '[mcp] session warm-up failed')
  }
}
