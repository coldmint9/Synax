import * as z from 'zod/v4';
import type { RegisteredTool, ToolExecutionInput, ToolExecutionResult } from '../contracts.js';
import { agentRuntimeStore as store } from '../session-store.js';
import { effectiveMcpServers } from '../../../infrastructure/mcp/effective-mcp-servers.js';
import {
  mcpClientManager,
  mcpLaunchIdentityConfig,
  mcpToolId,
} from '../../../infrastructure/mcp/mcp-client-manager.js';
import {
  boundCapabilityView,
  capabilityViewForServer,
  type McpCapabilityView,
} from '../../../infrastructure/mcp/mcp-capability-view.js';
import {
  mcpManifestIdentity,
  mcpManifestsEnabled,
  redactManifestText,
  sanitizeManifestToolName,
} from '../../../infrastructure/mcp/mcp-tool-manifest.js';
import type { McpServerConfig } from '../../../infrastructure/runtime/config/config-types.js';
import { effectiveTurnMcpIds } from '../turn-reference-state.js';
import { sessionAccess } from '../permission-tiers.js';





import {
  MCP_DISABLE_TOOL_ID,
  MCP_ENABLE_TOOL_ID,
  MCP_INSPECT_TOOL_ID,
  MCP_INVOKE_TOOL_ID,
  MCP_LIST_TOOL_ID,
  isMcpServerToolName,
} from '../../../../tool-host/providers/mcp/mcp-names.js';

export {
  MCP_DISABLE_TOOL_ID,
  MCP_ENABLE_TOOL_ID,
  MCP_INSPECT_TOOL_ID,
  MCP_INVOKE_TOOL_ID,
  MCP_LIST_TOOL_ID,
};

export const MAX_MOUNTED_MCP_SERVERS = 32;

const MAX_LIST_ROWS = 40;
const MAX_LIST_CHARS = 3_500;
const MAX_ENABLE_TOOLS = 24;
const MAX_DETAIL_TOOLS = 20;
const MAX_DETAIL_CHARS = 2_500;
const MAX_INSPECT_IN_FLIGHT = 4;
const INSPECT_SPAWNS_PER_WINDOW = 8;
const INSPECT_WINDOW_MS = 10 * 60_000;
const MOUNT_FORCES_PER_WINDOW = 3;
const MOUNT_FORCE_WINDOW_MS = 10 * 60_000;
const INSPECT_BACKOFF_BASE_MS = 30_000;
const INSPECT_BACKOFF_MAX_MS = 5 * 60_000;

interface InspectFailure {
  attempts: number;
  failedAt: number;
  error: string;
}

const inspectFailures = new Map<string, InspectFailure>();
const inspectInFlight = new Set<string>();
const inspectSpawnWindows = new Map<string, number[]>();
const mountForceWindows = new Map<string, number[]>();


export function resetMcpInspectionStateForTest(): void {
  inspectFailures.clear();
  inspectInFlight.clear();
  inspectSpawnWindows.clear();
  mountForceWindows.clear();
}


function allowMountForce(sessionId: string, serverId: string, now = Date.now()): boolean {
  const key = `${sessionId}\0${serverId}`;
  const stamps = (mountForceWindows.get(key) ?? []).filter(
    (stamp) => now - stamp < MOUNT_FORCE_WINDOW_MS,
  );
  if (stamps.length >= MOUNT_FORCES_PER_WINDOW) {
    mountForceWindows.set(key, stamps);
    return false;
  }
  stamps.push(now);
  mountForceWindows.set(key, stamps);
  return true;
}

export interface McpServerSummary {
  id: string;
  name: string;
  enabled: boolean;
  mounted: boolean;
  description: string;
  
  toolCount: number;
  ready: boolean;
  preparing?: boolean;
  error?: string;
  
  mountable: boolean;
  
  capabilities: 'known' | 'unknown';
  capabilityCount: number;
  capabilitySource: 'live' | 'manifest' | 'shipped' | 'none';
  errorKind?: 'unavailable' | 'preparing' | 'disabled' | 'startup';
  retryAfterMs?: number;
  capturedAt?: string;
  truncated?: number;
  tools?: Array<{ id: string; name: string; summary: string; readOnly?: true }>;
}

