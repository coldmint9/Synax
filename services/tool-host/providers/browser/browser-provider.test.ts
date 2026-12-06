import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import type {
  ToolCall,
  ToolEvent,
  ToolProviderContext,
  ToolSessionScope,
} from "../../protocol.js";
import {
  createBrowserProvider,
  type BrowserProviderDependencies,
  type BrowserToolSession,
} from "./browser-provider.js";
import { ToolCatalog } from "../../manifest.js";
import { fakePage } from "../../../local-node/modules/agent-runtime/tools/browser/__tests__/browser-fakes.js";
import type {
  ConsoleEntry,
  NetworkEntry,
} from "../../../local-node/modules/agent-runtime/tools/browser/browser-session.js";

class FakeBuffer<T> {
  readonly items: T[] = [];
  get length(): number {
    return this.items.length;
  }
}

class FakeSession implements BrowserToolSession {
  disposed = false;
  readonly consoleBuffer = new FakeBuffer<ConsoleEntry>();
  readonly networkBuffer = new FakeBuffer<NetworkEntry>();
  readonly page = fakePage();
  readonly closeTab = vi.fn(async (pageSeq: number) => {
    void pageSeq;
    this.page.calls.closed = true;
  });
  readonly dispose = vi.fn(async (reason: string) => {
    void reason;
    this.disposed = true;
  });
  readonly touch = vi.fn();

  async ensureLaunched(): Promise<unknown> {
    return this.page;
  }

  async resolvePage(options?: {
    newTab?: boolean;
    pageSeq?: number;
  }): Promise<{ seq: number; page: ReturnType<typeof fakePage> }> {
    void options;
    return { seq: 1, page: this.page };
  }

  tabs(): Array<{ seq: number; url: string; active: boolean }> {
    return [{
      seq: 1,
      url: this.page.url() || "about:blank",
      active: true,
    }];
  }

  describeTabs(): string {
    return `tab 1*: ${this.page.url() || "about:blank"}`;
  }
}

interface Harness {
  sessions: Map<string, FakeSession>;
  headless: Map<string, boolean>;
  close: ReturnType<typeof vi.fn>;
  deps: BrowserProviderDependencies;
}

function fakeDeps(): Harness {
  const sessions = new Map<string, FakeSession>();
  const headless = new Map<string, boolean>();
  const close = vi.fn(
    async (_sessionId: string, _reason: string) => undefined,
  );
  const deps: BrowserProviderDependencies = {
    acquire: async (sessionId: string, headlessMode: boolean) => {
      headless.set(sessionId, headlessMode);
      let session = sessions.get(sessionId);
      if (!session) {
        session = new FakeSession();
        sessions.set(sessionId, session);
      }
      return session;
    },
    close,
    defaultHeadless: () => true,
  };
  return { sessions, headless, close, deps };
}

function scope(sessionId: string): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot: "/tmp/tool-host-browser",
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
    workspaceRoot: "/tmp/tool-host-browser",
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

async function run(
  provider: ReturnType<typeof createBrowserProvider>,
  tool: string,
  input: unknown,
  contextValue: ToolProviderContext,
  sessionId = "s1",
): Promise<ToolEvent[]> {
  return collect(provider.execute(call(tool, input, sessionId), contextValue));
}

function providerWith(harness: Harness) {
  return createBrowserProvider({ deps: harness.deps });
}


function resultPayload(event: ToolEvent | undefined): Record<string, unknown> {
  return (event as { result?: Record<string, unknown> } | undefined)?.result ?? {};
}

describe("browser provider manifest", () => {
  it("declares every browser tool as an rpc read tool with a JSON schema", () => {
    const provider = providerWith(fakeDeps());
    const entries = provider.tools();
    expect(entries.map((entry) => entry.name)).toEqual([
      "browser.navigate",
      "browser.serve",
      "browser.snapshot",
      "browser.click",
      "browser.type",
      "browser.screenshot",
      "browser.console",
      "browser.network",
      "browser.evaluate",
      "browser.wait",
      "browser.close",
    ]);
    for (const entry of entries) {
      expect(entry.route).toBe("rpc");
      expect(entry.category).toBe("read");
      
      expect(entry.mutability).toBe("read");
      expect(entry.description).not.toBe("");
      expect(entry.inputSchema).toMatchObject({ type: "object" });
    }
    
    const catalog = new ToolCatalog([provider]);
    expect(catalog.tools).toEqual(entries.map((entry) => entry.name).sort());
  });
});

