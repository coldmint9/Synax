














import { mkdir, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Page } from "playwright-core";
import {
  ToolHostError,
  type ToolCall,
  type ToolEvent,
  type ToolManifestEntry,
  type ToolProvider,
  type ToolProviderContext,
  type ToolProviderOutput,
  type ToolSessionScope,
} from "../../protocol.js";
import {
  abortable,
  abortError,
  errorMessage,
  failure,
  isRecord,
  parseInput,
  success,
  withTimeout,
} from "../shared/provider-utils.js";
import {
  BrowserSession,
  gotoPage,
  validateHttpUrl,
  type BrowserLauncher,
  type ConsoleEntry,
  type NetworkEntry,
} from "../../../local-node/modules/agent-runtime/tools/browser/browser-session.js";
import { defaultHeadless } from "../../../local-node/modules/agent-runtime/tools/browser/browser-launch.js";
import {
  startPreviewServer,
  type BrowserPreview,
} from "../../../local-node/modules/agent-runtime/tools/browser/browser-preview.js";
import {
  ACTION_TIMEOUT_MS,
  BROWSER_ENTRIES,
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
import type {
  BrowserProviderDependencies,
  BrowserProviderOptions,
  BrowserToolSession,
} from "./browser-contracts.js";

export type {
  BrowserProviderDependencies,
  BrowserProviderOptions,
  BrowserToolSession,
} from "./browser-contracts.js";

interface BrowserRecord {
  session: BrowserToolSession;
}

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
  context: ToolProviderContext,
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
  return `${yaml.slice(0, SNAPSHOT_CHAR_LIMIT)}\n… [snapshot truncated at ${SNAPSHOT_CHAR_LIMIT} chars; pass depth to limit, or target a smaller region via browser.evaluate]`;
}

async function stateWithSnapshot(
  page: Page,
  session: BrowserToolSession,
  context: ToolProviderContext,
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
    hint: "Interact with [ref=eN] handles via browser.click / browser.type. Re-snapshot after navigation; refs go stale.",
  };
}