function boundSingleLine(value: string, limit: number): string {
  const collapsed = redactManifestText(value).replace(/\s+/g, ' ').trim();
  return collapsed.length > limit
    ? `${collapsed.slice(0, limit - 1).trimEnd()}…`
    : collapsed;
}

function modelSafeUrl(value: string): string {
  try {
    const url = new URL(value);
    return `${url.protocol}//${url.host}${url.pathname}`;
  } catch {
    return value.split(/[?#]/, 1)[0] ?? '';
  }
}

function descriptionOf(server: McpServerConfig): string {
  const raw =
    server.description?.trim() ||
    (server.transport === 'http'
      ? modelSafeUrl(server.url ?? '')
      : server.command.split(/[\\/]/).pop() ?? server.command);
  return boundSingleLine(raw, 120);
}

function findConfiguredServer(serverId: string): McpServerConfig | undefined {
  return effectiveMcpServers().find((server) => server.id === serverId);
}

function mountabilityReason(server: McpServerConfig): string | undefined {
  if (server.preparing) return 'still installing in the background';
  if (server.unavailableReason) return server.unavailableReason;
  if (server.enabled === false) return 'disabled in global settings';
  return undefined;
}

function describeServer(
  server: McpServerConfig,
  session: { id: string; projectId: string },
  mountedIds: ReadonlySet<string>,
  detail: boolean,
): McpServerSummary {
  const mounted = mountedIds.has(server.id);
  const ready = mounted && mcpClientManager.isReady(server.id, session.projectId, session.id);
  const liveTools = mounted
    ? mcpClientManager.getCachedTools(server.id, session.projectId, session.id)
    : [];
  const launch = mcpLaunchIdentityConfig(server, session.projectId, session.id);
  const view = capabilityViewForServer(
    launch,
    mounted ? { live: { ready, tools: liveTools } } : undefined,
  );
  const lastError = mounted
    ? mcpClientManager.lastError(server.id, session.projectId, session.id)
    : undefined;
  const reason = mountabilityReason(server);
  const errorKind: McpServerSummary['errorKind'] = server.preparing
    ? 'preparing'
    : server.unavailableReason
      ? 'unavailable'
      : server.enabled === false
        ? 'disabled'
        : mounted && !ready && lastError
          ? 'startup'
          : undefined;
  const summary: McpServerSummary = {
    id: server.id,
    name: server.name?.trim() || server.id,
    enabled: server.enabled !== false,
    mounted,
    description: descriptionOf(server),
    toolCount: liveTools.length,
    ready,
    ...(server.preparing ? { preparing: true } : {}),
    ...(reason
      ? { error: boundSingleLine(reason, 500) }
      : lastError
        ? { error: boundSingleLine(lastError, 2_000) }
        : {}),
    mountable: reason === undefined,
    capabilities: view.capabilities,
    capabilityCount: view.count,
    capabilitySource: view.source,
    ...(errorKind ? { errorKind } : {}),
    ...(mounted
      ? {
          ...(mcpClientManager.retryAfterMs(server.id, session.projectId, session.id) !== undefined
            ? {
                retryAfterMs: mcpClientManager.retryAfterMs(
                  server.id,
                  session.projectId,
                  session.id,
                )!,
              }
            : {}),
        }
      : {}),
  };
  if (detail) {
    const bounded = boundCapabilityView(view, MAX_DETAIL_TOOLS, MAX_DETAIL_CHARS);
    summary.tools = bounded.tools.map((tool) => ({
      id: mcpToolId(server.id, tool.name),
      ...tool,
    }));
    summary.truncated = bounded.truncated;
    if (bounded.capturedAt) summary.capturedAt = bounded.capturedAt;
  }
  return summary;
}






export function listMcpServers(
  sessionId: string,
  options: { serverId?: string; detail?: boolean } = {},
): McpServerSummary[] {
  const session = store.getSession(sessionId);
  const mounted = new Set(effectiveTurnMcpIds(sessionId));
  return effectiveMcpServers()
    .filter((server) => !options.serverId || server.id === options.serverId)
    .map((server) =>
      describeServer(server, session, mounted, options.detail === true && server.id === options.serverId),
    );
}

function mountServer(input: ToolExecutionInput, serverId: string): void {
  const session = store.getSession(input.sessionId);
  const mounted = session.mcpServerIds ?? [];
  if (mounted.includes(serverId)) return;
  if (mounted.length >= MAX_MOUNTED_MCP_SERVERS)
    throw new Error(
      `A session can mount at most ${MAX_MOUNTED_MCP_SERVERS} MCP servers.`,
    );
  store.updateSession(session.id, {
    mcpServerIds: [...mounted, serverId],
  });
}

export const mcpListTool: RegisteredTool = {
  id: MCP_LIST_TOOL_ID,
  label: 'List MCP servers',
  description:
    'List the machine-wide MCP server catalog with each server’s mount state and cached tool capabilities. MCP servers are mounted on demand; a new primary session starts with every enabled server. Enable the one you need with mcp.enable, starting with builtin-serena when the task explores, analyzes, reads or changes code.',
  category: 'read',
  internalGate: 'none',
  mutability: 'read',
  resumeBehavior: 'auto',
  progressiveDetails:
    'Accepts an optional { query } to filter by id, name or launch command, or { serverId } for one row with a bounded tool summary. A server with enabled=false, preparing=true or unavailableReason cannot be mounted; the row says why. `capabilities`/`capabilityCount` describe the server even when it is not mounted; `toolCount` still counts only the tools registered for this session. `builtin-serena` is the code-work default: one mount serves the rest of the session, and a warm serena server skips the language-server cold start.',
  inputSchema: z.object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Filter by server id, name or launch command.'),
    serverId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('Return one server with a bounded tool summary.'),
  }),
  getPattern: (args) => {
    const value = args as { serverId?: string; query?: string } | null;
    return value?.serverId ?? value?.query ?? 'mcp.list';
  },
  execute: (input): ToolExecutionResult => {
    const args = (input.args ?? {}) as { query?: string; serverId?: string };
    const serverId = String(args.serverId ?? '').trim();
    const query = String(args.query ?? '').trim().toLowerCase();
    if (serverId) {
      const [row] = listMcpServers(input.sessionId, { serverId, detail: true });
      if (!row) throw new Error(`MCP server is not configured: ${serverId}`);
      return {
        result: { servers: [row] },
        displaySummary:
          row.capabilities === 'known'
            ? `MCP server ${row.name}: ${row.capabilityCount} tools (${row.capabilitySource}${row.mounted ? ', mounted' : ', not mounted'})`
            : `MCP server ${row.name}: capabilities not inspected`,
        artifacts: [],
      };
    }
    const servers = listMcpServers(input.sessionId).filter(
      (server) =>
        !query ||
        `${server.id} ${server.name} ${server.description}`
          .toLowerCase()
          .includes(query),
    );
    let shown = servers.slice(0, MAX_LIST_ROWS);
    while (
      shown.length > 1 &&
      JSON.stringify({
        servers: shown,
        total: servers.length,
        omitted: servers.length - shown.length,
      }).length > MAX_LIST_CHARS
    )
      shown = shown.slice(0, -1);
    return {
      result: {
        servers: shown,
        total: servers.length,
        omitted: servers.length - shown.length,
      },
      displaySummary: `${servers.filter((server) => server.mounted).length}/${servers.length} MCP servers mounted`,
      artifacts: [],
    };
  },
};