describe("browser provider execution", () => {
  it("navigates, emits progress and returns the snapshot with tabs", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const controller = new AbortController();
    const contextValue = context(controller);
    const events = await run(
      provider,
      "browser.navigate",
      { url: "http://localhost:5173/app" },
      contextValue,
    );
    const result = events.at(-1);
    expect(result).toMatchObject({
      type: "result",
      isError: false,
      result: {
        url: "http://localhost:5173/app",
        title: "Test Page",
        snapshot: expect.stringContaining("Save"),
        tabs: [{ seq: 1, url: "http://localhost:5173/app", active: true }],
      },
    });
    const messages = (contextValue.emitProgress as ReturnType<typeof vi.fn>).mock
      .calls.map((entry) => (entry[0] as { message?: string }).message);
    expect(messages).toContain("opening http://localhost:5173/app");
    expect(messages).toContain("page loaded");
  });

  it("serves a workspace directory on loopback and closes it with the session", async () => {
    const root = mkdtempSync(path.join(tmpdir(), "tool-host-preview-"));
    writeFileSync(
      path.join(root, "index.html"),
      "<!doctype html><title>preview</title>",
    );
    const provider = providerWith(fakeDeps());
    const ctx = context(new AbortController(), { workspaceRoot: root });
    const [first] = await run(provider, "browser.serve", { root: "." }, ctx);
    const origin = String(resultPayload(first).origin);
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect((await fetch(`${origin}/`)).status).toBe(200);
    const [second] = await run(provider, "browser.serve", { root: "." }, ctx);
    expect(resultPayload(second)).toMatchObject({ origin, reused: true });
    await provider.closeSession("s1");
    await expect(fetch(`${origin}/`)).rejects.toThrow();
    rmSync(root, { recursive: true, force: true });
  });

  it("refuses a preview root outside the session workspace", async () => {
    const provider = providerWith(fakeDeps());
    const events = await run(
      provider,
      "browser.serve",
      { root: "../outside" },
      context(new AbortController()),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: "result",
        isError: true,
        result: { error: expect.stringContaining("outside the session workspace") },
      }),
    ]);
  });

  it("refuses non-http URLs without touching the browser", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "browser.navigate",
      { url: "file:///etc/passwd" },
      context(new AbortController()),
    );
    expect(events).toEqual([
      expect.objectContaining({
        type: "result",
        isError: true,
        result: { error: expect.stringContaining("Only http") },
      }),
    ]);
    expect(harness.sessions.get("s1")?.page.calls.closed).toBe(false);
  });

  it("saves the image to a session file instead of streaming base64", async () => {
    const assets = mkdtempSync(path.join(tmpdir(), "synax-tool-host-assets-"));
    const previous = process.env.SYNAX_TOOL_HOST_ASSETS_DIR;
    process.env.SYNAX_TOOL_HOST_ASSETS_DIR = assets;
    try {
      const harness = fakeDeps();
      const provider = providerWith(harness);
      await provider.openSession(scope("s1"));
      const contextValue = context(new AbortController());
      const events = await run(
        provider,
        "browser.screenshot",
        { fullPage: true, filename: "login page.jpg" },
        contextValue,
      );
      const expected = Buffer.from("fake-jpeg-bytes");
      const terminal = events.at(-1);
      expect(terminal).toMatchObject({
        type: "result",
        isError: false,
        result: {
          filename: "login-page.jpg",
          mimeType: "image/jpeg",
          bytes: expected.byteLength,
          fullPage: true,
        },
      });
      if (terminal?.type !== "result") throw new Error("unreachable");
      const result = terminal.result as { path: string };
      expect(result.path.startsWith(assets)).toBe(true);
      
      expect(terminal.result).not.toHaveProperty("image");
      expect(readFileSync(result.path)).toEqual(expected);
      const progress = (contextValue.emitProgress as ReturnType<typeof vi.fn>)
        .mock.calls.map((entry) => entry[0]);
      expect(progress).toContainEqual({
        message: "screenshot captured",
        data: {
          mimeType: "image/jpeg",
          bytes: expected.byteLength,
          path: result.path,
        },
      });
    } finally {
      if (previous === undefined) delete process.env.SYNAX_TOOL_HOST_ASSETS_DIR;
      else process.env.SYNAX_TOOL_HOST_ASSETS_DIR = previous;
      rmSync(assets, { recursive: true, force: true });
    }
  });

  it("truncates long snapshots and reports it as progress", async () => {
    const harness = fakeDeps();
    harness.deps.acquire = async () => {
      const session = new FakeSession();
      session.page.locator = () => ({
        ariaSnapshot: async () => "x".repeat(70_000),
      });
      harness.sessions.set("s1", session);
      return session;
    };
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const contextValue = context(new AbortController());
    const events = await run(
      provider,
      "browser.snapshot",
      {},
      contextValue,
    );
    const result = events.at(-1);
    expect(result).toMatchObject({ type: "result", isError: false });
    if (result?.type !== "result") throw new Error("missing result");
    expect((result.result as { snapshot: string }).snapshot).toContain(
      "snapshot truncated at 60000 chars",
    );
    const progress = (contextValue.emitProgress as ReturnType<typeof vi.fn>)
      .mock.calls.map((entry) => entry[0]);
    expect(progress).toContainEqual({
      message: "snapshot truncated",
      data: { limit: 60_000, chars: 70_000 },
    });
  });

  it("maps a stale ref to an actionable tool error", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "browser.click",
      { ref: "e999" },
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { error: expect.stringContaining("no longer resolves") },
    });
  });

  it("closes only the current page when the call is cancelled", async () => {
    const harness = fakeDeps();
    const started = Promise.withResolvers<void>();
    harness.deps.acquire = async (sessionId: string) => {
      const session = new FakeSession();
      const original = session.page.locator.bind(session.page);
      session.page.locator = (selector: string) => {
        if (selector === "aria-ref=e1") {
          return {
            click: () => {
              started.resolve();
              return new Promise(() => undefined);
            },
          };
        }
        return original(selector);
      };
      harness.sessions.set(sessionId, session);
      return session;
    };
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const controller = new AbortController();
    const generator = provider.execute(
      call("browser.click", { ref: "e1" }),
      context(controller),
    );
    const iterator = generator[Symbol.asyncIterator]();
    const pending = iterator.next();
    await started.promise;
    controller.abort(new Error("cancelled by test"));
    await expect(pending).rejects.toThrow("cancelled by test");
    const page = harness.sessions.get("s1")?.page;
    expect(page?.calls.closed).toBe(true);
    expect(harness.close).not.toHaveBeenCalled();
  });

  it("closes a tab without touching the browser process", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "browser.close",
      { scope: "tab", pageSeq: 1 },
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      result: { closed: "tab" },
    });
    expect(harness.sessions.get("s1")?.page.calls.closed).toBe(true);
    expect(harness.close).not.toHaveBeenCalled();
  });
});

