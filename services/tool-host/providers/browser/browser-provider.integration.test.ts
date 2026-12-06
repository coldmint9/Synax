









import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type {
  ToolCall,
  ToolEvent,
  ToolProviderContext,
  ToolSessionScope,
} from "../../protocol.js";
import { createBrowserProvider } from "./browser-provider.js";

const RUN_REAL_BROWSER = process.env.SYNAX_BROWSER_INTEGRATION === "1";
const servers: Server[] = [];
const roots: string[] = [];

function workspace(): string {
  const root = mkdtempSync(join(tmpdir(), "tool-host-browser-"));
  roots.push(root);
  return root;
}

async function serveHtml(): Promise<string> {
  const server = createServer((request, response) => {
    void request;
    response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    response.end(
      "<!doctype html><html><head><title>Tool Host Browser</title></head>" +
        "<body><main><h1>Hello</h1><button>Save</button></main></body></html>",
    );
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("test server did not expose a TCP port");
  }
  return `http://127.0.0.1:${address.port}/`;
}

function scope(sessionId: string, root: string): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot: root,
    readOnly: false,
    unrestricted: false,
    limits: {
      maxConcurrentCalls: 2,
      maxInputBytes: 8 * 1024 * 1024,
      deadlineMs: 60_000,
    },
  };
}

function context(
  controller: AbortController,
  workspaceRoot: string,
): ToolProviderContext {
  return {
    requestId: "req-browser-real",
    sessionId: "s-browser-real",
    runId: "run-browser-real",
    callId: "call-browser-real",
    workspaceRoot,
    readOnly: false,
    unrestricted: false,
    deadlineMs: 60_000,
    deadline: Date.now() + 60_000,
    signal: controller.signal,
    metadata: {},
    progress: () => undefined,
    emitProgress: () => undefined,
  };
}

function call(tool: string, input: unknown): ToolCall {
  return {
    requestId: "req-browser-real",
    sessionId: "s-browser-real",
    runId: "run-browser-real",
    callId: "call-browser-real",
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

afterEach(async () => {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => server.close(() => resolve())),
    ),
  );
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe.skipIf(!RUN_REAL_BROWSER)("browser provider with Playwright", () => {
  it("navigates, snapshots and captures a screenshot", async () => {
    const root = workspace();
    const url = await serveHtml();
    const provider = createBrowserProvider();
    await provider.openSession(scope("s-browser-real", root));
    try {
      const navigate = await collect(
        provider.execute(
          call("browser.navigate", { url }),
          context(new AbortController(), root),
        ),
      );
      const navigateResult = navigate.at(-1);
      expect(navigateResult).toMatchObject({ type: "result", isError: false });
      if (navigateResult?.type !== "result") throw new Error("missing result");
      expect(navigateResult.result).toMatchObject({
        url,
        title: "Tool Host Browser",
        snapshot: expect.stringContaining("Save"),
      });

      const screenshot = await collect(
        provider.execute(
          call("browser.screenshot", { fullPage: true }),
          context(new AbortController(), root),
        ),
      );
      const screenshotResult = screenshot.at(-1);
      expect(screenshotResult).toMatchObject({
        type: "result",
        isError: false,
      });
      if (screenshotResult?.type !== "result") {
        throw new Error("missing screenshot result");
      }
      const image = (screenshotResult.result as {
        image: { mimeType: string; base64: string; bytes: number };
      }).image;
      expect(image.mimeType).toBe("image/jpeg");
      expect(image.bytes).toBeGreaterThan(0);
      const decoded = Buffer.from(image.base64, "base64");
      expect(decoded[0]).toBe(0xff);
      expect(decoded[1]).toBe(0xd8);
    } finally {
      await provider.closeSession("s-browser-real");
    }
  }, 90_000);
});