export const mcpEnableTool: RegisteredTool = {
  id: MCP_ENABLE_TOOL_ID,
  label: 'Enable MCP server',
  description:
    'Mount a globally configured MCP server for this session. Call it before using that server’s tools; invoke them with mcp.invoke once the server is mounted. Mount `builtin-serena` when the task explores, analyzes, reads or changes code.',
  category: 'context',
  internalGate: 'none',
  
  
  
  
  
  mutability: 'read',
  resumeBehavior: 'auto',
  progressiveDetails:
    'Accepts { serverId } from mcp.list or mcp.inspect. A mount lasts for the rest of the session, so it is worth doing once before the first code question. Starting the server is bounded by the runtime; a failure is reported instead of silently mounting nothing. Mounting is session-scoped and does not change global settings.',
  inputSchema: z.object({
    serverId: z.string().min(1).max(128).describe('MCP server id.'),
  }),
  getPattern: (args) => (args as { serverId?: string } | null)?.serverId ?? 'mcp.enable',
  execute: async (input): Promise<ToolExecutionResult> => {
    const serverId = String(
      (input.args as { serverId?: string } | null)?.serverId ?? '',
    ).trim();
    if (!serverId) throw new Error('serverId is required.');
    const server = findConfiguredServer(serverId);
    if (!server)
      throw new Error(`MCP server is not configured: ${serverId}`);
    const reason = mountabilityReason(server);
    if (reason)
      throw new Error(`MCP server is not mountable: ${serverId} (${reason})`);
    mountServer(input, serverId);
    const session = store.getSession(input.sessionId);
    
    
    const force = allowMountForce(session.id, serverId);
    await mcpClientManager.warmup([serverId], session.projectId, session.id, {
      force,
    });
    const liveTools = mcpClientManager.getCachedTools(
      serverId,
      session.projectId,
      session.id,
    );
    const tools = liveTools
      .slice(0, MAX_ENABLE_TOOLS)
      .map((tool) => ({
        id: mcpToolId(serverId, tool.name),
        name: sanitizeManifestToolName(tool.name) || 'tool',
      }));
    const ready = mcpClientManager.isReady(
      serverId,
      session.projectId,
      session.id,
    );
    const error = mcpClientManager.lastError(
      serverId,
      session.projectId,
      session.id,
    );
    const boundedError = error ? boundSingleLine(error, 2_000) : undefined;
    rememberLateMcpMount(session.id, serverId, liveTools.map((tool) => mcpToolId(serverId, tool.name)));
    return {
      result: {
        server: { id: serverId, name: server.name },
        mounted: true,
        ready,
        ...(boundedError ? { error: boundedError } : {}),
        tools,
        toolCount: liveTools.length,
        truncated: Math.max(0, liveTools.length - tools.length),
      },
      displaySummary: ready
        ? `Enabled MCP server ${server.name} (${liveTools.length} tools)`
        : `MCP server ${server.name} mounted but not ready${boundedError ? `: ${boundedError}` : ''}`,
      artifacts: [
        {
          kind: 'decision',
          title: 'MCP server enabled',
          summary: ready
            ? `Mounted ${server.name} for this session with ${liveTools.length} tools.`
            : `Mounted ${server.name} for this session; ${boundedError ?? 'the server did not report readiness.'}`,
          risk: 'low',
        },
      ],
    };
  },
};

