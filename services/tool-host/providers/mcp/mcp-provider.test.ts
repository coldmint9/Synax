import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "../../../local-node/infrastructure/runtime/config/config-types.js";
import {
  builtinMcpToolIsReadOnly, SERENA_MCP_ID,
} from "../../../local-node/infrastructure/runtime/config/builtin-mcp-servers.js";
import type {
  ToolCall,
  ToolEvent,
  ToolProvider,
  ToolProviderContext,
  ToolSessionScope,
} from "../../protocol.js";
import {
  createMcpProvider,
  mcpProviderToolName,
  type McpClientLike,
  type McpServerBinding,
  type McpToolDefinition,
} from "./mcp-provider.js";
import { ToolCatalog } from "../../manifest.js";
import { SessionRegistry } from "../../session-registry.js";

const config: McpServerConfig = {
  id: "fixture",
  name: "Fixture",
  command: process.execPath,
  args: [],
};

class FakeTransport {
  closed = false;
  async start(): Promise<void> {}
  async send(): Promise<void> {}
  async close(): Promise<void> {
    this.closed = true;
  }
}

type CallBehavior = (
  params: { name: string; arguments: Record<string, unknown> },
  options?: { timeout?: number; signal?: AbortSignal },
) => Promise<unknown>;

class FakeClient implements McpClientLike {
  connected = false;
  closed = false;
  listCalls = 0;
  readonly calls: Array<{
    name: string;
    arguments: Record<string, unknown>;
    signal?: AbortSignal;
    timeout?: number;
  }> = [];
  readonly transport: FakeTransport | undefined;

  constructor(
    private readonly definitions: McpToolDefinition[],
    private readonly behavior: CallBehavior = async (params) => ({
      content: [{ type: "text", text: JSON.stringify(params.arguments) }],
    }),
    transport?: FakeTransport,
  ) {
    this.transport = transport;
  }

  async connect(transport: Transport): Promise<void> {
    void transport;
    this.connected = true;
  }

  async listTools(): Promise<{ tools?: unknown[] }> {
    this.listCalls += 1;
    return {
      tools: this.definitions.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        ...(tool.inputSchema ? { inputSchema: tool.inputSchema } : {}),
        ...(tool.readOnlyHint
          ? { annotations: { readOnlyHint: true } }
          : {}),
      })),
    };
  }

  async callTool(
    params: { name: string; arguments: Record<string, unknown> },
    _resultSchema?: unknown,
    options?: { timeout?: number; signal?: AbortSignal },
  ): Promise<unknown> {
    this.calls.push({
      name: params.name,
      arguments: params.arguments,
      ...(options?.signal ? { signal: options.signal } : {}),
      ...(options?.timeout !== undefined ? { timeout: options.timeout } : {}),
    });
    return this.behavior(params, options);
  }

  async close(): Promise<void> {
    this.closed = true;
  }
}

interface Harness {
  clients: FakeClient[];
  transports: FakeTransport[];
  createClient: (binding: McpServerBinding) => McpClientLike;
  createTransport: (
    binding: McpServerBinding,
    workspaceRoot: string,
  ) => Transport;
}

function harness(options: {
  discovery?: Record<string, McpToolDefinition[]>;
  behavior?: Record<string, CallBehavior>;
  fail?: Record<string, string>;
} = {}): Harness {
  const clients: FakeClient[] = [];
  const transports: FakeTransport[] = [];
  const createClient = vi.fn<
    (binding: McpServerBinding) => McpClientLike
  >((binding) => {
    const failure = options.fail?.[binding.config.id];
    if (failure) throw new Error(failure);
    const transport = new FakeTransport();
    transports.push(transport);
    const client = new FakeClient(
      options.discovery?.[binding.config.id] ?? [],
      options.behavior?.[binding.config.id],
      transport,
    );
    clients.push(client);
    return client;
  });
  const createTransport = vi.fn<
    (binding: McpServerBinding, workspaceRoot: string) => Transport
  >(() => {
    const transport = new FakeTransport();
    transports.push(transport);
    return transport as unknown as Transport;
  });
  return { clients, transports, createClient, createTransport };
}

