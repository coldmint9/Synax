import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { CallToolRequestSchema, ListToolsRequestSchema, type CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { BrowserController } from "./browser-controller.js";
import { BROWSER_TOOLS } from "./browser-manifest.js";
import { isRecord } from "../../tool-host/providers/shared/provider-utils.js";

const server = new Server({ name: "browser", version: "1.0.0" }, { capabilities: { tools: {} } });
const browser = new BrowserController(process.cwd(), process.env.SYNAX_MCP_SESSION_ID || "browser");
const lifetime = new AbortController();
let queue = Promise.resolve();
let closing: Promise<void> | undefined;

server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: [...BROWSER_TOOLS] }));
server.setRequestHandler(CallToolRequestSchema, (request, context) => {
  const tool = BROWSER_TOOLS.find(({ name }) => name === request.params.name);
  if (!tool) return {
    content: [{ type: "text", text: `Unknown browser tool: ${request.params.name}` }],
    isError: true,
  };

  const signal = AbortSignal.any([context.signal, lifetime.signal]);
  const token = request.params._meta?.progressToken;
  let progress = 0;
  const result = queue.then(async (): Promise<CallToolResult> => {
    const output = await browser.execute(tool.name, request.params.arguments ?? {}, {
      signal,
      emitProgress({ message }) {
        if (token === undefined || signal.aborted) return;
        void context.sendNotification({
          method: "notifications/progress",
          params: { progressToken: token, progress: ++progress, message },
        }).catch(() => undefined);
      },
    });
    return {
      content: [
        { type: "text", text: JSON.stringify(output.result) },
        ...(output.image ? [output.image] : []),
      ],
      isError: output.isError === true,
      ...(!output.isError && isRecord(output.result) ? { structuredContent: output.result } : {}),
    };
  });
  queue = result.then(() => undefined, () => undefined);
  return result;
});

function shutdown(): Promise<void> {
  lifetime.abort();
  closing ??= queue.then(() => browser.closeBrowser("Browser MCP connection closed."));
  return closing;
}

server.onclose = () => { void shutdown(); };
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => { void shutdown().finally(() => process.exit(0)); });
}
process.stdin.once("end", () => { void shutdown(); });
void server.connect(new StdioServerTransport()).catch((error: unknown) => {
  process.stderr.write(`[browser MCP] ${String(error)}\n`);
  process.exitCode = 1;
});