export const mcpDisableTool: RegisteredTool = {
  id: MCP_DISABLE_TOOL_ID,
  label: 'Disable MCP server',
  description:
    'Unmount an MCP server this session enabled. Use it when the server is no longer relevant or keeps failing.',
  category: 'context',
  internalGate: 'none',
  mutability: 'write',
  resumeBehavior: 'auto',
  progressiveDetails:
    'Accepts { serverId }. It only changes this session; the server stays in the global catalog and other sessions keep their mounts.',
  inputSchema: z.object({
    serverId: z.string().min(1).max(128).describe('MCP server id.'),
  }),
  getPattern: (args) => (args as { serverId?: string } | null)?.serverId ?? 'mcp.disable',
  execute: (input): ToolExecutionResult => {
    const serverId = String(
      (input.args as { serverId?: string } | null)?.serverId ?? '',
    ).trim();
    if (!serverId) throw new Error('serverId is required.');
    const session = store.getSession(input.sessionId);
    const mounted = session.mcpServerIds ?? [];
    if (!mounted.includes(serverId))
      return {
        result: { serverId, mounted: false },
        displaySummary: `MCP server ${serverId} was not mounted`,
        artifacts: [],
      };
    store.updateSession(session.id, {
      mcpServerIds: mounted.filter((id) => id !== serverId),
    });
    mcpClientManager.closeServer(serverId, session.projectId, session.id);
    return {
      result: { serverId, mounted: false },
      displaySummary: `Disabled MCP server ${serverId}`,
      artifacts: [],
    };
  },
};

