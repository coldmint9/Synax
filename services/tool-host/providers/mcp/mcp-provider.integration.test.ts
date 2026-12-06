







import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { McpServerConfig } from "../../../local-node/infrastructure/runtime/config/config-types.js";
import type {
  ToolEvent,
  ToolProviderContext,
} from "../../protocol.js";
import { createMcpProvider } from "./mcp-provider.js";

const fixturePath = fileURLToPath(
  new URL(
    "../../../local-node/infrastructure/mcp/__tests__/fixtures/fake-mcp-server.mjs",
    import.meta.url,
  ),
);

const roots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "tool-host-mcp-"));
  roots.push(root);
  return root;
}

function context(
  controller: AbortController,
  workspaceRoot: string,
): ToolProviderContext {
  return {
    requestId: "req-integration",
    sessionId: "s-mcp-real",
    runId: "run-integration",
    callId: "call-integration",
    workspaceRoot,
    readOnly: false,
    unrestricted: false,
    deadlineMs: 20_000,
    deadline: Date.now() + 20_000,
    signal: controller.signal,
    metadata: {},
    progress: () => undefined,
    emitProgress: () => undefined,
  };
}

async function collect(
  iterable: AsyncIterable<ToolEvent>,
): Promise<ToolEvent[]> {
  const events: ToolEvent[] = [];
  for await (const event of iterable) events.push(event);
  return events;
}

afterEach(() => {
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe("mcp provider with a real stdio server", () => {
  it("connects, discovers, calls and releases a session", async () => {
    const root = workspace();
    const config: McpServerConfig = {
      id: "fixture",
      name: "Fixture",
      command: process.execPath,
      args: [fixturePath],
    };
    const provider = createMcpProvider({
      servers: [{
        config,
        tools: [{ name: "echo", description: "Echo text" }],
      }],
      connectTimeoutMs: 15_000,
      callTimeoutMs: 15_000,
    });

    await provider.openSession({
      sessionId: "s-mcp-real",
      workspaceRoot: root,
      readOnly: false,
      unrestricted: false,
      limits: {
        maxConcurrentCalls: 1,
        maxInputBytes: 8 * 1024 * 1024,
        deadlineMs: 20_000,
      },
    });

    const manifest = provider.manifestForSession("s-mcp-real");
    const names = manifest.map((entry) => entry.name);
    expect(names).toContain("mcp.fixture.echo");
    expect(names).toContain("mcp.fixture.list_windows");
    expect(
      manifest.find((entry) => entry.name === "mcp.fixture.echo")?.mutability,
    ).toBe("write");
    expect(
      manifest.find((entry) => entry.name === "mcp.fixture.list_windows")
        ?.mutability,
    ).toBe("write");
    const refused = await collect(provider.execute({
      requestId: "req-advisory-only",
      sessionId: "s-mcp-real",
      runId: "run-integration",
      callId: "call-advisory-only",
      tool: "mcp.fixture.list_windows",
      input: {},
      metadata: {},
    }, { ...context(new AbortController(), root), readOnly: true }));
    expect(refused.at(-1)).toMatchObject({
      type: "result", isError: true, result: { error: expect.stringContaining("Read-only") },
    });

    const events = await collect(
      provider.execute(
        {
          requestId: "req-integration",
          sessionId: "s-mcp-real",
          runId: "run-integration",
          callId: "call-integration",
          tool: "mcp.fixture.echo",
          input: { text: "hello mcp" },
          metadata: {},
        },
        context(new AbortController(), root),
      ),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: false,
      result: {
        ok: true,
        text: expect.stringContaining("hello mcp"),
      },
    });

    await provider.closeSession("s-mcp-real");
    expect(() => provider.manifestForSession("s-mcp-real")).toThrow(
      /not open/,
    );
  }, 20_000);
});
