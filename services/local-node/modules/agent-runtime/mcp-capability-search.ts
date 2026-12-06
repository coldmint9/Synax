import { effectiveMcpServers } from "../../infrastructure/mcp/effective-mcp-servers.js";
import { capabilityViewForServer } from "../../infrastructure/mcp/mcp-capability-view.js";
import {
  mcpLaunchIdentityConfig,
  mcpToolId,
} from "../../infrastructure/mcp/mcp-client-manager.js";
import { effectiveTurnMcpIds } from "./turn-reference-state.js";


export interface UnmountedMcpCapability {
  id: string;
  serverId: string;
  serverName: string;
  label: string;
  description: string;
  group: string;
  source: "manifest" | "shipped";
  readOnly?: true;
}










export function listUnmountedMcpCapabilities(
  sessionId: string,
  projectId: string,
): UnmountedMcpCapability[] {
  let mounted: Set<string>;
  try {
    mounted = new Set(effectiveTurnMcpIds(sessionId));
  } catch {
    return [];
  }
  const rows: UnmountedMcpCapability[] = [];
  for (const server of effectiveMcpServers()) {
    if (mounted.has(server.id)) continue;
    if (server.enabled === false || server.preparing || server.unavailableReason)
      continue;
    const view = capabilityViewForServer(
      mcpLaunchIdentityConfig(server, projectId, sessionId),
    );
    if (view.capabilities !== "known" || view.source === "live" || view.source === "none")
      continue;
    const serverName = server.name?.trim() || server.id;
    for (const tool of view.tools) {
      rows.push({
        id: mcpToolId(server.id, tool.name),
        serverId: server.id,
        serverName,
        label: tool.name,
        description: tool.summary || tool.name,
        group: `mcp.${server.id}`,
        source: view.source,
        ...(tool.readOnly ? { readOnly: true as const } : {}),
      });
    }
  }
  return rows;
}