function inspectRetryDelay(attempts: number): number {
  return Math.min(
    INSPECT_BACKOFF_BASE_MS * 2 ** Math.max(0, Math.max(1, attempts) - 1),
    INSPECT_BACKOFF_MAX_MS,
  );
}

function reserveInspectSpawn(sessionId: string, now = Date.now()): boolean {
  const stamps = (inspectSpawnWindows.get(sessionId) ?? []).filter(
    (stamp) => now - stamp < INSPECT_WINDOW_MS,
  );
  if (stamps.length >= INSPECT_SPAWNS_PER_WINDOW) {
    inspectSpawnWindows.set(sessionId, stamps);
    return false;
  }
  stamps.push(now);
  inspectSpawnWindows.set(sessionId, stamps);
  return true;
}

function inspectResult(
  server: McpServerConfig,
  view: McpCapabilityView,
  extra: {
    spawned: boolean;
    mounted?: boolean;
    errorKind?: 'unavailable' | 'preparing' | 'disabled' | 'startup' | 'read_only' | 'busy' | 'budget';
    error?: string;
    retryAfterMs?: number;
  },
): ToolExecutionResult {
  const bounded = boundCapabilityView(view, MAX_DETAIL_TOOLS, MAX_DETAIL_CHARS);
  const reason = mountabilityReason(server);
  const mounted = extra.mounted === true;
  return {
    result: {
      server: { id: server.id, name: server.name, mounted },
      mountable: reason === undefined,
      capabilities: bounded.capabilities,
      source: bounded.source,
      count: bounded.count,
      tools: bounded.tools.map((tool) => ({
        id: mcpToolId(server.id, tool.name),
        ...tool,
      })),
      ...(bounded.capturedAt ? { capturedAt: bounded.capturedAt } : {}),
      truncated: bounded.truncated,
      spawned: extra.spawned,
      ...(extra.errorKind ? { errorKind: extra.errorKind } : {}),
      ...(extra.error ? { error: boundSingleLine(extra.error, 2_000) } : {}),
      ...(extra.retryAfterMs !== undefined ? { retryAfterMs: extra.retryAfterMs } : {}),
    },
    displaySummary:
      bounded.capabilities === 'known'
        ? `MCP server ${server.name}: ${bounded.count} tools (${bounded.source}${mounted ? ', mounted' : extra.spawned ? ', inspected' : ', cached'})`
        : `MCP server ${server.name}: capabilities unknown${extra.error ? ` (${extra.error})` : ''}`,
    artifacts: [],
  };
}