function scope(sessionId: string): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot: "/tmp/tool-host-mcp",
    readOnly: false,
    unrestricted: false,
    limits: {
      maxConcurrentCalls: 4,
      maxInputBytes: 8 * 1024 * 1024,
      deadlineMs: 60_000,
    },
  };
}

function context(
  controller: AbortController,
  overrides: Partial<ToolProviderContext> = {},
): ToolProviderContext {
  return {
    requestId: "req-1",
    sessionId: "s1",
    runId: "run-1",
    callId: "call-1",
    workspaceRoot: "/tmp/tool-host-mcp",
    readOnly: false,
    unrestricted: false,
    deadlineMs: 60_000,
    deadline: Date.now() + 60_000,
    signal: controller.signal,
    metadata: {},
    progress: vi.fn(),
    emitProgress: vi.fn(),
    ...overrides,
  };
}

function call(tool: string, input: unknown, sessionId = "s1"): ToolCall {
  return {
    requestId: "req-1",
    sessionId,
    runId: "run-1",
    callId: "call-1",
    tool,
    input,
    metadata: {},
  };
}

async function collect(
  iterable: AsyncIterable<ToolEvent>,
): Promise<ToolEvent[]> {
  const events: ToolEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

describe("mcp provider manifest", () => {
  it("maps MCP tools to mcp.* entries and defaults to write", () => {
    const provider = createMcpProvider({
      servers: [{
        config,
        tools: [
          {
            name: "echo",
            description: "Echo text",
            inputSchema: { type: "object", properties: { text: { type: "string" } } },
          },
          { name: "list_windows", readOnlyHint: true },
          { name: "explicit_read", mutability: "read" },
        ],
      }],
    });
    const entries = provider.tools();
    expect(entries.map((entry) => entry.name)).toEqual([
      "mcp.fixture.echo",
      "mcp.fixture.list_windows",
      "mcp.fixture.explicit_read",
    ]);
    expect(entries[0]).toMatchObject({
      route: "rpc",
      category: "mcp",
      description: "Echo text",
      
      mutability: "write",
      inputSchema: {
        type: "object",
        properties: { text: { type: "string" } },
      },
    });
    expect(entries[1].mutability).toBe("write");
    expect(entries[2].mutability).toBe("read");
    expect(mcpProviderToolName("fixture", "a b")).toBe("mcp.fixture.a_b");
    
    const catalog = new ToolCatalog([provider]);
    expect(catalog.tools).toEqual(entries.map((entry) => entry.name).sort());
  });

  it("rejects duplicate server ids and duplicate tool names", () => {
    expect(() =>
      createMcpProvider({
        servers: [
          { config, tools: [] },
          { config: { ...config }, tools: [] },
        ],
      }),
    ).toThrow(/duplicate MCP server id/);
    expect(() =>
      createMcpProvider({
        servers: [{
          config,
          tools: [{ name: "a b" }, { name: "a_b" }],
        }],
      }),
    ).toThrow(/duplicate MCP tool name/);
  });
});

describe("mcp provider session lifecycle", () => {
  it("independently enforces the bundled runtime's exact read surface", async () => {
    const builtin = { ...config, id: SERENA_MCP_ID, builtin: true };
    const fake = harness({
      discovery: {
        [builtin.id]: [
          { name: "find_symbol" },
          { name: "replace_symbol_body", readOnlyHint: true },
          { name: "unrecognized_lookup", readOnlyHint: true },
        ],
        fixture: [{ name: "find_symbol", readOnlyHint: true }],
      },
    });
    let enabled = true;
    const provider = createMcpProvider({
      servers: [{ config: builtin }, { config }],
      loadServers: () => [{ ...builtin, enabled }, config],
      trustedReadOnlyTool: builtinMcpToolIsReadOnly,
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession({ ...scope("s1"), readOnly: true });
    expect(provider.manifestForSession("s1")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: `mcp.${builtin.id}.find_symbol`, mutability: "read" }),
      expect.objectContaining({ name: `mcp.${builtin.id}.replace_symbol_body`, mutability: "write" }),
      expect.objectContaining({ name: "mcp.fixture.find_symbol", mutability: "write" }),
    ]));
    const run = async (name: string, args: object = {}) => (await collect(provider.execute(
      call(name, args), context(new AbortController(), { readOnly: true }),
    ))).at(-1);
    expect(await run(`mcp.${builtin.id}.find_symbol`, { scope: "workspace" })).toMatchObject({
      type: "result", isError: false,
    });
    for (const name of [
      `mcp.${builtin.id}.replace_symbol_body`, `mcp.${builtin.id}.unrecognized_lookup`, "mcp.fixture.find_symbol",
    ]) {
      expect(await run(name)).toMatchObject({ type: "result", isError: true, result: { error: expect.stringContaining("Read-only") } });
    }
    expect(fake.clients.flatMap((client) => client.calls).map(({ name, arguments: args }) => [name, args]))
      .toEqual([["find_symbol", { scope: "workspace" }]]);
    enabled = false;
    expect(await run(`mcp.${builtin.id}.find_symbol`)).toMatchObject({
      type: "result", isError: true, result: { error: expect.stringContaining("disabled") },
    });
    expect(fake.clients.flatMap((client) => client.calls)).toHaveLength(1);
    await provider.closeSession("s1");
  });

  it("connects per session and exposes discovered tools", async () => {
    const fake = harness({
      discovery: {
        fixture: [
          { name: "echo", description: "Echo" },
          { name: "list_windows", readOnlyHint: true },
        ],
      },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    expect(fake.clients).toHaveLength(1);
    expect(fake.clients[0].connected).toBe(true);
    expect(fake.clients[0].listCalls).toBe(1);
    expect(provider.manifestForSession("s1").map((entry) => entry.name)).toEqual([
      "mcp.fixture.echo",
      "mcp.fixture.list_windows",
    ]);
    expect(provider.manifestForSession("s1")[0].mutability).toBe("write");
    expect(provider.manifestForSession("s1")[1].mutability).toBe("write");
  });

  it("connects only the servers named by the session and reuses them on reconcile", async () => {
    const fake = harness({
      discovery: {
        one: [{ name: "echo" }],
        two: [{ name: "echo" }],
      },
    });
    const provider = createMcpProvider({
      servers: [
        { config: { ...config, id: "one", name: "One" }, tools: [] },
        { config: { ...config, id: "two", name: "Two" }, tools: [] },
      ],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    const catalog = new ToolCatalog([provider]);
    await catalog.openSession(scope("s1"), ["mcp.one.echo"]);
    expect(fake.clients).toHaveLength(1);

    const first = fake.clients[0];
    await catalog.reconcileSession(scope("s1"), [
      "mcp.one.echo",
      "mcp.two.echo",
    ]);
    expect(fake.clients).toHaveLength(2);
    expect(first.closed).toBe(false);

    await catalog.reconcileSession(scope("s1"), ["mcp.one.echo"]);
    expect(first.closed).toBe(false);
    expect(fake.clients[1].closed).toBe(true);
  });

  it("reconcileSession keeps the first connection and closes a removed server", async () => {
    const fake = harness({
      discovery: {
        one: [{ name: "echo" }],
        two: [{ name: "echo" }],
      },
    });
    const provider = createMcpProvider({
      servers: [
        { config: { ...config, id: "one", name: "One" }, tools: [] },
        { config: { ...config, id: "two", name: "Two" }, tools: [] },
      ],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"), ["mcp.one.echo"]);
    const first = fake.clients[0];
    expect(fake.clients).toHaveLength(1);
    expect(first.listCalls).toBe(1);

    await provider.reconcileSession(scope("s1"), [
      "mcp.one.echo",
      "mcp.two.echo",
    ]);
    expect(fake.clients).toHaveLength(2);
    expect(first.closed).toBe(false);
    expect(first.listCalls).toBe(1);

    await provider.reconcileSession(scope("s1"), ["mcp.one.echo"]);
    
    expect(fake.clients).toHaveLength(2);
    expect(first.closed).toBe(false);
    expect(first.listCalls).toBe(1);
    expect(fake.clients[1].closed).toBe(true);
    expect(provider.manifestForSession("s1").map((entry) => entry.name)).toEqual([
      "mcp.one.echo",
    ]);
  });

  it("keeps colliding sanitized tool names reachable under distinct ids", async () => {
    const fake = harness({
      discovery: { fixture: [{ name: "a b" }, { name: "a_b" }] },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    const suffix = createHash("sha256")
      .update("fixture\0a_b")
      .digest("hex")
      .slice(0, 8);
    const collided = `mcp.fixture.a_b_${suffix}`;
    const catalog = new ToolCatalog([provider]);
    await catalog.openSession(scope("s1"), ["mcp.fixture.a_b", collided]);

    
    
    const reachable = catalog.reachableTools("s1", [
      "mcp.fixture.a_b",
      collided,
    ]);
    expect(reachable.map((entry) => entry.name)).toEqual([
      "mcp.fixture.a_b",
      collided,
    ]);

    await collect(
      provider.execute(
        call("mcp.fixture.a_b", {}),
        context(new AbortController()),
      ),
    );
    await collect(
      provider.execute(call(collided, {}), context(new AbortController())),
    );
    
    expect(fake.clients[0].calls.map((entry) => entry.name)).toEqual([
      "a b",
      "a_b",
    ]);
  });

  it("uses the live catalog for a server enabled after the host started", async () => {
    const fake = harness({ discovery: { late: [{ name: "echo" }] } });
    const late = { ...config, id: "late", name: "Late" };
    const provider = createMcpProvider({
      servers: [],
      loadServers: () => [late],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    const catalog = new ToolCatalog([provider]);
    await catalog.openSession(scope("s1"), ["mcp.late.echo"]);
    expect(fake.clients).toHaveLength(1);
    expect(provider.manifestForSession("s1").map((entry) => entry.name)).toEqual([
      "mcp.late.echo",
    ]);
  });

  it("registers without a predeclared snapshot and exposes the session's discovery", async () => {
    const fake = harness({
      discovery: { fixture: [{ name: "echo", description: "Echo" }] },
    });
    const provider = createMcpProvider({
      servers: [{ config }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    
    expect(provider.tools()).toEqual([]);
    const catalog = new ToolCatalog([provider]);
    expect(catalog.claims("mcp.fixture.echo")).toBe(true);

    await catalog.openSession(scope("s1"), ["mcp.fixture.echo"]);
    expect(
      catalog
        .reachableTools("s1", ["mcp.fixture.echo"])
        .map((entry) => entry.name),
    ).toEqual(["mcp.fixture.echo"]);
    
    expect(catalog.reachableTools("s1", ["mcp.fixture.other"])).toEqual([]);
  });

  it("keeps clients separate per session and closes only the released one", async () => {
    const fake = harness({ discovery: { fixture: [{ name: "echo" }] } });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    await provider.openSession(scope("s2"));
    expect(fake.clients).toHaveLength(2);
    expect(fake.clients[0]).not.toBe(fake.clients[1]);

    await provider.closeSession("s1");
    expect(fake.clients[0].closed).toBe(true);
    expect(fake.clients[1].closed).toBe(false);
    await expect(
      collect(
        provider.execute(
          call("mcp.fixture.echo", {}, "s1"),
          context(new AbortController(), { sessionId: "s1" }),
        ),
      ),
    ).rejects.toMatchObject({ code: "SESSION_RELEASED" });
    expect(provider.manifestForSession("s2")).toHaveLength(1);

    
    await provider.closeSession("s1");
  });

  it("honours per-session server selection", async () => {
    const second: McpServerConfig = { ...config, id: "other", name: "Other" };
    const fake = harness({
      discovery: {
        fixture: [{ name: "echo" }],
        other: [{ name: "other_tool" }],
      },
    });
    const provider = createMcpProvider({
      servers: [
        { config, tools: [] },
        { config: second, tools: [] },
      ],
      serversForSession: (value) =>
        value.sessionId === "s1" ? ["fixture"] : ["other"],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    await provider.openSession(scope("s2"));
    expect(fake.createClient).toHaveBeenCalledTimes(2);
    expect(provider.manifestForSession("s1").map((entry) => entry.name)).toEqual([
      "mcp.fixture.echo",
    ]);
    expect(provider.manifestForSession("s2").map((entry) => entry.name)).toEqual([
      "mcp.other.other_tool",
    ]);
  });
});

describe("mcp provider execution", () => {
  it("returns text and structured content with a progress event", async () => {
    const behavior = vi.fn(async (params: {
      name: string;
      arguments: Record<string, unknown>;
    }) => ({
      content: [{ type: "text", text: `echo:${params.arguments.text}` }],
      structuredContent: { echoed: true },
    }));
    const fake = harness({
      discovery: { fixture: [{ name: "echo" }] },
      behavior: { fixture: behavior },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    const contextValue = context(new AbortController());
    const events = await collect(
      provider.execute(
        call("mcp.fixture.echo", { text: "hi" }),
        contextValue,
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: false,
      result: {
        ok: true,
        text: "echo:hi",
        structuredContent: { echoed: true },
      },
    });
    expect(behavior).toHaveBeenCalledWith(
      { name: "echo", arguments: { text: "hi" } },
      expect.objectContaining({
        timeout: 60_000,
        signal: expect.any(AbortSignal),
      }),
    );
    expect(
      (contextValue.emitProgress as ReturnType<typeof vi.fn>).mock.calls,
    ).toContainEqual([{ message: "calling fixture/echo" }]);
  });

  it("passes a server's callTimeoutMs to the client instead of the provider default", async () => {
    const behavior = vi.fn(async () => ({
      content: [{ type: "text", text: "ok" }],
    }));
    const fake = harness({
      discovery: { fixture: [{ name: "echo" }] },
      behavior: { fixture: behavior },
    });
    const provider = createMcpProvider({
      servers: [{ config: { ...config, callTimeoutMs: 4_321 }, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
      callTimeoutMs: 60_000,
    });
    await provider.openSession(scope("s1"));
    await collect(
      provider.execute(
        call("mcp.fixture.echo", {}),
        context(new AbortController()),
      ),
    );
    expect(fake.clients[0].calls).toHaveLength(1);
    expect(fake.clients[0].calls[0].timeout).toBe(4_321);
    expect(behavior).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ timeout: 4_321 }),
    );
  });

  it("tells the model the outcome is unknown when a write tool fails", async () => {
    const fake = harness({
      discovery: {
        fixture: [{ name: "write_it" }, { name: "read_it", readOnlyHint: true }],
      },
      behavior: {
        fixture: async () => {
          throw new Error("transport died mid-call");
        },
      },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [{ name: "read_it", mutability: "read" }] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));

    const write = await collect(
      provider.execute(
        call("mcp.fixture.write_it", {}),
        context(new AbortController()),
      ),
    );
    expect(write.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        error: expect.stringContaining(
          "may have executed; re-read the target before retrying",
        ),
      },
    });

    const read = await collect(
      provider.execute(
        call("mcp.fixture.read_it", {}),
        context(new AbortController()),
      ),
    );
    const readError = (read.at(-1) as { result: { error: string } }).result
      .error;
    expect(readError).toContain("transport died mid-call");
    expect(readError).not.toContain("may have executed");
  });

  it("maps an MCP tool error to a model-readable result", async () => {
    const fake = harness({
      discovery: { fixture: [{ name: "danger" }] },
      behavior: {
        fixture: async () => ({
          isError: true,
          content: [{ type: "text", text: "side effect failed" }],
        }),
      },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    const events = await collect(
      provider.execute(
        call("mcp.fixture.danger", {}),
        context(new AbortController()),
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        ok: false,
        text: "side effect failed",
        error: "side effect failed",
      },
    });
  });

  it("refuses a write tool in a read-only session without calling the server", async () => {
    const behavior = vi.fn(async () => ({ content: [] }));
    const fake = harness({
      discovery: {
        fixture: [
          { name: "echo" },
          { name: "list_windows", readOnlyHint: true },
          { name: "advisory_only", readOnlyHint: true },
        ],
      },
      behavior: { fixture: behavior },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [{ name: "list_windows", mutability: "read" }] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));

    const denied = await collect(
      provider.execute(
        call("mcp.fixture.echo", {}),
        context(new AbortController(), { readOnly: true }),
      ),
    );
    expect(denied.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        error: expect.stringContaining("Read-only session cannot run"),
        mutability: "write",
      },
    });
    expect(behavior).not.toHaveBeenCalled();

    const untrusted = await collect(provider.execute(
      call("mcp.fixture.advisory_only", {}), context(new AbortController(), { readOnly: true }),
    ));
    expect(untrusted.at(-1)).toMatchObject({
      type: "result", isError: true, result: { error: expect.stringContaining("Read-only") },
    });
    expect(behavior).not.toHaveBeenCalled();

    const allowed = await collect(
      provider.execute(
        call("mcp.fixture.list_windows", {}),
        context(new AbortController(), { readOnly: true }),
      ),
    );
    expect(allowed.at(-1)).toMatchObject({ type: "result", isError: false });
    expect(behavior).toHaveBeenCalledTimes(1);
  });

  it("reports an unknown tool and an unavailable server as tool errors", async () => {
    const fake = harness({ fail: { fixture: "binary missing" } });
    const provider = createMcpProvider({
      servers: [{
        config,
        tools: [{ name: "echo" }],
      }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    expect(provider.sessionDiagnostics("s1").servers.fixture).toContain(
      "binary missing",
    );

    const unknown = await collect(
      provider.execute(
        call("mcp.fixture.other", {}),
        context(new AbortController()),
      ),
    );
    expect(unknown.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { error: expect.stringContaining("not available") },
    });

    const unavailable = await collect(
      provider.execute(
        call("mcp.fixture.echo", {}),
        context(new AbortController()),
      ),
    );
    expect(unavailable.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        error: expect.stringContaining("binary missing"),
        server: "fixture",
      },
    });
  });

  it("drops a dead connection and reconnects on the next call", async () => {
    let calls = 0;
    const behavior = vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new Error("transport died");
      return { content: [{ type: "text", text: "recovered" }] };
    });
    const fake = harness({
      discovery: { fixture: [{ name: "echo" }] },
      behavior: { fixture: behavior },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    expect(fake.clients).toHaveLength(1);

    const first = await collect(
      provider.execute(
        call("mcp.fixture.echo", {}),
        context(new AbortController()),
      ),
    );
    expect(first.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { error: expect.stringContaining("transport died") },
    });
    expect(fake.clients[0].closed).toBe(true);

    const second = await collect(
      provider.execute(
        call("mcp.fixture.echo", {}),
        context(new AbortController()),
      ),
    );
    expect(second.at(-1)).toMatchObject({
      type: "result",
      isError: false,
      result: { text: "recovered" },
    });
    expect(fake.clients).toHaveLength(2);
  });

  it("fails ensure when configured to treat connection errors as fatal", async () => {
    const fake = harness({ fail: { fixture: "binary missing" } });
    const provider = createMcpProvider({
      servers: [{ config, tools: [{ name: "echo" }] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
      failOnConnectionError: true,
    });
    await expect(provider.openSession(scope("s1"))).rejects.toThrow(
      /MCP server setup failed: fixture: binary missing/,
    );
  });

  it("rejects non-object arguments without calling the server", async () => {
    const behavior = vi.fn(async () => ({ content: [] }));
    const fake = harness({
      discovery: { fixture: [{ name: "echo" }] },
      behavior: { fixture: behavior },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    const events = await collect(
      provider.execute(
        call("mcp.fixture.echo", ["not", "an", "object"]),
        context(new AbortController()),
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { error: expect.stringContaining("JSON object") },
    });
    expect(behavior).not.toHaveBeenCalled();
  });

  it("propagates cancellation instead of returning a result", async () => {
    const started = Promise.withResolvers<void>();
    const fake = harness({
      discovery: { fixture: [{ name: "slow" }] },
      behavior: {
        fixture: (_params, options) =>
          new Promise((_, reject) => {
            const signal = options?.signal;
            started.resolve();
            if (signal?.aborted) {
              reject(signal.reason);
              return;
            }
            signal?.addEventListener(
              "abort",
              () => reject(signal.reason),
              { once: true },
            );
          }),
      },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
    await provider.openSession(scope("s1"));
    const controller = new AbortController();
    const pending = collect(
      provider.execute(
        call("mcp.fixture.slow", {}),
        context(controller),
      ),
    );
    await started.promise;
    controller.abort(new Error("cancelled by test"));
    await expect(pending).rejects.toThrow("cancelled by test");
  });

  it("truncates long results and describes non-text content", async () => {
    const fake = harness({
      discovery: { fixture: [{ name: "long" }, { name: "image" }] },
      behavior: {
        fixture: async (params) => {
          if (params.name === "image") {
            return {
              content: [{
                type: "image",
                mimeType: "image/png",
                data: "aGk=",
              }],
            };
          }
          return {
            content: [{ type: "text", text: "x".repeat(100) }],
          };
        },
      },
    });
    const provider = createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
      maxResultChars: 30,
    });
    await provider.openSession(scope("s1"));
    const contextValue = context(new AbortController());
    const events = await collect(
      provider.execute(
        call("mcp.fixture.long", {}),
        contextValue,
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      result: {
        text: expect.stringContaining("… [truncated at 30 chars]"),
      },
    });
    expect(
      (contextValue.emitProgress as ReturnType<typeof vi.fn>).mock.calls,
    ).toContainEqual([{
      message: "MCP result truncated",
      data: { limit: 30, chars: 100 },
    }]);

    const image = await collect(
      provider.execute(
        call("mcp.fixture.image", {}),
        context(new AbortController()),
      ),
    );
    expect(image.at(-1)).toMatchObject({
      type: "result",
      result: { text: "[image image/png 2 bytes]" },
    });
  });
});

describe("mcp provider admission", () => {
  const reader: ToolProvider = {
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

  function controlHandler(dispatched: string[]): ToolProvider {
    return {
      name: "engine-controls",
      tools: () => [
        {
          name: "mcp.list",
          description: "List MCP servers.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "read",
        },
      ],
      async *execute(callValue): AsyncIterable<ToolEvent> {
        dispatched.push(callValue.tool);
        yield { type: "result", result: { handled: callValue.tool } };
      },
    };
  }

  function mcpWith(fake: Harness) {
    return createMcpProvider({
      servers: [{ config, tools: [] }],
      createClient: fake.createClient,
      createTransport: fake.createTransport,
    });
  }

  async function callThrough(
    registry: SessionRegistry,
    tool: string,
  ): Promise<unknown> {
    const begun = registry.beginCall({
      requestId: `req-${tool}`,
      sessionId: "s1",
      runId: "run-1",
      callId: `call-${tool}`,
      tool,
      input: {},
      deadlineMs: 60_000,
    });
    if (begun.kind !== "execute") {
      throw new Error(`expected to execute ${tool}, got ${begun.kind}`);
    }
    const active = begun.call;
    const output = await active.handle.execute(
      active.input,
      context(new AbortController(), {
        requestId: active.requestId,
        sessionId: active.sessionId,
        callId: active.callId,
      }),
    );
    registry.finishCall(active.requestId, {
      ok: true,
      result: output.result,
      isError: output.isError === true,
    });
    return output.result;
  }

  it("claims only discovered-style server tool names", () => {
    const provider = mcpWith(harness());
    expect(provider.canServe("mcp.fixture.echo")).toBe(true);
    expect(provider.canServe("mcp.fixture.search.code")).toBe(true);
    expect(provider.canServe("mcp.list")).toBe(false);
    expect(provider.canServe("mcp.enable")).toBe(false);
    expect(provider.canServe("mcp.disable")).toBe(false);
    
    expect(provider.canServe("git.merge.read")).toBe(false);
    expect(provider.canServe("code.run")).toBe(false);
    expect(provider.canServe("mcp.fixture")).toBe(false);
    expect(provider.canServe("mcp..echo")).toBe(false);
    expect(provider.canServe("mcp_fixture_echo")).toBe(false);
  });

  it("opens no MCP session for engine control ids", async () => {
    const fake = harness({ discovery: { fixture: [{ name: "echo" }] } });
    const catalog = new ToolCatalog([reader, mcpWith(fake)]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const ensured = await registry.ensure({
      sessionId: "s1",
      workspaceRoot: "/tmp/tool-host-mcp",
      allowedTools: ["file_read", "mcp_list"],
    });
    expect(ensured.session.allowedTools).toEqual(["file_read"]);
    expect(fake.createClient).not.toHaveBeenCalled();
    expect(catalog.claims("mcp_list")).toBe(false);
    expect(catalog.claims("mcp.list")).toBe(false);
    await registry.release({ sessionId: "s1" });
  });

  it("opens no MCP session when no MCP tool is declared", async () => {
    const fake = harness({ discovery: { fixture: [{ name: "echo" }] } });
    const catalog = new ToolCatalog([reader, mcpWith(fake)]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    await registry.ensure({
      sessionId: "s1",
      workspaceRoot: "/tmp/tool-host-mcp",
      allowedTools: ["file_read"],
    });
    expect(fake.createClient).not.toHaveBeenCalled();
    await registry.release({ sessionId: "s1" });
  });

  it("connects once and dispatches a declared server tool", async () => {
    const fake = harness({ discovery: { fixture: [{ name: "echo" }] } });
    const catalog = new ToolCatalog([reader, mcpWith(fake)]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const ensured = await registry.ensure({
      sessionId: "s1",
      workspaceRoot: "/tmp/tool-host-mcp",
      allowedTools: ["file_read", "mcp_fixture_echo"],
    });
    expect(ensured.session.allowedTools).toEqual([
      "file_read",
      "mcp_fixture_echo",
    ]);
    expect(fake.createClient).toHaveBeenCalledTimes(1);
    expect(await callThrough(registry, "mcp_fixture_echo")).toMatchObject({
      ok: true,
      text: "{}",
    });
    expect(fake.clients[0]?.calls.map((entry) => entry.name)).toEqual(["echo"]);
    await registry.release({ sessionId: "s1" });
  });

  it("keeps a control name on its own declared handler", async () => {
    const dispatched: string[] = [];
    const fake = harness({ discovery: { fixture: [{ name: "echo" }] } });
    const catalog = new ToolCatalog([controlHandler(dispatched), mcpWith(fake)]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const ensured = await registry.ensure({
      sessionId: "s1",
      workspaceRoot: "/tmp/tool-host-mcp",
      allowedTools: ["mcp_list"],
    });
    expect(ensured.session.allowedTools).toEqual(["mcp_list"]);
    expect(fake.createClient).not.toHaveBeenCalled();
    expect(await callThrough(registry, "mcp_list")).toEqual({
      handled: "mcp.list",
    });
    expect(dispatched).toEqual(["mcp.list"]);
    await registry.release({ sessionId: "s1" });
  });
});
