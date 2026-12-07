






import * as z from "zod/v4";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { jsonSchemaOf } from "../../tool-host/providers/shared/provider-utils.js";

export const SNAPSHOT_CHAR_LIMIT = 60_000;
export const EVALUATE_TIMEOUT_MS = 15_000;
export const ACTION_TIMEOUT_MS = 8_000;
export const WAIT_TIMEOUT_MS = 30_000;
export const SCREENSHOT_TIMEOUT_MS = 20_000;
export const NETWORK_BODY_CHAR_LIMIT = 50_000;
export const EVALUATE_RESULT_CHAR_LIMIT = 50_000;


const REF_PATTERN = /^(f\d+)?e\d+$/;
const refSchema = z
  .string()
  .regex(
    REF_PATTERN,
    "Use an [ref=eN] handle copied from a mcp.builtin-synax-browser.snapshot or mcp.builtin-synax-browser.navigate result (iframe refs look like f1e5).",
  );

export const navigateSchema = z
  .object({
    url: z
      .string()
      .trim()
      .min(1)
      .max(2048)
      .optional()
      .describe(
        "Absolute http(s) URL to open. Omit only when switching tabs with pageSeq.",
      ),
    newTab: z
      .boolean()
      .optional()
      .describe("Open the URL in a new tab instead of the active one."),
    pageSeq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        "Existing tab ID from the returned tabs list. Used only when url is omitted.",
      ),
    headless: z
      .boolean()
      .optional()
      .describe("Run without a visible window. Only applies on first launch."),
    timeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(120_000)
      .optional()
      .describe("Navigation timeout in ms (default 30000)."),
    depth: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe("Limit snapshot depth for very large pages."),
  })
  .strict();

export const snapshotSchema = z
  .object({
    pageSeq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Snapshot a specific tab instead of the active one."),
    depth: z
      .number()
      .int()
      .min(1)
      .max(30)
      .optional()
      .describe("Limit snapshot depth for very large pages."),
  })
  .strict();

export const clickSchema = z
  .object({
    ref: refSchema.describe("Element handle from the latest snapshot, e.g. e12."),
    button: z
      .enum(["left", "right"])
      .optional()
      .describe("Mouse button (default left)."),
    doubleClick: z.boolean().optional(),
    snapshot: z
      .boolean()
      .optional()
      .describe("Return a fresh snapshot after the click (default true)."),
  })
  .strict();

export const typeSchema = z
  .object({
    ref: refSchema.describe("Text field handle from the latest snapshot."),
    text: z
      .string()
      .max(10_000)
      .describe("Text to fill into the field (replaces existing content)."),
    submit: z
      .boolean()
      .optional()
      .describe("Press Enter after filling (for search boxes and forms)."),
    snapshot: z
      .boolean()
      .optional()
      .describe("Return a fresh snapshot afterwards (default true)."),
  })
  .strict();

export const screenshotSchema = z
  .object({
    fullPage: z
      .boolean()
      .optional()
      .describe("Capture the whole scrollable page (default: viewport only)."),
    ref: refSchema
      .optional()
      .describe("Capture a single element instead of the page."),
    filename: z
      .string()
      .min(1)
      .max(120)
      .optional()
      .describe("Suggested file name, e.g. login-page.jpg."),
  })
  .strict();

export const consoleSchema = z
  .object({
    kind: z
      .enum(["all", "log", "info", "warning", "error", "pageerror"])
      .optional()
      .describe("Filter by message level (default all)."),
    sinceSeq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Only entries after this seq."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Most recent entries to return (default 50)."),
  })
  .strict();

export const networkSchema = z
  .object({
    filter: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("Substring filter applied to URLs."),
    sinceSeq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Only entries after this seq."),
    limit: z
      .number()
      .int()
      .min(1)
      .max(200)
      .optional()
      .describe("Most recent entries to return (default 50)."),
    seq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Fetch one entry with its response body instead of listing."),
  })
  .strict();

export const evaluateSchema = z
  .object({
    expression: z
      .string()
      .min(1)
      .max(20_000)
      .describe(
        "JavaScript to evaluate in the page, e.g. `document.title` or `(() => { ... return x; })()`.",
      ),
    ref: refSchema
      .optional()
      .describe(
        "Evaluate against one element instead of the window: pass a function like `(el) => el.textContent`.",
      ),
  })
  .strict();