export const mcpInspectTool: RegisteredTool = {
  id: MCP_INSPECT_TOOL_ID,
  label: 'Inspect MCP server',
  description:
    'List an unmounted MCP server’s tools without mounting it. Uses cached evidence when available; `force` refreshes it. Inspection never makes tools callable.',
  category: 'mcp',
  internalGate: 'none',
  mutability: 'read',
  resumeBehavior: 'auto',
  progressiveDetails:
    'Accepts { serverId, force? } from mcp.list. A server that is disabled, unavailable or still installing is reported without spawning. The first inspection of a user server starts one discovery-only process and shuts it down; its summary is cached. A read-only session reads cached evidence only. Force bypasses the backoff and cache but is rate-limited.',
  inputSchema: z.object({
    serverId: z.string().min(1).max(128).describe('MCP server id.'),
    force: z
      .boolean()
      .optional()
      .describe('Refresh a cached capture even when one exists.'),
  }),
  getPattern: (args) => (args as { serverId?: string } | null)?.serverId ?? 'mcp.inspect',
  execute: async (input): Promise<ToolExecutionResult> => {
    const args = (input.args ?? {}) as { serverId?: string; force?: boolean };
    const serverId = String(args.serverId ?? '').trim();
    if (!serverId) throw new Error('serverId is required.');
    const session = store.getSession(input.sessionId);
    const server = findConfiguredServer(serverId);
    if (!server) throw new Error(`MCP server is not configured: ${serverId}`);
    const launch = mcpLaunchIdentityConfig(server, session.projectId, session.id);
    const view = capabilityViewForServer(launch);
    const force = args.force === true;
    const mounted = effectiveTurnMcpIds(input.sessionId).includes(serverId);
    const reason = mountabilityReason(server);
    if (reason) {
      const errorKind = server.preparing
        ? 'preparing'
        : server.unavailableReason
          ? 'unavailable'
          : 'disabled';
      return inspectResult(server, view, {
        spawned: false,
        mounted,
        errorKind,
        error: reason,
      });
    }
    
    
    if (mounted) return inspectResult(server, view, { spawned: false, mounted });
    if (view.capabilities === 'known' && !force)
      return inspectResult(server, view, { spawned: false });
    if (sessionAccess(session.permissionRules ?? []) === 'readOnly')
      return inspectResult(server, view, {
        spawned: false,
        errorKind: 'read_only',
        error:
          'Inspection starts a server process; this session is read-only. Use mcp.list { serverId } for cached evidence.',
      });
    if (!mcpManifestsEnabled())
      return inspectResult(server, view, {
        spawned: false,
        mounted,
        errorKind: 'disabled',
        error:
          'MCP capability inspection is disabled by SYNAX_MCP_MANIFESTS=0.',
      });
    const inFlightKey = `${session.id}\0${serverId}`;
    if (inspectInFlight.has(inFlightKey))
      return inspectResult(server, view, {
        spawned: false,
        errorKind: 'busy',
        error: 'An inspection for this server is already running.',
      });
    if (inspectInFlight.size >= MAX_INSPECT_IN_FLIGHT)
      return inspectResult(server, view, {
        spawned: false,
        errorKind: 'busy',
        error: 'Too many MCP inspections are running.',
      });
    const failureKey = `${serverId}\0${mcpManifestIdentity(launch)}`;
    const failure = inspectFailures.get(failureKey);
    const retryAfter = failure
      ? failure.failedAt + inspectRetryDelay(failure.attempts) - Date.now()
      : 0;
    if (retryAfter > 0 && !force)
      return inspectResult(server, view, {
        spawned: false,
        errorKind: 'startup',
        error: failure?.error,
        retryAfterMs: retryAfter,
      });
    if (!reserveInspectSpawn(session.id))
      return inspectResult(server, view, {
        spawned: false,
        errorKind: 'budget',
        error: 'MCP inspection budget exceeded; try again later.',
      });
    inspectInFlight.add(inFlightKey);
    const probeConfig: McpServerConfig = {
      ...launch,
      startupTimeoutMs: Math.min(launch.startupTimeoutMs ?? 30_000, 60_000),
    };
    try {
      const result = await mcpClientManager.probe(probeConfig, {
        captureManifest: true,
        source: 'probe',
      });
      if (!result.ok) {
        const attempts = (failure?.attempts ?? 0) + 1;
        const error = boundSingleLine(result.error ?? 'MCP inspection failed', 2_000);
        inspectFailures.set(failureKey, {
          attempts,
          failedAt: Date.now(),
          error,
        });
        return inspectResult(server, capabilityViewForServer(probeConfig), {
          spawned: true,
          errorKind: 'startup',
          error,
          retryAfterMs: inspectRetryDelay(attempts),
        });
      }
      inspectFailures.delete(failureKey);
      return inspectResult(server, capabilityViewForServer(probeConfig), {
        spawned: true,
      });
    } finally {
      inspectInFlight.delete(inFlightKey);
    }
  },
};


