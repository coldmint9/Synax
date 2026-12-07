import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BrowserController } from "./browser-controller.js";
import type { BrowserToolSession } from "./browser-contracts.js";
import type { BrowserSessionConfig, ConsoleEntry, NetworkEntry } from "./browser-session.js";
import { fakePage } from "./__tests__/browser-fakes.js";

class FakeBuffer<T> {
  readonly items: T[] = [];
  get length(): number {
    return this.items.length;
  }
}

class FakeSession implements BrowserToolSession {
  readonly consoleBuffer = new FakeBuffer<ConsoleEntry>();
  readonly networkBuffer = new FakeBuffer<NetworkEntry>();
  readonly page = fakePage();
  readonly closeTab = vi.fn(async (pageSeq: number) => {
    void pageSeq;
    this.page.calls.closed = true;
  });
  readonly dispose = vi.fn(async (reason: string) => {
    void reason;
  });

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

const roots: string[] = [];
const browsers: BrowserController[] = [];

function setup(createSession = (_config: BrowserSessionConfig) => new FakeSession()) {
  const root = mkdtempSync(path.join(tmpdir(), "synax-browser-mcp-"));
  const sessions: FakeSession[] = [];
  const create = vi.fn((config: BrowserSessionConfig) => {
    const session = createSession(config);
    sessions.push(session);
    return session;
  });
  const browser = new BrowserController(root, "test-session", create);
  const abort = new AbortController();
  const progress = vi.fn();
  const context = { signal: abort.signal, emitProgress: progress };
  roots.push(root);
  browsers.push(browser);
  return { root, browser, create, abort, progress, sessions, context };
}

afterEach(async () => {
  await Promise.all(browsers.splice(0).map((browser) => browser.closeBrowser("Test completed")));
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("Browser MCP operations", () => {
  it("opens a page, returns its snapshot and reuses the browser", async () => {
    const { browser, context, create, progress } = setup();
    const url = "http://localhost:5173/app";
    expect(await browser.execute("navigate", { url, headless: false }, context)).toMatchObject({
      result: { url, title: "Test Page", snapshot: expect.stringContaining("Save") },
    });
    await browser.execute("snapshot", {}, context);
    expect(create).toHaveBeenCalledExactlyOnceWith({ sessionId: "test-session", headless: false });
    expect(progress).toHaveBeenCalledWith(expect.objectContaining({ message: "page loaded" }));
  });

  it("serves only the workspace and stops the preview with the browser", async () => {
    const { browser, root, context } = setup();
    mkdirSync(path.join(root, "dist"));
    writeFileSync(path.join(root, "dist", "index.html"), "<title>preview</title>");
    symlinkSync(path.dirname(root), path.join(root, "external"), "junction");
    await expect(browser.execute("serve", { root: "external" }, context)).resolves.toMatchObject({
      isError: true, result: { error: expect.stringContaining("outside the session workspace") },
    });
    const preview = await browser.execute("serve", { root: "dist" }, context);
    const origin = (preview.result as { origin: string }).origin;
    expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(await (await fetch(origin)).text()).toBe("<title>preview</title>");
    await expect(browser.execute("serve", { root: "dist" }, context)).resolves.toMatchObject({
      result: { origin, reused: true },
    });
    await browser.execute("close", {}, context);
    await expect(fetch(origin)).rejects.toThrow();
  });

  it("rejects non-http navigation before launching Chromium", async () => {
    const { browser, context, sessions } = setup(() => {
      const session = new FakeSession();
      session.ensureLaunched = vi.fn(session.ensureLaunched);
      return session;
    });
    await expect(browser.execute("navigate", { url: "file:///tmp/local.html" }, context))
      .resolves.toMatchObject({ isError: true, result: { error: expect.stringContaining("Only http") } });
    expect(sessions[0]?.ensureLaunched).not.toHaveBeenCalled();
  });

  it("returns screenshot metadata and the JPEG content separately", async () => {
    const { browser, context } = setup();
    const bytes = Buffer.from("fake-jpeg-bytes");
    await expect(browser.execute("screenshot", { fullPage: true, filename: "login page.jpg" }, context))
      .resolves.toMatchObject({
        result: { filename: "login-page.jpg", mimeType: "image/jpeg", bytes: bytes.length, fullPage: true },
        image: { type: "image", mimeType: "image/jpeg", data: bytes.toString("base64") },
      });
  });

  it("truncates long snapshots and signals the limit", async () => {
    const { browser, context, progress } = setup(() => {
      const session = new FakeSession();
      session.page.locator = () => ({ ariaSnapshot: async () => "x".repeat(70_000) });
      return session;
    });
    await expect(browser.execute("snapshot", {}, context)).resolves.toMatchObject({
      result: { snapshot: expect.stringContaining("snapshot truncated at 60000 chars") },
    });
    expect(progress).toHaveBeenCalledWith({
      message: "snapshot truncated", data: { limit: 60_000, chars: 70_000 },
    });
  });

  it("reports stale refs and rejects multiple wait conditions", async () => {
    const { browser, context } = setup();
    await expect(browser.execute("click", { ref: "e999" }, context)).resolves.toMatchObject({
      isError: true, result: { error: expect.stringContaining("no longer resolves") },
    });
    await expect(browser.execute("wait", { text: "Ready", selector: "button" }, context)).resolves
      .toMatchObject({ isError: true, result: { error: expect.stringContaining("exactly one") } });
  });

  it("closes a tab without disposing the browser and starts fresh after browser close", async () => {
    const { browser, context, sessions } = setup();
    await browser.execute("close", { scope: "tab", pageSeq: 1 }, context);
    expect(sessions[0]?.page.calls.closed).toBe(true);
    expect(sessions[0]?.dispose).not.toHaveBeenCalled();
    await browser.execute("close", {}, context);
    expect(sessions[0]?.dispose).toHaveBeenCalledTimes(1);
    await browser.execute("snapshot", {}, context);
    expect(sessions).toHaveLength(2);
  });

  it("waits for a cancelled launch before disposing the browser", async () => {
    const started = Promise.withResolvers<void>();
    const launch = Promise.withResolvers<void>();
    const { browser, context, abort, sessions } = setup(() => {
      const session = new FakeSession();
      session.ensureLaunched = async () => {
        started.resolve();
        await launch.promise;
      };
      return session;
    });
    const pending = browser.execute("snapshot", {}, context);
    await started.promise;
    abort.abort(new Error("cancelled"));
    await expect(pending).rejects.toThrow("cancelled");
    const closing = browser.closeBrowser("Connection closed");
    expect(sessions[0]?.dispose).not.toHaveBeenCalled();
    launch.resolve();
    await closing;
    expect(sessions[0]?.dispose).toHaveBeenCalledTimes(1);
  });
});
