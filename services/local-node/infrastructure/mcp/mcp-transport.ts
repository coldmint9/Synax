import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpServerConfig } from '../runtime/config/config-types.js';
import { mcpLaunchConfig } from './mcp-launch-config.js';
import { SERENA_MCP_ID } from '../runtime/config/builtin-mcp-servers.js';
import { sharedSerenaTransport } from './shared-serena-endpoint.js';

export function createMcpTransport(
  config: McpServerConfig,
  workspace?: string,
  sessionId?: string,
): Transport {
  if (config.builtin && config.id === SERENA_MCP_ID) return sharedSerenaTransport(workspace);
  if (config.transport === 'http') {
    const url = new URL(config.url ?? '');
    if (
      !['https:', 'http:'].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error('Use an HTTP(S) MCP URL without embedded credentials');
    
    return new StreamableHTTPClientTransport(url, {
      requestInit: { headers: config.headers, redirect: 'error' },
    });
  }
  const launch = mcpLaunchConfig(config, workspace);
  if (config.builtin && launch.env.SYNAX_MCP_SESSION_ID === '' && sessionId) launch.env.SYNAX_MCP_SESSION_ID = sessionId;
  return new StdioClientTransport({
    ...launch,
    stderr: 'pipe',
  });
}