export const LATE_MCP_MOUNTS_METADATA = "lateMcpMounts";

function rememberLateMcpMount(sessionId: string, serverId: string, toolIds: string[]): void {
  const session = store.getSession(sessionId);
  const frozen = session.sessionMetadata?.frozenToolSurface as { directoryIds?: string[] } | undefined;
  if (!frozen?.directoryIds) return;
  const prefix = `mcp.${serverId}.`;
  const known = new Set(frozen.directoryIds);
  if (toolIds.some((id) => known.has(id)) || frozen.directoryIds.some((id) => id.startsWith(prefix)))
    return;
  const previous = Array.isArray(session.sessionMetadata?.[LATE_MCP_MOUNTS_METADATA])
    ? (session.sessionMetadata![LATE_MCP_MOUNTS_METADATA] as Array<{ serverId: string; toolIds: string[] }>)
    : [];
  if (previous.some((entry) => entry.serverId === serverId)) return;
  store.updateSessionMetadata(sessionId, {
    [LATE_MCP_MOUNTS_METADATA]: [...previous, { serverId, toolIds }],
  });
}

export function renderLateMcpMountSection(sessionId: string): string | null {
  const session = store.getSession(sessionId);
  const mounts = session.sessionMetadata?.[LATE_MCP_MOUNTS_METADATA] as Array<{ serverId: string; toolIds: string[] }> | undefined;
  if (!Array.isArray(mounts) || mounts.length === 0) return null;
  return [
    "## Newly mounted MCP servers",
    "These servers became available after this session's MCP directory was frozen. They are not in the A-layer directory; call them with mcp.invoke. They join the frozen directory in a later session.",
    JSON.stringify(mounts.map((entry) => ({ serverId: entry.serverId, toolIds: entry.toolIds.slice(0, 24) }))),
  ].join("\n");
}

