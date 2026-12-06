









import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import type { McpServerConfig } from "../local-node/infrastructure/runtime/config/config-types.js";
import { toModelToolName } from "../local-node/modules/agent-runtime/loop-ai-tools.js";
import { ToolCatalog } from "./manifest.js";
import { SessionRegistry } from "./session-registry.js";
import { createBrowserProvider } from "./providers/browser/index.js";
import { createCodeProvider } from "./providers/code/index.js";
import { createWorkspaceProvider } from "./providers/workspace/index.js";
import {
  createMcpProvider,
  mcpProviderToolName,
  type McpClientLike,
  type McpServerBinding,
  type McpToolDefinition,
} from "./providers/mcp/index.js";
import type {
  ToolCall,
  ToolEvent,
  ToolProvider,
  ToolProviderContext,
} from "./protocol.js";

const SESSION = "session-alias";
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true, maxRetries: 3 });
  }
});

function workspaceRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "tool-host-alias-"));
  roots.push(root);
  return root;
}


function recording(provider: ToolProvider): {
  provider: ToolProvider;
  dispatched: string[];
} {
  const dispatched: string[] = [];
  const wrapped: ToolProvider = {
    name: provider.name,
    tools: () => provider.tools(),
    execute(call: ToolCall): AsyncIterable<ToolEvent> {
      dispatched.push(call.tool);
      return (async function* () {
        yield { type: "result" as const, result: { tool: call.tool } };
      })();
    },
    ...(provider.canServe
      ? { canServe: (name: string) => provider.canServe!(name) }
      : {}),
    ...(provider.sessionTools
      ? { sessionTools: (sessionId: string) => provider.sessionTools!(sessionId) }
      : {}),
  };
  return { provider: wrapped, dispatched };
}

class FakeTransport {
  async start(): Promise<void> {}
  async send(): Promise<void> {}
  async close(): Promise<void> {}
}

class FakeMcpClient implements McpClientLike {
  readonly calls: Array<{
    name: string;
    arguments: Record<string, unknown>;
  }> = [];

  constructor(private readonly tools: McpToolDefinition[]) {}

  async connect(): Promise<void> {}

  async listTools(): Promise<{ tools?: unknown[] }> {
    return {
      tools: this.tools.map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
      })),
    };
  }

  async callTool(params: {
    name: string;
    arguments: Record<string, unknown>;
  }): Promise<unknown> {
    this.calls.push({ name: params.name, arguments: params.arguments });
    return { content: [{ type: "text", text: "ok" }] };
  }

  async close(): Promise<void> {}
}

const MCP_CONFIG: McpServerConfig = {
  id: "fixture",
  name: "Fixture",
  command: process.execPath,
  args: [],
};

function mcpProvider(discovered: McpToolDefinition[]): {
  provider: ToolProvider;
  clients: FakeMcpClient[];
} {
  const clients: FakeMcpClient[] = [];
  const provider = createMcpProvider({
    servers: [{ config: MCP_CONFIG, tools: [] }],
    createClient: (binding: McpServerBinding) => {
      void binding;
      const client = new FakeMcpClient(discovered);
      clients.push(client);
      return client;
    },
    createTransport: () => new FakeTransport() as unknown as Transport,
  });
  return { provider, clients };
}

function context(
  call: ToolCall,
  workspace: string,
  readOnly: boolean,
): ToolProviderContext {
  return {
    requestId: call.requestId,
    sessionId: call.sessionId,
    runId: call.runId,
    callId: call.callId,
    workspaceRoot: workspace,
    readOnly,
    unrestricted: false,
    deadlineMs: 5_000,
    deadline: Date.now() + 5_000,
    signal: new AbortController().signal,
    metadata: {},
    progress: () => undefined,
    emitProgress: () => undefined,
  };
}

async function execute(
  registry: SessionRegistry,
  tool: string,
  index: number,
  workspace = "/tmp/tool-host-alias",
): Promise<unknown> {
  const begun = registry.beginCall({
    requestId: `req-${tool}-${index}`,
    sessionId: SESSION,
    runId: "run-1",
    callId: `call-${tool}-${index}`,
    tool,
    input: {},
    deadlineMs: 5_000,
  });
  if (begun.kind !== "execute") throw new Error(`expected to execute ${tool}`);
  const { call } = begun;
  const output = await call.handle.execute(
    call.input,
    context(call, workspace, call.readOnly),
  );
  registry.finishCall(call.requestId, {
    ok: true,
    result: output.result,
    isError: output.isError === true,
  });
  return output.result;
}

