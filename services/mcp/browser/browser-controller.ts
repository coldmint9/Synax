import { realpath } from "node:fs/promises";
import path from "node:path";
import type { Page } from "playwright-core";
import type { ToolProviderOutput } from "../../tool-host/protocol.js";
import {
  abortable,
  abortError,
  errorMessage,
  failure,
  isRecord,
  parseInput,
  success,
  withTimeout,
} from "../../tool-host/providers/shared/provider-utils.js";
import {
  BrowserSession,
  gotoPage,
  validateHttpUrl,
  type BrowserSessionConfig,
  type ConsoleEntry,
  type NetworkEntry,
} from "./browser-session.js";
import { defaultHeadless } from "./browser-launch.js";
import {
  startPreviewServer,
  type BrowserPreview,
} from "./browser-preview.js";
import {
  ACTION_TIMEOUT_MS,
  type BrowserToolName,
  EVALUATE_RESULT_CHAR_LIMIT,
  EVALUATE_TIMEOUT_MS,
  NETWORK_BODY_CHAR_LIMIT,
  SCREENSHOT_TIMEOUT_MS,
  SNAPSHOT_CHAR_LIMIT,
  WAIT_TIMEOUT_MS,
  clickSchema,
  closeSchema,
  consoleSchema,
  evaluateSchema,
  navigateSchema,
  networkSchema,
  screenshotSchema,
  serveSchema,
  snapshotSchema,
  typeSchema,
  waitSchema,
} from "./browser-manifest.js";
import type { BrowserCallContext, BrowserToolSession } from "./browser-contracts.js";

type BrowserOutput = ToolProviderOutput & {
  image?: { type: "image"; mimeType: "image/jpeg"; data: string; _meta: { "synax/filename": string } };
};

async function pageState(
  page: Page,
): Promise<{ url: string; title: string }> {
  let title = "";
  try {
    title = await withTimeout(page.title(), 3_000, "Reading the page title");
  } catch {
    title = "";
  }
  return { url: page.url() || "about:blank", title };
}

async function snapshotYaml(
  page: Page,
  context: BrowserCallContext,
  depth?: number,
): Promise<string> {
  const yaml = await page.locator("body").ariaSnapshot({
    mode: "ai",
    ...(depth != null ? { depth } : {}),
  });
  if (yaml.length <= SNAPSHOT_CHAR_LIMIT) return yaml;
  context.emitProgress({
    message: "snapshot truncated",
    data: { limit: SNAPSHOT_CHAR_LIMIT, chars: yaml.length },
  });
  return `${yaml.slice(0, SNAPSHOT_CHAR_LIMIT)}\n… [snapshot truncated at ${SNAPSHOT_CHAR_LIMIT} chars; pass depth to limit, or target a smaller region via mcp.builtin-synax-browser.evaluate]`;
}

async function stateWithSnapshot(
  page: Page,
  session: BrowserToolSession,
  context: BrowserCallContext,
  depth?: number,
): Promise<Record<string, unknown>> {
  const [state, yaml] = await Promise.all([
    abortable(pageState(page), context, closePageOnAbort(page)),
    abortable(
      snapshotYaml(page, context, depth).catch(
        (error) => `Snapshot failed: ${errorMessage(error)}`,
      ),
      context,
      closePageOnAbort(page),
    ),
  ]);
  return {
    ...state,
    tabs: session.tabs(),
    snapshot: yaml,
    hint: "Interact with [ref=eN] handles via mcp.builtin-synax-browser.click / mcp.builtin-synax-browser.type. Re-snapshot after navigation; refs go stale.",
  };
}

async function optionalSnapshot(
  page: Page,
  session: BrowserToolSession,
  context: BrowserCallContext,
  enabled: boolean | undefined,
): Promise<Record<string, unknown> | undefined> {
  if (enabled === false) return undefined;
  return stateWithSnapshot(page, session, context);
}