export const mcpInvokeTool: RegisteredTool = {
  id: MCP_INVOKE_TOOL_ID,
  label: "Invoke a tool by id",
  description:
    "Call any tool the directory lists, by id. Pass { toolId, args }. MCP and runtime ids go through the same gateway; unknown ids return neighbouring entries.",
  category: "mcp",
  internalGate: "none",
  mutability: "read",
  resumeBehavior: "auto",
  progressiveDetails:
    "The runtime looks up the target schema, validates args, and executes the tool under its own permission contract, so a target that needs approval still opens its own ask. This session's tools[] does not list individual MCP schemas. An unmounted MCP server needs mcp.enable first; a runtime tool that agent.discover lists but this session never loaded cannot be dispatched from here. Code Mode should call this gateway rather than tools.call on an MCP id.",
  inputSchema: z.object({
    toolId: z.string().min(1).max(256).describe("Runtime id, for example mcp.serena.find_symbol or mcp.builtin-synax-browser.navigate."),
    args: z.unknown().optional().describe("Arguments for the target tool."),
  }).strict(),
  getPattern: (args) => (args as { toolId?: string } | null)?.toolId ?? "mcp.invoke",
  execute: async (input): Promise<ToolExecutionResult> => {
    const toolId = String((input.args as { toolId?: string } | null)?.toolId ?? "").trim();
    const args = (input.args as { args?: unknown } | null)?.args ?? {};
    if (!toolId) {
      return {
        result: { error: true, code: "MCP_TOOL_ID_REQUIRED", message: "toolId is required." },
        displaySummary: "mcp.invoke requires toolId",
        artifacts: [],
      };
    }
    const { currentToolRegistry } = await import("../tool-registry.js");
    const toolRegistry = currentToolRegistry();
    const { nearestMcpToolIds } = await import("../mcp-neighbors.js");
    const session = store.getSession(input.sessionId);
    const frozen = session.sessionMetadata?.frozenToolSurface as { directoryIds?: string[] } | undefined;
    const available = toolRegistry.listForSession(input.sessionId).filter((tool) => isMcpServerToolName(tool.id));
    const catalogIds = [...new Set([...(frozen?.directoryIds ?? []), ...available.map((tool) => tool.id)])];
    let target: (typeof available)[number] | undefined;
    try {
      target = toolRegistry.getForSession(input.sessionId, toolId);
    } catch {
      target = undefined;
    }
    if (!target) {
      
      
      
      if (!isMcpServerToolName(toolId)) {
        const listed = (frozen?.directoryIds ?? []).includes(toolId);
        return {
          outcome: "failed",
          result: {
            error: true,
            code: listed ? "RUNTIME_TOOL_NOT_LOADED" : "TOOL_NOT_CALLABLE",
            message: listed
              ? `${toolId} is in this session's directory but was not loaded into its tool surface, so it cannot run here. Call it in a session that enables it; this session's tools[] lists what it can run.`
              : `${toolId} is not callable in this session. agent.discover lists tools without loading them: only an id in this session's tools[] or a mounted MCP server can run.`,
            toolId,
          },
          displaySummary: `Not callable here: ${toolId}`,
          artifacts: [],
        };
      }
      const neighbors = nearestMcpToolIds(toolId, catalogIds);
      const mounted = (session.mcpServerIds ?? []).some((serverId) => toolId.startsWith(`mcp.${serverId}.`));
      return {
        outcome: "failed",
        result: {
          error: true,
          code: "MCP_TOOL_NOT_FOUND",
          message: mounted
            ? `${toolId} is not a known MCP tool. Use a neighbouring directory id or agent.discover.`
            : `${toolId} is not currently callable. If it belongs to an unmounted server, call mcp.enable first.`,
          toolId,
          neighbors,
        },
        displaySummary: `Unknown MCP tool ${toolId}`,
        artifacts: [],
      };
    }
    const { codeParentId } = await import("../code-mode/history.js");
    let currentCall: ReturnType<typeof store.getToolCall> | undefined;
    try {
      currentCall = store.getToolCall(input.sessionId, input.toolCallId);
    } catch {
      currentCall = undefined;
    }
    if (currentCall && codeParentId(currentCall)) {
      const { canInvokeMcpFromCodeMode } = await import("../code-mode/policy.js");
      if (!canInvokeMcpFromCodeMode(session, target)) {
        return {
          outcome: "denied",
          result: {
            error: true,
            code: "MCP_TOOL_NOT_COMPOSABLE",
            message: `${target.id} is not approved for composition. Call mcp.invoke directly, outside agent.execute.`,
            toolId: target.id,
          },
          displaySummary: `${target.id} is not approved for Code Mode`,
          artifacts: [],
        };
      }
    }
    if (target.inputSchema) {
      try {
        target.inputSchema.parse(args ?? {});
      } catch (error) {
        const { formatToolInputError } = await import("../validation/tool-input-error.js");
        const diagnostic = formatToolInputError(target.id, args, error);
        return {
          outcome: "failed",
          result: {
            error: true,
            code: "MCP_TOOL_INVALID_ARGS",
            message: diagnostic ?? (error instanceof Error ? error.message : String(error)),
            toolId: target.id,
          },
          displaySummary: `Invalid arguments for ${target.id}`,
          artifacts: [],
        };
      }
    }
    const executed = await toolRegistry.execute(input.sessionId, target.id, args, {
      abortSignal: input.abortSignal,
      runId: input.runId,
      stepId: input.stepId,
    });
    if (executed.toolResult) return executed.toolResult;
    if (executed.interactionId) {
      return {
        result: { status: "pending_approval", interactionId: executed.interactionId, toolId: target.id },
        displaySummary: `Approval required for ${target.id}`,
        artifacts: [],
      };
    }
    const failed = executed.record.error ?? "MCP tool failed.";
    return {
      result: { error: true, code: "MCP_TOOL_FAILED", message: failed, toolId: target.id },
      displaySummary: failed,
      artifacts: [],
    };
  },
};

export const mcpTools = [
  mcpListTool,
  mcpInspectTool,
  mcpEnableTool,
  mcpDisableTool,
  mcpInvokeTool,
];