export const waitSchema = z
  .object({
    text: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("Wait until this text becomes visible."),
    selector: z
      .string()
      .min(1)
      .max(500)
      .optional()
      .describe("Wait until this CSS selector matches."),
    timeMs: z
      .number()
      .int()
      .min(1)
      .max(30_000)
      .optional()
      .describe("Plain delay in ms."),
    timeoutMs: z
      .number()
      .int()
      .min(1_000)
      .max(30_000)
      .optional()
      .describe("Max wait for text/selector (default 10000)."),
  })
  .strict();

export const closeSchema = z
  .object({
    scope: z
      .enum(["tab", "browser"])
      .optional()
      .describe("Close one tab or the whole browser (default browser)."),
    pageSeq: z
      .number()
      .int()
      .positive()
      .optional()
      .describe("Tab to close when scope is tab (default: active tab)."),
  })
  .strict();

export const serveSchema = z
  .object({
    root: z
      .string()
      .trim()
      .min(1)
      .max(1024)
      .optional()
      .describe(
        "Workspace-relative directory to serve (default: the workspace root). Files outside it cannot be reached.",
      ),
  })
  .strict();

const tools = [
  {
    name: "navigate",
    description:
      "Open or switch tabs in this session's Chromium via Playwright and return an accessibility snapshot with [ref=eN] handles. url takes precedence over pageSeq. Use it for page checks against your dev server. Only http(s) URLs; file:// is blocked, so serve a built page with mcp.builtin-synax-browser.serve and open its origin. Do not start the host's Chrome or run `npx playwright install`; a failure here names the one fix it needs.",
    inputSchema: { ...jsonSchemaOf(navigateSchema), type: "object" },
  },
  {
    name: "serve",
    description:
      "Serve a workspace directory over 127.0.0.1 and return the http origin to open with mcp.builtin-synax-browser.navigate. Use it for pages with no server of their own (a built dist, a storybook export) instead of file://, which is blocked. Read-only: GET/HEAD inside that directory only, and the server closes with the browser session.",
    inputSchema: { ...jsonSchemaOf(serveSchema), type: "object" },
  },
  {
    name: "snapshot",
    description:
      "Capture the current page's accessibility tree with [ref=eN] element handles. Run it after navigation and before interacting.",
    inputSchema: { ...jsonSchemaOf(snapshotSchema), type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "click",
    description:
      "Click an element from the latest mcp.builtin-synax-browser.snapshot by its [ref=eN] handle and return the updated snapshot.",
    inputSchema: { ...jsonSchemaOf(clickSchema), type: "object" },
  },
  {
    name: "type",
    description:
      "Fill a text field from the latest snapshot by its [ref=eN] handle, optionally pressing Enter.",
    inputSchema: { ...jsonSchemaOf(typeSchema), type: "object" },
  },
  {
    name: "screenshot",
    description:
      "Capture the page or one element as a JPEG. Returns JPEG image content, its suggested filename, size and page URL. Prefer mcp.builtin-synax-browser.snapshot when you need the structure.",
    inputSchema: { ...jsonSchemaOf(screenshotSchema), type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "console",
    description:
      "Read captured console messages and uncaught page errors from this session's browser.",
    inputSchema: { ...jsonSchemaOf(consoleSchema), type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "network",
    description:
      "List captured network requests or fetch one response body by seq. seq takes precedence over filter, sinceSeq and limit.",
    inputSchema: { ...jsonSchemaOf(networkSchema), type: "object" },
    annotations: { readOnlyHint: true },
  },
  {
    name: "evaluate",
    description:
      "Run JavaScript in the current page and return the JSON-serialized result.",
    inputSchema: { ...jsonSchemaOf(evaluateSchema), type: "object" },
  },
  {
    name: "wait",
    description:
      "Wait for exactly one of text, a CSS selector, or a fixed delay.",
    inputSchema: { ...jsonSchemaOf(waitSchema), type: "object" },
  },
  {
    name: "close",
    description:
      "Close one tab or the whole session browser. The browser also closes when the session is released.",
    inputSchema: { ...jsonSchemaOf(closeSchema), type: "object" },
    annotations: { readOnlyHint: true },
  },
] as const satisfies readonly Tool[];

export const BROWSER_TOOLS: readonly (Tool & { name: BrowserToolName })[] = tools;

export type BrowserToolName = (typeof tools)[number]["name"];

export const BROWSER_MCP_ID = "builtin-synax-browser";

export function browserToolId(name: BrowserToolName): string {
  return `mcp.${BROWSER_MCP_ID}.${name}`;
}

export function isBrowserMcpTool(id: string): boolean {
  return id.startsWith(`mcp.${BROWSER_MCP_ID}.`);
}
