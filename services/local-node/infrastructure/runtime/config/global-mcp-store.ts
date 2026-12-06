import {
  getGlobalConfigForRuntime,
  updateGlobalConfig,
} from './config-store.js'
import {
  persistBuiltinMcpState,
} from './builtin-mcp-servers.js'
import type { McpServerConfig } from './config-types.js'






export function listGlobalMcpServers(): McpServerConfig[] {
  
  
  return getGlobalConfigForRuntime()?.mcpServers ?? []
}

export function saveGlobalMcpServers(
  servers: readonly McpServerConfig[],
  updatedBy = 'settings',
): McpServerConfig[] {
  return updateGlobalConfig(
    { mcpServers: persistBuiltinMcpState([...servers]) },
    updatedBy,
  ).mcpServers
}





export function migrateProjectMcpServers(
  projectServers: readonly McpServerConfig[],
): void {
  if (!projectServers.length) return
  const existing = listGlobalMcpServers()
  const known = new Set(existing.map((server) => server.id))
  const additions = projectServers.filter(
    (server) => server.id && !known.has(server.id),
  )
  if (!additions.length) return
  saveGlobalMcpServers(
    [...existing, ...additions],
    'project-settings-migration',
  )
}