describe("model-safe alias admission", () => {
  it("admits the engine-derived names and dispatches every native id", async () => {
    const root = workspaceRoot();
    const workspace = recording(createWorkspaceProvider({ includePython: false }));
    const browser = recording(createBrowserProvider());
    const code = recording(createCodeProvider());
    const mcp = mcpProvider([{ name: "echo", description: "Echo" }]);
    const catalog = new ToolCatalog([
      workspace.provider,
      browser.provider,
      code.provider,
      mcp.provider,
    ]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const allowed = [
      toModelToolName("file.read", true),
      toModelToolName("bash", true),
      toModelToolName("file.edit", true),
      toModelToolName("file.multi_edit", true),
      toModelToolName("browser.click", true),
      toModelToolName("code.run", true),
      toModelToolName(mcpProviderToolName("fixture", "echo"), true),
    ];
    expect(allowed).toEqual([
      "file_read",
      "bash",
      "file_edit",
      "file_multi_edit",
      "browser_click",
      "code_run",
      "mcp_fixture_echo",
    ]);

    const ensured = await registry.ensure({
      sessionId: SESSION,
      workspaceRoot: root,
      allowedTools: allowed,
    });
    expect(ensured.session.allowedTools).toEqual(allowed);

    
    
    catalog.rememberSession(ensured.session);
    const manifest = catalog.manifest(SESSION);
    expect(manifest.map((entry) => entry.name)).toEqual(allowed);
    expect(
      manifest.find((entry) => entry.name === "browser_click")?.mutability,
    ).toBe("read");
    expect(
      manifest.find((entry) => entry.name === "file_edit")?.mutability,
    ).toBe("write");
    expect(
      manifest.find((entry) => entry.name === "file_multi_edit")?.mutability,
    ).toBe("write");
    for (const alias of allowed) expect(catalog.claims(alias)).toBe(true);

    for (const [index, alias] of allowed.entries()) {
      await execute(registry, alias, index);
    }
    expect(workspace.dispatched).toEqual(["file.read", "bash", "file.edit", "file.multi_edit"]);
    expect(browser.dispatched).toEqual(["browser.click"]);
    expect(code.dispatched).toEqual(["code.run"]);
    
    expect(mcp.clients[0]?.calls.map((call) => call.name)).toEqual(["echo"]);

    await registry.release({ sessionId: SESSION });
  });

  it("recognises the model-safe alias of an underscored MCP tool", async () => {
    const root = workspaceRoot();
    const mcp = mcpProvider([{ name: "search_code_knowledge" }]);
    const catalog = new ToolCatalog([mcp.provider]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const native = mcpProviderToolName("fixture", "search_code_knowledge");
    const alias = toModelToolName(native, true);
    expect(alias).toBe("mcp_fixture_search_code_knowledge");

    const ensured = await registry.ensure({
      sessionId: SESSION,
      workspaceRoot: root,
      allowedTools: [alias],
    });
    expect(ensured.session.allowedTools).toEqual([alias]);
    catalog.rememberSession(ensured.session);
    expect(catalog.manifest(SESSION).map((entry) => entry.name)).toEqual([
      alias,
    ]);

    await execute(registry, alias, 0);
    expect(mcp.clients[0]?.calls.map((call) => call.name)).toEqual([
      "search_code_knowledge",
    ]);
    await registry.release({ sessionId: SESSION });
  });

  it("keeps a dotted native name working", async () => {
    const root = workspaceRoot();
    const workspace = recording(createWorkspaceProvider({ includePython: false }));
    const catalog = new ToolCatalog([workspace.provider]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const ensured = await registry.ensure({
      sessionId: SESSION,
      workspaceRoot: root,
      allowedTools: ["file.read"],
    });
    expect(ensured.session.allowedTools).toEqual(["file.read"]);
    catalog.rememberSession(ensured.session);
    expect(catalog.manifest(SESSION).map((entry) => entry.name)).toEqual([
      "file.read",
    ]);

    await execute(registry, "file.read", 0);
    expect(workspace.dispatched).toEqual(["file.read"]);
    await registry.release({ sessionId: SESSION });
  });

  it("drops an unknown alias", async () => {
    const root = workspaceRoot();
    const workspace = recording(createWorkspaceProvider({ includePython: false }));
    const catalog = new ToolCatalog([workspace.provider]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    const ensured = await registry.ensure({
      sessionId: SESSION,
      workspaceRoot: root,
      allowedTools: ["file_read", "file_rread"],
    });
    expect(ensured.session.allowedTools).toEqual(["file_read"]);
    expect(catalog.claims("file_rread")).toBe(false);
    expect(() =>
      registry.beginCall({
        requestId: "req-unknown",
        sessionId: SESSION,
        runId: "run-1",
        callId: "call-unknown",
        tool: "file_rread",
      }),
    ).toThrow(/not allowed/);
    await registry.release({ sessionId: SESSION });
  });

  it("gates read-only session state on the native entry", async () => {
    const root = workspaceRoot();
    const workspace = createWorkspaceProvider({ includePython: false });
    const catalog = new ToolCatalog([workspace]);
    const registry = new SessionRegistry(catalog.sessionProviders(), catalog);

    await registry.ensure({
      sessionId: SESSION,
      workspaceRoot: root,
      allowedTools: ["file_edit"],
      readOnly: true,
    });

    const result = (await execute(registry, "file_edit", 0, root)) as {
      outcome?: string;
      result?: { code?: string };
    };
    expect(result.outcome).toBe("denied");
    expect(result.result?.code).toBe("READ_ONLY_SESSION");
    await registry.release({ sessionId: SESSION });
  });
});
