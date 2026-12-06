import type { McpServerConfig } from '../runtime/config/config-types.js';
import { listGlobalMcpServers } from '../runtime/config/global-mcp-store.js';
import { CUA_SERVER_ID } from './runtime-cua-config.js';








export function effectiveMcpServers(): McpServerConfig[] {
  try {
    return listGlobalMcpServers().filter(
      (server) => server.id && server.id !== CUA_SERVER_ID,
    );
  } catch {
    return [];
  }
}


export function enabledMcpServers(): McpServerConfig[] {
  return effectiveMcpServers().filter((server) => server.enabled !== false);
}
