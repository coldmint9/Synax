



















import type { McpServerConfig } from "../local-node/infrastructure/runtime/config/config-types.js";
import { enabledMcpServers } from "../local-node/infrastructure/mcp/effective-mcp-servers.js";
import { builtinMcpToolIsReadOnly } from "../local-node/infrastructure/runtime/config/builtin-mcp-servers.js";
import { BROWSER_MCP_ID } from "../mcp/browser/browser-manifest.js";
import {
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
  GATEWAY_URL_ENV,
  createGatewayProviderFromEnv,
} from "./providers/gateway/index.js";
import { createMcpProvider } from "./providers/mcp/index.js";
import {
  createWorkspaceProvider,
  terminateWorkspaceProcesses,
} from "./providers/workspace/index.js";
import {
  TOOL_HOST_PROTOCOL,
  TOOL_HOST_SOCKET_ENV,
  type ToolProviderSource,
} from "./protocol.js";
import { startToolHostFromEnv, type ToolHostServer } from "./server.js";

export const TOOL_HOST_MCP_SERVERS_ENV = "SYNAX_TOOL_HOST_MCP_SERVERS";

export const TOOL_HOST_PARENT_WATCH_ENV = "SYNAX_TOOL_HOST_PARENT_WATCH";

export const TOOL_HOST_READY_PREFIX = "SYNAX_TOOL_HOST_READY:";

export interface ToolHostProcessOptions {
  env?: NodeJS.ProcessEnv;
  
  providers?: readonly ToolProviderSource[];
}













export function parseMcpServerConfigs(raw: string | undefined): McpServerConfig[] {
  const value = raw?.trim();
  if (!value) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch (error) {
    throw new Error(
      `${TOOL_HOST_MCP_SERVERS_ENV} must be valid JSON: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  if (!Array.isArray(parsed)) {
    throw new Error(`${TOOL_HOST_MCP_SERVERS_ENV} must be a JSON array`);
  }
  return parsed.map((entry, index) => {
    if (
      typeof entry !== "object" ||
      entry === null ||
      Array.isArray(entry) ||
      typeof (entry as { id?: unknown }).id !== "string" ||
      (entry as { id: string }).id.trim().length === 0
    ) {
      throw new Error(
        `${TOOL_HOST_MCP_SERVERS_ENV}[${index}] must be an object with a non-empty id`,
      );
    }
    return entry as McpServerConfig;
  });
}


export function toolHostProvidersFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): ToolProviderSource[] {
  const gatewayUrl = env[GATEWAY_URL_ENV]?.trim();
  const gatewayToken = env[GATEWAY_TOKEN_ENV]?.trim();
  const providers: ToolProviderSource[] = [
    createWorkspaceProvider({
      ...(gatewayUrl && gatewayToken
        ? { gateway: { url: gatewayUrl, token: gatewayToken } }
        : {}),
    }),
  ];
  const override = env[TOOL_HOST_MCP_SERVERS_ENV];
  const loadServers = () => enabledMcpServers().filter((server) => server.id !== BROWSER_MCP_ID);
  const servers = override !== undefined
    ? parseMcpServerConfigs(override).filter((server) => server.id !== BROWSER_MCP_ID)
    : loadServers();
  providers.push(
    createMcpProvider({
      servers: servers.map((config) => ({ config })),
      trustedReadOnlyTool: override === undefined ? builtinMcpToolIsReadOnly : () => false,
      ...(override === undefined ? { loadServers } : {}),
    }),
  );
  const gateway = createGatewayProviderFromEnv(env);
  if (gateway) providers.push(gateway);
  return providers;
}


function scrubGatewayEnvironment(env: NodeJS.ProcessEnv): void {
  
  
  delete env[GATEWAY_URL_ENV];
  delete env[GATEWAY_TOKEN_ENV];
  delete env[GATEWAY_TOOLS_ENV];
}


export function startToolHostProcess(
  options: ToolHostProcessOptions = {},
): Promise<ToolHostServer> {
  const env = options.env ?? process.env;
  
  const catalogEnv = { ...env };
  scrubGatewayEnvironment(process.env);
  scrubGatewayEnvironment(env);
  return startToolHostFromEnv(
    env,
    options.providers ?? toolHostProvidersFromEnv(catalogEnv),
  );
}







export async function runToolHostEntry(
  env: NodeJS.ProcessEnv = process.env,
): Promise<ToolHostServer> {
  const server = await startToolHostProcess({ env });
  let stopping: Promise<void> | undefined;
  const shutdown = (signal: string): Promise<void> => {
    stopping ??= (async () => {
      process.stderr.write(`[tool-host] ${signal}: closing ${server.socketPath}\n`);
      await server.close().catch((error: unknown) => {
        process.stderr.write(
          `[tool-host] close failed: ${error instanceof Error ? error.message : String(error)}\n`,
        );
      });
      await terminateWorkspaceProcesses().catch(() => undefined);
    })();
    return stopping;
  };
  process.once("SIGTERM", () => {
    void shutdown("SIGTERM").then(() => process.exit(0));
  });
  process.once("SIGINT", () => {
    void shutdown("SIGINT").then(() => process.exit(0));
  });
  
  if (env[TOOL_HOST_PARENT_WATCH_ENV] === "1") {
    process.stdin.on("end", () => {
      void shutdown("stdin").then(() => process.exit(0));
    });
    process.stdin.resume();
  }
  process.stdout.write(
    `${TOOL_HOST_READY_PREFIX}${JSON.stringify({
      pid: process.pid,
      protocol: TOOL_HOST_PROTOCOL,
      socket: server.socketPath,
    })}\n`,
  );
  return server;
}

export { TOOL_HOST_SOCKET_ENV };
