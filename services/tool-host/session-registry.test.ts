import { describe, expect, it, vi } from "vitest";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "../local-node/infrastructure/runtime/config/config-types.js";
import { ToolCatalog } from "./manifest.js";
import type { ToolEvent, ToolProvider } from "./protocol.js";
import { SessionRegistry } from "./session-registry.js";
import {
  createMcpProvider,
  type McpClientLike,
  type McpServerBinding,
  type McpToolDefinition,
} from "./providers/mcp/mcp-provider.js";

const config: McpServerConfig = {
  id: "fixture",
  name: "Fixture",
  command: process.execPath,
  args: [],
};

class FakeTransport {
  async start(): Promise<void> {}
  async send(): Promise<void> {}
  async close(): Promise<void> {}
}

class FakeClient implements McpClientLike {
  constructor(private readonly definitions: readonly McpToolDefinition[]) {}

  async connect(): Promise<void> {}

  async listTools(): Promise<{ tools?: unknown[] }> {
    return {
      tools: this.definitions.map((tool) => ({
        name: tool.name,
        ...(tool.readOnlyHint
          ? { annotations: { readOnlyHint: true } }
          : {}),
      })),
    };
  }

  async callTool(params: {
    name: string;
    arguments: Record<string, unknown>;
  }): Promise<unknown> {
    return {
      content: [{ type: "text", text: JSON.stringify(params.arguments) }],
    };
  }

  async close(): Promise<void> {}
}

const workspaceProvider: ToolProvider = {
  name: "workspace",
  tools: () => [
    {
      name: "file.read",
      description: "Read a file.",
      inputSchema: { type: "object" },
      route: "rpc",
      mutability: "read",
    },
  ],
  async *execute(): AsyncIterable<ToolEvent> {
    yield { type: "result", result: { read: true } };
  },
};

function buildRegistry(discovery: readonly McpToolDefinition[]) {
  const clients: FakeClient[] = [];
  const createClient = vi.fn(
    (_binding: McpServerBinding): McpClientLike => {
      const client = new FakeClient(discovery);
      clients.push(client);
      return client;
    },
  );
  const createTransport = vi.fn(
    (_binding: McpServerBinding, _workspaceRoot: string): Transport =>
      new FakeTransport() as unknown as Transport,
  );
  const mcp = createMcpProvider({
    servers: [{ config }],
    createClient,
    createTransport,
  });
  const catalog = new ToolCatalog([workspaceProvider, mcp]);
  const registry = new SessionRegistry(catalog.sessionProviders(), catalog);
  return { catalog, registry, createClient, clients };
}

function ensure(registry: SessionRegistry, allowedTools: string[]) {
  return registry.ensure({
    sessionId: "s1",
    workspaceRoot: "/tmp/tool-host-registry",
    readOnly: false,
    unrestricted: false,
    allowedTools,
  });
}

async function callThrough(
  registry: SessionRegistry,
  tool: string,
  input: unknown,
): Promise<unknown> {
  const begun = registry.beginCall({
    requestId: `req-${tool}`,
    sessionId: "s1",
    runId: "run-1",
    callId: `call-${tool}`,
    tool,
    input,
    deadlineMs: 60_000,
  });
  if (begun.kind !== "execute") {
    throw new Error(`expected to execute ${tool}, got ${begun.kind}`);
  }
  const active = begun.call;
  const output = await active.handle.execute(active.input, {
    requestId: active.requestId,
    sessionId: active.sessionId,
    runId: active.runId,
    callId: active.callId,
    workspaceRoot: active.workspaceRoot,
    readOnly: active.readOnly,
    unrestricted: active.unrestricted,
    deadlineMs: active.deadlineMs,
    deadline: Date.now() + active.deadlineMs,
    signal: active.signal,
    metadata: active.metadata,
    progress: () => undefined,
    emitProgress: () => undefined,
  });
  registry.finishCall(active.requestId, {
    ok: true,
    result: output.result,
    isError: output.isError === true,
  });
  return output.result;
}

