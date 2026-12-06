import { BACKENDS, type BackendDescription } from './backends/backend-contracts.js';
import { resolveSessionBackend } from './backends/backend-binding.js';
import type { AgentProfile, RegisteredTool } from './contracts.js';
import { profileService } from './profile-service.js';
import { agentSessionRuntime } from './session-runtime.js';
import { skillAgentBridge, resolveActiveSkillSummaries } from '../skills/index.js';
import { toolRegistry } from './tool-registry.js';
import { profileCanUseTool } from './tool-mount-policy.js';
import { effectiveMcpServers } from '../../infrastructure/mcp/effective-mcp-servers.js';
import { capabilityViewForServer } from '../../infrastructure/mcp/mcp-capability-view.js';
import {
  mcpClientManager,
  mcpLaunchIdentityConfig,
  mcpToolId,
} from '../../infrastructure/mcp/mcp-client-manager.js';
import { stripLegacyCuaMounts } from '../../infrastructure/mcp/runtime-cua-config.js';
import type { McpServerConfig } from '../../infrastructure/runtime/config/config-types.js';
import { effectiveTurnMcpIds } from './turn-reference-state.js';
import type { SkillSummary } from '../skills/types.js';

export type ToolSummary = Omit<RegisteredTool, 'execute'>;


export interface SessionMcpServerSummary {
  id: string;
  name: string;
  enabled: boolean;
  mounted: boolean;
  mountable: boolean;
  toolCount: number;
  capabilities: 'known' | 'unknown';
  capabilityCount: number;
  capabilitySource: 'live' | 'manifest' | 'shipped' | 'none';
  tools?: Array<{ name: string; summary: string; readOnly?: true }>;
}

export interface SessionCapabilities {
  backend?: BackendDescription;
  profile: { id: string; label: string; kind: string };
  tools: {
    available: ToolSummary[];
    visible: ToolSummary[];
  };
  skills: {
    active: SkillSummary[];
    candidates: SkillSummary[];
  };
  mcp: {
    servers: SessionMcpServerSummary[];
  };
}

function filterAvailableTools(tools: ToolSummary[], profile: AgentProfile): ToolSummary[] {
  return tools.filter(
    (tool) =>
      profileCanUseTool(profile, tool) ||
      tool.category === 'skill' ||
      tool.category === 'mcp' ||
      tool.id === 'tools.invalid',
  );
}







function resolveMcpServers(
  session: { id: string; projectId: string; mcpServerIds?: string[] },
  tools: ToolSummary[],
  mountedIds: readonly string[],
): SessionMcpServerSummary[] {
  
  const mounted = new Set(stripLegacyCuaMounts(mountedIds));

  let configured: McpServerConfig[] = [];
  try {
    configured = effectiveMcpServers();
  } catch {
  }

  return configured.map((server) => {
    const isMounted = mounted.has(server.id);
    const liveTools = isMounted
      ? mcpClientManager.getCachedTools(server.id, session.projectId, session.id)
      : [];
    const view = capabilityViewForServer(
      mcpLaunchIdentityConfig(server, session.projectId, session.id),
      isMounted
        ? {
            live: {
              ready: mcpClientManager.isReady(
                server.id,
                session.projectId,
                session.id,
              ),
              tools: liveTools,
            },
          }
        : undefined,
    );
    return {
      id: server.id,
      name: server.name?.trim() || server.id,
      enabled: server.enabled !== false,
      mounted: isMounted,
      mountable:
        server.enabled !== false &&
        server.preparing !== true &&
        !server.unavailableReason,
      toolCount: tools.filter(
        (tool) =>
          tool.category === 'mcp' &&
          tool.id.startsWith(mcpToolId(server.id, '')),
      ).length,
      capabilities: view.capabilities,
      capabilityCount: view.count,
      capabilitySource: view.source,
      ...(view.tools.length ? { tools: view.tools.slice(0, 8) } : {}),
    };
  });
}

export function resolveSessionCapabilities(sessionId: string): SessionCapabilities {
  const session = agentSessionRuntime.get(sessionId);
  const profile = profileService.getForSession(session);
  const binding = resolveSessionBackend(sessionId);
  const backend = BACKENDS.find((item) => item.id === binding.id);
  if (binding.id !== 'native') {
    return { backend, profile: { id: profile.id, label: profile.label, kind: profile.kind },
      tools: { available: [], visible: [] }, skills: { active: [], candidates: [] }, mcp: { servers: [] } };
  }
  const available = filterAvailableTools(toolRegistry.listForSession(sessionId, { includeGated: true }), profile);
  const visibleIds = new Set(
    filterAvailableTools(toolRegistry.listForSession(sessionId), profile).map((tool) => tool.id),
  );
  const visible = available.filter((tool) => visibleIds.has(tool.id));

  let mountedMcpIds: string[] = [];
  try {
    mountedMcpIds = effectiveTurnMcpIds(sessionId);
  } catch {
    mountedMcpIds = session.mcpServerIds ?? [];
  }
  return {
    backend,
    profile: { id: profile.id, label: profile.label, kind: profile.kind },
    tools: { available, visible },
    skills: {
      active: resolveActiveSkillSummaries(session.skillIds, session.projectId),
      candidates: skillAgentBridge.listForPrompt({
        profileId: profile.id,
        projectId: session.projectId,
        activeSkillIds: session.skillIds,
        signedInAccounts: [],
      }),
    },
    mcp: { servers: resolveMcpServers(session, available, mountedMcpIds) },
  };
}