function describeRefFailure(error: unknown, ref: string): Error {
  const message = errorMessage(error);
  if (
    /strict mode violation|resolved to \d+ elements/i.test(message) ||
    /waiting for locator|Timeout .* exceeded/i.test(message)
  ) {
    return new Error(
      `Ref ${ref} no longer resolves to its element (the page changed since the last snapshot). Run mcp.builtin-synax-browser.snapshot again and use a fresh [ref=eN]. (${message})`,
    );
  }
  return error instanceof Error ? error : new Error(message);
}

function refLocator(page: Page, ref: string) {
  return page.locator(`aria-ref=${ref}`);
}


function closePageOnAbort(page: Page): () => Promise<void> {
  return () => page.close().catch(() => undefined);
}

function suggestedFilename(raw: string | undefined): string {
  const cleaned = (raw ?? "")
    .replace(/[^\w.-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  const base = cleaned || `browser-${Date.now()}`;
  return /\.jpe?g$/i.test(base) ? base : `${base}.jpg`;
}



const SCREENSHOT_MAX_BYTES = 8 * 1024 * 1024;

export class BrowserController {
  private session?: BrowserToolSession;
  private launching?: Promise<unknown>;
  private readonly previews = new Map<string, BrowserPreview>();

  constructor(
    private readonly workspaceRoot: string,
    private readonly sessionId: string,
    private readonly createSession: (config: BrowserSessionConfig) => BrowserToolSession =
      (config) => new BrowserSession(config),
  ) {}

  async closeBrowser(reason: string): Promise<void> {
    const session = this.session;
    this.session = undefined;
    await this.launching?.catch(() => undefined);
    const previews = [...this.previews.values()];
    this.previews.clear();
    await Promise.allSettled([
      ...previews.map((preview) => preview.close()),
      session?.dispose(reason),
    ]);
  }

  private async launch(session: BrowserToolSession, context: BrowserCallContext): Promise<void> {
    const pending = this.launching ?? session.ensureLaunched();
    this.launching = pending;
    const clear = () => { if (this.launching === pending) this.launching = undefined; };
    void pending.then(clear, clear);
    await abortable(pending, context);
  }

  async execute(name: BrowserToolName, input: unknown, context: BrowserCallContext): Promise<BrowserOutput> {
    context.signal.throwIfAborted();
    if (name === "serve") return this.serve(input);
    const headless =
      name === "navigate" && isRecord(input) && typeof input.headless === "boolean"
        ? input.headless
        : defaultHeadless();
    const session = this.session ??= this.createSession({ sessionId: this.sessionId, headless });
    switch (name) {
      case "navigate": return this.navigate(input, session, context);
      case "snapshot": return this.snapshot(input, session, context);
      case "click": return this.click(input, session, context);
      case "type": return this.typeText(input, session, context);
      case "screenshot": return this.screenshot(input, session, context);
      case "console": return this.console(input, session);
      case "network": return this.network(input, session, context);
      case "evaluate": return this.evaluate(input, session, context);
      case "wait": return this.wait(input, session, context);
      case "close": return this.close(input, session, context);
    }
  }

  private async serve(input: unknown): Promise<ToolProviderOutput> {
    const parsed = parseInput(serveSchema, input);
    if (!parsed.ok) return parsed.output;
    const relative = parsed.value.root ?? ".";
    const boundary = await realpath(this.workspaceRoot);
    const root = await realpath(path.resolve(boundary, relative)).catch(() => null);
    if (!root) return failure(`Preview root does not exist: ${relative}`);
    const fromWorkspace = path.relative(boundary, root);
    if (path.isAbsolute(fromWorkspace) || fromWorkspace === ".." || fromWorkspace.startsWith(`..${path.sep}`))
      return failure(`${relative} is outside the session workspace.`);
    const existing = this.previews.get(root);
    if (existing)
      return success({ origin: existing.origin, root: existing.root, reused: true });
    let preview: BrowserPreview;
    try {
      preview = await startPreviewServer(root);
    } catch (error) {
      return failure(errorMessage(error));
    }
    this.previews.set(root, preview);
    return success({
      origin: preview.origin,
      root: preview.root,
      hint: `Open ${preview.origin}/ with mcp.builtin-synax-browser.navigate. The server serves this directory read-only and closes with the browser session.`,
    });
  }

  private async navigate(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(navigateSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    if (!args.url && args.pageSeq == null) {
      return failure(
        "Provide a URL to open (or a pageSeq to switch tabs).",
      );
    }
    if (args.url) {
      let url: URL;
      try {
        url = validateHttpUrl(args.url);
      } catch (error) {
        return failure(errorMessage(error));
      }
      context.emitProgress({ message: `opening ${url.href}` });
      await this.launch(session, context);
      const meta = await abortable(
        session.resolvePage({ newTab: args.newTab }),
        context,
      );
      try {
        await abortable(
          gotoPage(meta.page, url, args.timeoutMs),
          context,
          closePageOnAbort(meta.page),
        );
      } catch (error) {
        if (context.signal.aborted) throw error;
        return failure(
          `Navigation to ${url.href} failed: ${errorMessage(error)}. Is the server running? Raise timeoutMs for slow first loads.`,
        );
      }
      context.emitProgress({
        message: "page loaded",
        data: { url: meta.page.url() },
      });
      return success(
        await stateWithSnapshot(meta.page, session, context, args.depth),
      );
    }
    await this.launch(session, context);
    const meta = await abortable(
      session.resolvePage({ pageSeq: args.pageSeq }),
      context,
    );
    return success(
      await stateWithSnapshot(meta.page, session, context, args.depth),
    );
  }

  private async snapshot(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(snapshotSchema, input);
    if (!parsed.ok) return parsed.output;
    context.emitProgress({ message: "capturing accessibility snapshot" });
    await this.launch(session, context);
    const meta = await abortable(
      session.resolvePage({ pageSeq: parsed.value.pageSeq }),
      context,
    );
    return success(
      await stateWithSnapshot(meta.page, session, context, parsed.value.depth),
    );
  }

  private async click(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(clickSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    await this.launch(session, context);
    const meta = await abortable(session.resolvePage(), context);
    try {
      await abortable(
        refLocator(meta.page, args.ref).click({
          button: args.button,
          clickCount: args.doubleClick ? 2 : 1,
          timeout: ACTION_TIMEOUT_MS,
        }),
        context,
        closePageOnAbort(meta.page),
      );
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(describeRefFailure(error, args.ref).message);
    }
    return success({
      clicked: args.ref,
      url: meta.page.url(),
      ...(await optionalSnapshot(
        meta.page,
        session,
        context,
        args.snapshot,
      )),
    });
  }

  private async typeText(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(typeSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    await this.launch(session, context);
    const meta = await abortable(session.resolvePage(), context);
    const locator = refLocator(meta.page, args.ref);
    try {
      await abortable(
        locator.fill(args.text, { timeout: ACTION_TIMEOUT_MS }),
        context,
        closePageOnAbort(meta.page),
      );
      if (args.submit) {
        await abortable(
          locator.press("Enter", { timeout: ACTION_TIMEOUT_MS }),
          context,
          closePageOnAbort(meta.page),
        );
      }
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(describeRefFailure(error, args.ref).message);
    }
    return success({
      filled: args.ref,
      submit: args.submit === true,
      url: meta.page.url(),
      ...(await optionalSnapshot(
        meta.page,
        session,
        context,
        args.snapshot,
      )),
    });
  }

  private async screenshot(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<BrowserOutput> {
    const parsed = parseInput(screenshotSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    await this.launch(session, context);
    const meta = await abortable(session.resolvePage(), context);
    context.emitProgress({ message: "capturing screenshot" });
    let buffer: Buffer;
    try {
      buffer = args.ref
        ? await abortable(
            refLocator(meta.page, args.ref).screenshot({
              type: "jpeg",
              quality: 70,
              timeout: SCREENSHOT_TIMEOUT_MS,
            }),
            context,
            closePageOnAbort(meta.page),
          )
        : await abortable(
            meta.page.screenshot({
              fullPage: args.fullPage === true,
              type: "jpeg",
              quality: 70,
              timeout: SCREENSHOT_TIMEOUT_MS,
            }),
            context,
            closePageOnAbort(meta.page),
          );
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(
        args.ref
          ? describeRefFailure(error, args.ref).message
          : `Screenshot failed: ${errorMessage(error)}`,
      );
    }
    const bytes = buffer.byteLength;
    if (bytes > SCREENSHOT_MAX_BYTES) {
      return failure(
        `Screenshot is ${bytes} bytes, above the ${SCREENSHOT_MAX_BYTES}-byte limit. Capture an element with ref or the viewport without fullPage.`,
        { bytes, limit: SCREENSHOT_MAX_BYTES },
      );
    }
    const state = await abortable(
      pageState(meta.page),
      context,
      closePageOnAbort(meta.page),
    );
    const filename = suggestedFilename(args.filename);
    const mimeType = "image/jpeg";
    context.emitProgress({ message: "screenshot captured", data: { mimeType, bytes } });
    return {
      result: { filename, mimeType, bytes, url: state.url, fullPage: args.fullPage === true },
      image: { type: "image", mimeType, data: buffer.toString("base64"), _meta: { "synax/filename": filename } },
    };
  }

  private console(
    input: unknown,
    session: BrowserToolSession,
  ): ToolProviderOutput {
    const parsed = parseInput(consoleSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    let entries: readonly ConsoleEntry[] = session.consoleBuffer.items;
    if (args.sinceSeq != null) {
      entries = entries.filter((entry) => entry.seq > args.sinceSeq!);
    }
    if (args.kind && args.kind !== "all") {
      entries = entries.filter((entry) => entry.level === args.kind);
    }
    const total = entries.length;
    const limit = args.limit ?? 50;
    const tail = entries.slice(-limit);
    const nextSeq = session.consoleBuffer.items.at(-1)?.seq ?? 0;
    return success({
      entries: tail,
      returned: tail.length,
      totalMatching: total,
      nextSeq,
      tabs: session.tabs(),
    });
  }

  private async network(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(networkSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    if (args.seq != null) {
      const entry = session.networkBuffer.items.find(
        (item) => item.seq === args.seq,
      );
      if (!entry) {
        return failure(
          `No network entry with seq ${args.seq} (buffer holds the most recent ${session.networkBuffer.length}).`,
        );
      }
      context.emitProgress({
        message: "reading response body",
        data: { seq: entry.seq },
      });
      let body: {
        text?: string;
        bytes: number;
        truncated?: boolean;
        note?: string;
      } | null = null;
      if (entry.response) {
        try {
          const raw = await abortable(
            withTimeout(
              entry.response.body(),
              10_000,
              "Reading the response body",
            ),
            context,
          );
          const text = raw.toString("utf8");
          body =
            text.length > NETWORK_BODY_CHAR_LIMIT
              ? {
                  text: text.slice(0, NETWORK_BODY_CHAR_LIMIT),
                  bytes: raw.byteLength,
                  truncated: true,
                }
              : { text, bytes: raw.byteLength };
          if (body.truncated) {
            context.emitProgress({
              message: "response body truncated",
              data: {
                limit: NETWORK_BODY_CHAR_LIMIT,
                bytes: raw.byteLength,
              },
            });
          }
        } catch (error) {
          if (context.signal.aborted) throw error;
          body = {
            bytes: 0,
            note: `Body unavailable (navigation or eviction): ${errorMessage(error)}`,
          };
        }
      } else {
        body = {
          bytes: 0,
          note: "No response captured for this entry (request failed).",
        };
      }
      const { response: _response, ...rest } = entry;
      return success({ entry: rest, body });
    }
    let entries: readonly NetworkEntry[] = session.networkBuffer.items;
    if (args.sinceSeq != null) {
      entries = entries.filter((entry) => entry.seq > args.sinceSeq!);
    }
    if (args.filter) {
      entries = entries.filter((entry) => entry.url.includes(args.filter!));
    }
    const total = entries.length;
    const limit = args.limit ?? 50;
    const tail = entries
      .slice(-limit)
      .map(({ response: _response, ...rest }) => rest);
    const nextSeq = session.networkBuffer.items.at(-1)?.seq ?? 0;
    return success({
      entries: tail,
      returned: tail.length,
      totalMatching: total,
      nextSeq,
    });
  }

  private async evaluate(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(evaluateSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    await this.launch(session, context);
    const meta = await abortable(session.resolvePage(), context);
    context.emitProgress({ message: "evaluating JavaScript" });
    let value: unknown;
    try {
      if (args.ref) {
        value = await abortable(
          withTimeout(
            refLocator(meta.page, args.ref).evaluate(args.expression),
            EVALUATE_TIMEOUT_MS,
            "Evaluating in the element",
          ),
          context,
          closePageOnAbort(meta.page),
        );
      } else {
        value = await abortable(
          withTimeout(
            meta.page.evaluate(args.expression),
            EVALUATE_TIMEOUT_MS,
            "Evaluating in the page",
          ),
          context,
          closePageOnAbort(meta.page),
        );
      }
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(
        args.ref
          ? describeRefFailure(error, args.ref).message
          : errorMessage(error),
      );
    }
    let serialized: string;
    try {
      serialized = JSON.stringify(value) ?? String(value);
    } catch {
      serialized = String(value);
    }
    if (serialized.length > EVALUATE_RESULT_CHAR_LIMIT) {
      serialized = `${serialized.slice(0, EVALUATE_RESULT_CHAR_LIMIT)}… [truncated]`;
      context.emitProgress({
        message: "evaluate result truncated",
        data: { limit: EVALUATE_RESULT_CHAR_LIMIT },
      });
    }
    return success({ value: serialized, url: meta.page.url() });
  }

  private async wait(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(waitSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    const provided = [args.text, args.selector, args.timeMs].filter(
      (value) => value !== undefined,
    ).length;
    if (provided !== 1) {
      return failure("Provide exactly one of text, selector or timeMs.");
    }
    await this.launch(session, context);
    const meta = await abortable(session.resolvePage(), context);
    const timeout = Math.min(args.timeoutMs ?? 10_000, WAIT_TIMEOUT_MS);
    if (args.timeMs != null) {
      context.emitProgress({ message: `waiting ${args.timeMs}ms` });
      await abortable(
        new Promise<void>((resolve) => setTimeout(resolve, args.timeMs)),
        context,
        closePageOnAbort(meta.page),
      );
      return success({ waitedMs: args.timeMs, url: meta.page.url() });
    }
    if (args.text != null) {
      context.emitProgress({ message: `waiting for text "${args.text}"` });
      try {
        await abortable(
          meta.page
            .getByText(args.text)
            .first()
            .waitFor({ state: "visible", timeout }),
          context,
          closePageOnAbort(meta.page),
        );
      } catch (error) {
        if (context.signal.aborted) throw error;
        return failure(
          `Text "${args.text}" did not become visible within ${timeout}ms. Run mcp.builtin-synax-browser.snapshot to see the current state.`,
        );
      }
      return success({ matched: args.text, url: meta.page.url() });
    }
    const selector = args.selector!;
    context.emitProgress({ message: `waiting for selector "${selector}"` });
    try {
      const matched = await abortable(
        meta.page.waitForSelector(selector, { timeout }),
        context,
        closePageOnAbort(meta.page),
      );
      if (!matched) {
        return failure(
          `Selector "${selector}" did not match within ${timeout}ms. Run mcp.builtin-synax-browser.snapshot to see the current state.`,
        );
      }
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(
        `Selector "${selector}" did not match within ${timeout}ms. Run mcp.builtin-synax-browser.snapshot to see the current state.`,
      );
    }
    return success({ matched: selector, url: meta.page.url() });
  }

  private async close(
    input: unknown,
    session: BrowserToolSession,
    context: BrowserCallContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(closeSchema, input);
    if (!parsed.ok) return parsed.output;
    const args = parsed.value;
    if (args.scope === "tab") {
      const pageSeq =
        args.pageSeq ??
        session.tabs().find((tab) => tab.active)?.seq ??
        0;
      try {
        await abortable(session.closeTab(pageSeq), context);
      } catch (error) {
        if (context.signal.aborted) throw error;
        return failure(errorMessage(error));
      }
      return success({ closed: "tab", tabs: session.tabs() });
    }
    await this.closeBrowser("Closed by the browser MCP tool.");
    return success({ closed: "browser" });
  }
}