describe("session registry dynamic admission", () => {
  it("re-ensures a session when only its unrestricted tier changes", async () => {
    const { registry } = buildRegistry([]);
    const scope = {
      sessionId: "s1",
      workspaceRoot: "/tmp/tool-host-registry",
      readOnly: false,
      allowedTools: ["file.read"],
    };

    const first = await registry.ensure({ ...scope, unrestricted: false });
    expect(first.session.unrestricted).toBe(false);

    const second = await registry.ensure({ ...scope, unrestricted: true });
    expect(second.session.unrestricted).toBe(true);

    await registry.release({ sessionId: "s1" });
  });

  it("opens discovery for a dynamic name added to an existing session", async () => {
    const { catalog, registry, createClient } = buildRegistry([
      { name: "echo", readOnlyHint: true },
    ]);

    const first = await ensure(registry, ["file_read"]);
    expect(first.session.allowedTools).toEqual(["file_read"]);
    expect(createClient).not.toHaveBeenCalled();

    const second = await ensure(registry, ["file_read", "mcp_fixture_echo"]);
    expect(second.created).toBe(false);
    expect(second.session.allowedTools).toEqual([
      "file_read",
      "mcp_fixture_echo",
    ]);
    expect(createClient).toHaveBeenCalledTimes(1);

    catalog.rememberSession(second.session);
    expect(catalog.manifest("s1").map((entry) => entry.name)).toEqual([
      "file_read",
      "mcp_fixture_echo",
    ]);

    const third = await ensure(registry, ["file_read", "mcp_fixture_echo"]);
    expect(third.created).toBe(false);
    expect(third.session.allowedTools).toEqual([
      "file_read",
      "mcp_fixture_echo",
    ]);
    expect(createClient).toHaveBeenCalledTimes(1);
    expect(
      await callThrough(registry, "mcp_fixture_echo", { text: "hi" }),
    ).toMatchObject({ ok: true, text: '{"text":"hi"}' });

    await registry.release({ sessionId: "s1" });
  });

  it("keeps the MCP connection when one more discovered tool is admitted", async () => {
    const { registry, createClient } = buildRegistry([
      { name: "echo", readOnlyHint: true },
      { name: "list", readOnlyHint: true },
    ]);

    await ensure(registry, ["mcp_fixture_echo"]);
    expect(createClient).toHaveBeenCalledTimes(1);

    const second = await ensure(registry, [
      "mcp_fixture_echo",
      "mcp_fixture_list",
    ]);
    expect(second.created).toBe(false);
    expect(second.session.allowedTools).toEqual([
      "mcp_fixture_echo",
      "mcp_fixture_list",
    ]);
    expect(createClient).toHaveBeenCalledTimes(1);

    await registry.release({ sessionId: "s1" });
  });

  it("does not open a provider for a name no provider claims", async () => {
    const { registry, createClient } = buildRegistry([{ name: "echo" }]);

    const first = await ensure(registry, ["file_read"]);
    expect(first.session.allowedTools).toEqual(["file_read"]);

    const second = await ensure(registry, ["file_read", "totally_unknown"]);
    expect(second.created).toBe(false);
    expect(second.session.allowedTools).toEqual(["file_read"]);
    expect(createClient).not.toHaveBeenCalled();

    await registry.release({ sessionId: "s1" });
  });

  it("keeps the fast path when a claimed name is never discovered", async () => {
    const { registry, createClient } = buildRegistry([{ name: "echo" }]);

    await ensure(registry, ["file_read"]);
    const second = await ensure(registry, ["file_read", "mcp_fixture_missing"]);
    expect(second.session.allowedTools).toEqual(["file_read"]);
    expect(createClient).toHaveBeenCalledTimes(1);

    const third = await ensure(registry, ["file_read", "mcp_fixture_missing"]);
    expect(third.created).toBe(false);
    expect(createClient).toHaveBeenCalledTimes(1);

    await registry.release({ sessionId: "s1" });
  });
});
