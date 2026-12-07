import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterEach, describe, expect, it } from "vitest";
import { builtinMcpServers } from "../../local-node/infrastructure/runtime/config/builtin-mcp-servers.js";
import { createMcpTransport } from "../../local-node/infrastructure/mcp/mcp-transport.js";
import { BROWSER_MCP_ID, browserToolId } from "./browser-manifest.js";

const roots: string[] = [];
const clients: Client[] = [];

async function connect(root: string, sessionId: string) {
  const config = builtinMcpServers().find(({ id }) => id === BROWSER_MCP_ID);
  if (!config?.enabled) throw new Error("The Browser MCP server is unavailable");
  const client = new Client({ name: "browser-mcp-test", version: "1.0.0" });
  clients.push(client);
  const transport = createMcpTransport(config, root, sessionId);
  await client.connect(transport);
  return client;
}

function workspace() {
  const root = mkdtempSync(join(tmpdir(), "synax-browser-mcp-"));
  roots.push(root);
  writeFileSync(join(root, "index.html"),
    "<!doctype html><title>Browser MCP</title><main><button>Save</button></main>");
  return root;
}

async function servePreview(client: Client): Promise<string> {
  const { structuredContent } = await client.callTool({ name: "serve" });
  if (!structuredContent || typeof structuredContent !== "object" ||
      !("origin" in structuredContent) || typeof structuredContent.origin !== "string") {
    throw new Error("Preview origin missing");
  }
  return structuredContent.origin;
}

afterEach(async () => {
  await Promise.all(clients.splice(0).map((client) => client.close()));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Browser MCP over stdio", () => {
  it("publishes 11 MCP tools and cleans up a disconnected preview", async () => {
    const client = await connect(workspace(), "mcp-discovery");
    const { tools } = await client.listTools();
    expect(tools.map(({ name }) => name).sort()).toEqual([
      "click", "close", "console", "evaluate", "navigate", "network",
      "screenshot", "serve", "snapshot", "type", "wait",
    ]);
    expect(tools.every(({ inputSchema }) => inputSchema.type === "object")).toBe(true);
    expect(tools.filter(({ annotations }) => annotations?.readOnlyHint).map(({ name }) => name))
      .toEqual(["snapshot", "screenshot", "console", "network", "close"]);
    const origin = await servePreview(client);
    expect(await (await fetch(origin)).text()).toContain("Browser MCP");
    await client.close();
    await expect(fetch(origin)).rejects.toThrow();
  });

  it.skipIf(process.env.SYNAX_BROWSER_INTEGRATION !== "1")(
    "retains tabs per MCP session and returns real JPEG content",
    async () => {
      const root = workspace();
      const first = await connect(root, "browser-first");
      const second = await connect(root, "browser-second");
      const origin = await servePreview(first);
      const url = origin + "/";
      const navigated = await first.callTool({ name: "navigate", arguments: { url } });
      expect(navigated).toMatchObject({
        isError: false,
        content: [{ type: "text", text: expect.stringContaining("Save") }],
      });
      const isolated = await second.callTool({ name: "snapshot" });
      expect(isolated.content).toEqual([{ type: "text", text: expect.stringContaining("about:blank") }]);
      const screenshot = await first.callTool({ name: "screenshot", arguments: { filename: "acceptance.jpg" } });
      expect(screenshot).toMatchObject({
        isError: false,
        content: [
          { type: "text", text: expect.stringContaining('"filename":"acceptance.jpg"') },
          { type: "image", mimeType: "image/jpeg", data: expect.stringMatching(/^\/9j\//), _meta: { "synax/filename": "acceptance.jpg" } },
        ],
      });
    },
    90_000,
  );

  it.skipIf(process.env.SYNAX_BROWSER_INTEGRATION !== "1")(
    "invokes the mounted Browser through the runtime and binds its screenshot asset",
    async () => {
      const { executorInput, resetAgentRuntimeFixtures } = await import(
        "../../local-node/modules/agent-runtime/__tests__/agent-runtime-fixtures.js"
      );
      const { saveGlobalMcpServers } = await import(
        "../../local-node/infrastructure/runtime/config/global-mcp-store.js"
      );
      const { mcpClientManager } = await import("../../local-node/infrastructure/mcp/mcp-client-manager.js");
      const { warmupMcpForSession } = await import("../../local-node/infrastructure/mcp/mcp-session-tool-provider.js");
      const { activeToolHost } = await import("../../local-node/infrastructure/runtime/tool-host-handle.js");
      const { agentSessionRuntime } = await import("../../local-node/modules/agent-runtime/session-runtime.js");
      const { toolRegistry } = await import("../../local-node/modules/agent-runtime/tool-registry.js");
      const { getAsset, sessionHasAsset } = await import("../../local-node/modules/agent-runtime/media-assets.js");

      await resetAgentRuntimeFixtures();
      saveGlobalMcpServers([{ id: BROWSER_MCP_ID, name: "browser", command: "", enabled: true }]);
      const session = agentSessionRuntime.create({
        ...executorInput, mcpServerIds: [BROWSER_MCP_ID], permissionTier: "unrestricted",
      });
      const preview = await connect(workspace(), "runtime-preview");
      const url = (await servePreview(preview)) + "/";
      expect(activeToolHost()).toBeTruthy();
      try {
        await warmupMcpForSession(session.id);
        const invoke = (toolId: string, args: Record<string, unknown>) =>
          toolRegistry.execute(session.id, "mcp.invoke", { toolId, args });
        const opened = await invoke(browserToolId("navigate"), { url });
        expect(opened.toolResult?.result).toMatchObject({
          ok: true, structuredContent: { url, snapshot: expect.stringContaining("Save") },
        });
        const capture = await invoke(browserToolId("screenshot"), { filename: "runtime.jpg" });
        expect(capture.toolResult?.result).toMatchObject({ ok: true, structuredContent: { url } });
        const image = capture.toolResult?.contentParts?.find((part) => part.type === "image");
        if (image?.type !== "image") throw new Error("Screenshot asset missing");
        expect(sessionHasAsset(session.id, image.assetId)).toBe(true);
        expect(getAsset(image.assetId, session.projectId)).toMatchObject({
          filename: "runtime.jpg", mediaType: "image/jpeg",
        });
      } finally {
        mcpClientManager.closeForSession(session.id);
      }
    },
    90_000,
  );
});