async function optionalSnapshot(
  page: Page,
  session: BrowserToolSession,
  context: ToolProviderContext,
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
      `Ref ${ref} no longer resolves to its element (the page changed since the last snapshot). Run browser.snapshot again and use a fresh [ref=eN]. (${message})`,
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









async function saveScreenshot(
  sessionId: string,
  filename: string,
  buffer: Buffer,
): Promise<string> {
  const root =
    process.env.SYNAX_TOOL_HOST_ASSETS_DIR?.trim() ||
    path.join(os.tmpdir(), "synax-tool-host");
  const sessionDir = path.join(
    root,
    sessionId.replace(/[^\w.-]+/g, "_") || "session",
  );
  await mkdir(sessionDir, { recursive: true, mode: 0o700 });
  const target = path.join(sessionDir, filename);
  await writeFile(target, buffer, { mode: 0o600 });
  return target;
}

export class BrowserProvider implements ToolProvider {
  readonly name = "browser";
  private readonly deps: BrowserProviderDependencies;
  private readonly sessions = new Map<string, BrowserRecord>();
  
  private readonly released = new Set<string>();
  
  private readonly previews = new Map<string, BrowserPreview>();
  
  private readonly launches = new WeakMap<
    BrowserToolSession,
    Set<Promise<unknown>>
  >();

  constructor(deps: BrowserProviderDependencies) {
    this.deps = deps;
  }

  tools(): readonly ToolManifestEntry[] {
    return BROWSER_ENTRIES;
  }

  async openSession(scope: ToolSessionScope): Promise<void> {
    this.released.delete(scope.sessionId);
    if (this.sessions.has(scope.sessionId)) return;
    const session = await this.deps.acquire(
      scope.sessionId,
      this.deps.defaultHeadless(),
    );
    this.sessions.set(scope.sessionId, { session });
  }

  async closeSession(sessionId: string): Promise<void> {
    this.released.add(sessionId);
    await this.closeBrowser(sessionId, "The tool host released the session.");
  }

  async *execute(
    call: ToolCall,
    context: ToolProviderContext,
  ): AsyncGenerator<ToolEvent> {
    if (context.signal.aborted) throw abortError(context);
    const headless =
      call.tool === "browser.navigate" && isRecord(call.input) &&
      typeof call.input.headless === "boolean"
        ? call.input.headless
        : undefined;
    const record = await this.recordFor(call.sessionId, headless);
    if (context.signal.aborted) throw abortError(context);
    const output = await this.dispatch(call, record.session, context);
    yield { type: "result", result: output.result, isError: output.isError === true };
  }

  private async recordFor(
    sessionId: string,
    headless?: boolean,
  ): Promise<BrowserRecord> {
    if (this.released.has(sessionId)) {
      throw new ToolHostError(
        410,
        "SESSION_RELEASED",
        `browser session was released: ${sessionId}`,
      );
    }
    const existing = this.sessions.get(sessionId);
    if (existing) return existing;
    
    const session = await this.deps.acquire(
      sessionId,
      headless ?? this.deps.defaultHeadless(),
    );
    const record: BrowserRecord = { session };
    this.sessions.set(sessionId, record);
    return record;
  }

  private async closeBrowser(sessionId: string, reason: string): Promise<void> {
    const record = this.sessions.get(sessionId);
    this.sessions.delete(sessionId);
    if (record) {
      
      const pending = [...(this.launches.get(record.session) ?? [])];
      if (pending.length > 0) await Promise.allSettled(pending);
      this.launches.delete(record.session);
    }
    await this.closePreviews(sessionId);
    await this.deps.close(sessionId, reason);
  }

  
  private async closePreviews(sessionId: string): Promise<void> {
    const prefix = `${sessionId}\u0000`;
    for (const [key, preview] of [...this.previews]) {
      if (!key.startsWith(prefix)) continue;
      this.previews.delete(key);
      await preview.close().catch(() => undefined);
    }
  }

  




  private async launch(
    session: BrowserToolSession,
    context: ToolProviderContext,
  ): Promise<void> {
    const promise = session.ensureLaunched();
    let pending = this.launches.get(session);
    if (!pending) {
      pending = new Set();
      this.launches.set(session, pending);
    }
    pending.add(promise);
    const cleanup = (): void => {
      pending!.delete(promise);
    };
    promise.then(cleanup, cleanup);
    await abortable(promise, context);
  }

  private async dispatch(
    call: ToolCall,
    session: BrowserToolSession,
    context: ToolProviderContext,
  ): Promise<ToolProviderOutput> {
    switch (call.tool) {
      case "browser.navigate":
        return this.navigate(call.input, session, context);
      case "browser.serve":
        return this.serve(call.input, context);
      case "browser.snapshot":
        return this.snapshot(call.input, session, context);
      case "browser.click":
        return this.click(call.input, session, context);
      case "browser.type":
        return this.typeText(call.input, session, context);
      case "browser.screenshot":
        return this.screenshot(call.input, session, context);
      case "browser.console":
        return this.console(call.input, session);
      case "browser.network":
        return this.network(call.input, session, context);
      case "browser.evaluate":
        return this.evaluate(call.input, session, context);
      case "browser.wait":
        return this.wait(call.input, session, context);
      case "browser.close":
        return this.close(call.input, session, context);
      default:
        throw new ToolHostError(
          400,
          "TOOL_NOT_FOUND",
          `browser provider does not own ${call.tool}`,
        );
    }
  }

  




  private async serve(
    input: unknown,
    context: ToolProviderContext,
  ): Promise<ToolProviderOutput> {
    const parsed = parseInput(serveSchema, input);
    if (!parsed.ok) return parsed.output;
    const relative = parsed.value.root ?? ".";
    const boundary = path.resolve(context.workspaceRoot);
    const root = path.resolve(boundary, relative);
    if (root !== boundary && !root.startsWith(`${boundary}${path.sep}`))
      return failure(`${relative} is outside the session workspace.`);
    const key = `${context.sessionId}\u0000${root}`;
    const existing = this.previews.get(key);
    if (existing)
      return success({ origin: existing.origin, root: existing.root, reused: true });
    let preview: BrowserPreview;
    try {
      preview = await startPreviewServer(root);
    } catch (error) {
      return failure(errorMessage(error));
    }
    this.previews.set(key, preview);
    return success({
      origin: preview.origin,
      root: preview.root,
      hint: `Open ${preview.origin}/ with browser.navigate. The server serves this directory read-only and closes with the browser session.`,
    });
  }

  private async navigate(
    input: unknown,
    session: BrowserToolSession,
    context: ToolProviderContext,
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
    context: ToolProviderContext,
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
    context: ToolProviderContext,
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
    context: ToolProviderContext,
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
    context: ToolProviderContext,
  ): Promise<ToolProviderOutput> {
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
    let file: string;
    try {
      file = await saveScreenshot(context.sessionId, filename, buffer);
    } catch (error) {
      return failure(`Screenshot could not be saved: ${errorMessage(error)}`, {
        bytes,
      });
    }
    context.emitProgress({
      message: "screenshot captured",
      data: { mimeType: "image/jpeg", bytes, path: file },
    });
    return success({
      path: file,
      filename,
      mimeType: "image/jpeg",
      bytes,
      url: state.url,
      fullPage: args.fullPage === true,
    });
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
    context: ToolProviderContext,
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
    context: ToolProviderContext,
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
    context: ToolProviderContext,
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
          `Text "${args.text}" did not become visible within ${timeout}ms. Run browser.snapshot to see the current state.`,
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
          `Selector "${selector}" did not match within ${timeout}ms. Run browser.snapshot to see the current state.`,
        );
      }
    } catch (error) {
      if (context.signal.aborted) throw error;
      return failure(
        `Selector "${selector}" did not match within ${timeout}ms. Run browser.snapshot to see the current state.`,
      );
    }
    return success({ matched: selector, url: meta.page.url() });
  }

  private async close(
    input: unknown,
    session: BrowserToolSession,
    context: ToolProviderContext,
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
    await this.closeBrowser(
      context.sessionId,
      "Closed by browser.close.",
    );
    return success({ closed: "browser" });
  }
}











function defaultDeps(
  launcher: BrowserLauncher | undefined,
): BrowserProviderDependencies {
  const sessions = new Map<string, BrowserSession>();
  return {
    acquire: async (sessionId, headless) => {
      const existing = sessions.get(sessionId);
      if (existing && !existing.disposed) {
        existing.touch();
        return existing;
      }
      const session = new BrowserSession({
        sessionId,
        headless,
        ...(launcher ? { launcher } : {}),
      });
      sessions.set(sessionId, session);
      return session;
    },
    close: async (sessionId, reason) => {
      const session = sessions.get(sessionId);
      if (!session) return;
      sessions.delete(sessionId);
      await session.dispose(reason).catch(() => undefined);
    },
    defaultHeadless,
  };
}

export function createBrowserProvider(
  options: BrowserProviderOptions = {},
): BrowserProvider {
  const fallback = defaultDeps(options.launcher);
  return new BrowserProvider({
    acquire: options.deps?.acquire ?? fallback.acquire,
    close: options.deps?.close ?? fallback.close,
    defaultHeadless:
      options.deps?.defaultHeadless ?? fallback.defaultHeadless,
  });
}
