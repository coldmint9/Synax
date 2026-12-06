import type { DiscoveryLocation, DiscoveredSkill } from "../../../../packages/contracts/runtime-config.js";
export type { DiscoveryLocation, DiscoveredSkill } from "../../../../packages/contracts/runtime-config.js";
import { jsonRequest } from "./jsonRequest";
import { apiRequest } from './origin'
import type {
  DiscoveredMcpServer,
  McpDiscoverySource,
  McpServerConfig,
} from '../../shared/contracts/config'

export interface LocalDiscoveryResult {
  mcp: {
    servers: DiscoveredMcpServer[]
    unsupported: Array<McpDiscoverySource & { name: string; reason: string }>
  }
  skills: DiscoveredSkill[]
  locations: DiscoveryLocation[]
}
const base = (projectId: string) =>
  `/api/projects/${encodeURIComponent(projectId)}/settings/integrations`
export const localDiscoveryApi = {
  scan: (projectId: string, directories: string[]) =>
    apiRequest<LocalDiscoveryResult>(`${base(projectId)}/discovery`, jsonRequest('POST', { directories })),
  importSkill: (projectId: string, id: string, directories: string[]) =>
    apiRequest<{ id: string; name: string }>(
      `${base(projectId)}/skills/import`,
      jsonRequest('POST', { id, directories }),
    ),
}
export function mcpSignature(server: McpServerConfig): string {
  return JSON.stringify({
    ...(server.transport === "http" ? { transport: server.transport, url: server.url, headers: Object.entries(server.headers ?? {}).sort() } : {}),
    command: server.command,
    args: server.args ?? [],
    env: Object.entries(server.env ?? {}).sort(([a], [b]) =>
      a.localeCompare(b),
    ),
    cwd: server.cwd ?? '',
  })
}
