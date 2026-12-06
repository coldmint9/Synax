import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  TOOL_HOST_MCP_SERVERS_ENV,
  startToolHostProcess,
  toolHostProvidersFromEnv,
} from "./entrypoint.js";
import {
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
  GATEWAY_URL_ENV,
} from "./providers/gateway/index.js";
import {
  TOOL_HOST_SOCKET_ENV,
  TOOL_HOST_TOKEN_ENV,
  type ToolProvider,
} from "./protocol.js";
import type { ToolHostServer } from "./server.js";
import { createEchoProvider } from "./session-registry.js";

const ENV_KEYS = [
  TOOL_HOST_SOCKET_ENV,
  TOOL_HOST_TOKEN_ENV,
  TOOL_HOST_MCP_SERVERS_ENV,
  GATEWAY_URL_ENV,
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
] as const;

const original = new Map<string, string | undefined>();
const roots: string[] = [];
const servers: ToolHostServer[] = [];

beforeEach(() => {
  for (const key of ENV_KEYS) original.set(key, process.env[key]);
});

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  original.clear();
});

function configureGatewayEnv(extra: Record<string, string> = {}): string {
  const root = mkdtempSync(join(tmpdir(), "synax-tool-host-entry-"));
  roots.push(root);
  const socketPath = join(root, "tool-host.sock");
  process.env[TOOL_HOST_SOCKET_ENV] = socketPath;
  process.env[TOOL_HOST_TOKEN_ENV] = "host-token";
  process.env[GATEWAY_URL_ENV] = "http://127.0.0.1:9";
  process.env[GATEWAY_TOKEN_ENV] = "gateway-secret";
  process.env[GATEWAY_TOOLS_ENV] = JSON.stringify(["memory.save"]);
  for (const [key, value] of Object.entries(extra)) process.env[key] = value;
  return socketPath;
}

describe("startToolHostProcess", () => {
  it("always builds an MCP provider, even with no configured server", () => {
    const providers = toolHostProvidersFromEnv({
      ...process.env,
      [TOOL_HOST_MCP_SERVERS_ENV]: "[]",
    });
    const mcp = providers.find(
      (provider) => provider.name === "mcp",
    ) as ToolProvider | undefined;
    expect(mcp).toBeDefined();
    expect(mcp?.tools()).toEqual([]);
    
    expect(mcp?.canServe?.("mcp.late.echo")).toBe(true);
  });

  it("scrubs the gateway token even with an explicit provider catalog", async () => {
    const socketPath = configureGatewayEnv();

    const server = await startToolHostProcess({
      providers: [createEchoProvider()],
    });
    servers.push(server);

    expect(server.socketPath).toBe(socketPath);
    expect(process.env[GATEWAY_TOKEN_ENV]).toBeUndefined();
    expect(process.env[GATEWAY_TOOLS_ENV]).toBeUndefined();
  });

  it("scrubs the gateway credentials after the env-built catalog reads them", async () => {
    configureGatewayEnv({ [TOOL_HOST_MCP_SERVERS_ENV]: "[]" });

    const server = await startToolHostProcess();
    servers.push(server);

    expect(process.env[GATEWAY_TOKEN_ENV]).toBeUndefined();
    expect(process.env[GATEWAY_TOOLS_ENV]).toBeUndefined();
  });
});