describe("browser provider session lifecycle", () => {
  it("keeps one browser per session and releases only the requested session", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    await provider.openSession(scope("s2"));
    expect(harness.sessions.has("s1")).toBe(true);
    expect(harness.sessions.has("s2")).toBe(true);
    expect(harness.sessions.get("s1")).not.toBe(harness.sessions.get("s2"));

    await provider.closeSession("s1");
    expect(harness.close).toHaveBeenCalledTimes(1);
    expect(harness.close).toHaveBeenCalledWith(
      "s1",
      "The tool host released the session.",
    );
    await expect(
      run(
        provider,
        "browser.snapshot",
        {},
        context(new AbortController(), { sessionId: "s1" }),
        "s1",
      ),
    ).rejects.toMatchObject({ code: "SESSION_RELEASED" });

    
    const events = await run(
      provider,
      "browser.snapshot",
      {},
      context(new AbortController(), { sessionId: "s2" }),
      "s2",
    );
    expect(events.at(-1)).toMatchObject({ type: "result", isError: false });
  });

  it("starts a fresh browser after browser.close without releasing the session", async () => {
    const harness = fakeDeps();
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    await run(
      provider,
      "browser.close",
      {},
      context(new AbortController()),
    );
    expect(harness.close).toHaveBeenCalledWith(
      "s1",
      "Closed by browser.close.",
    );
    const again = await run(
      provider,
      "browser.snapshot",
      {},
      context(new AbortController()),
    );
    expect(again.at(-1)).toMatchObject({ type: "result", isError: false });
    expect(harness.sessions.has("s1")).toBe(true);
  });

  it("honours navigate.headless when starting a fresh browser", async () => {
    const harness = fakeDeps();
    harness.deps.acquire = async (sessionId: string, headless: boolean) => {
      harness.headless.set(sessionId, headless);
      let session = harness.sessions.get(sessionId);
      if (!session) {
        session = new FakeSession();
        harness.sessions.set(sessionId, session);
      }
      return session;
    };
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    
    expect(harness.headless.get("s1")).toBe(true);
    await run(
      provider,
      "browser.close",
      {},
      context(new AbortController()),
    );
    await run(
      provider,
      "browser.navigate",
      { url: "http://localhost:5173/", headless: false },
      context(new AbortController()),
    );
    expect(harness.headless.get("s1")).toBe(false);
  });

  it("waits for an in-flight launch before disposing the session", async () => {
    const harness = fakeDeps();
    const launch = Promise.withResolvers<void>();
    harness.deps.acquire = async (sessionId: string) => {
      const session = new FakeSession();
      session.ensureLaunched = async () => {
        await launch.promise;
        return session.page;
      };
      harness.sessions.set(sessionId, session);
      return session;
    };
    const provider = providerWith(harness);
    await provider.openSession(scope("s1"));
    const controller = new AbortController();
    const pending = collect(
      provider.execute(
        call("browser.snapshot", {}),
        context(controller),
      ),
    );
    await new Promise((resolve) => setTimeout(resolve, 0));
    controller.abort(new Error("stop"));
    await expect(pending).rejects.toThrow("stop");

    let closed = false;
    const closing = provider.closeSession("s1").then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    
    expect(closed).toBe(false);
    expect(harness.close).not.toHaveBeenCalled();
    launch.resolve();
    await closing;
    expect(harness.close).toHaveBeenCalledWith(
      "s1",
      "The tool host released the session.",
    );
  });
});
