import { describe, expect, it, vi } from "vitest";
import type {
  ToolCall,
  ToolEvent,
  ToolProviderContext,
  ToolSessionScope,
} from "../../protocol.js";
import type { CodeWorkerPool } from "../../../local-node/modules/agent-runtime/code-mode/worker-pool.js";
import type { CodeCellRegistry } from "../../../local-node/modules/agent-runtime/code-mode/cells.js";
import type {
  CodeResult,
  ExecuteCodeInput,
} from "../../../local-node/modules/agent-runtime/code-mode/contracts.js";
import {
  createCodeProvider,
  type CodeExecutor,
} from "./code-provider.js";
import { ToolCatalog } from "../../manifest.js";

class FakePool {
  readonly close = vi.fn(async () => undefined);
}

function result(overrides: Partial<CodeResult> = {}): CodeResult {
  return {
    status: "completed",
    stdout: "",
    truncated: false,
    queueWaitMs: 0,
    durationMs: 1,
    ...overrides,
  };
}

interface Harness {
  provider: ReturnType<typeof createCodeProvider>;
  pools: Map<string, FakePool>;
  executeCode: ReturnType<typeof vi.fn<CodeExecutor>>;
}

function harness(executor?: CodeExecutor): Harness {
  const pools = new Map<string, FakePool>();
  const executeCode = vi.fn<CodeExecutor>(
    executor ?? (async () => result()),
  );
  const provider = createCodeProvider({
    executeCode,
    createPool: (sessionId) => {
      const pool = new FakePool();
      pools.set(sessionId, pool);
      return pool as unknown as CodeWorkerPool;
    },
  });
  return { provider, pools, executeCode };
}

function scope(sessionId: string): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot: "/tmp/tool-host-code",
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
    workspaceRoot: "/tmp/tool-host-code",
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

function call(code: unknown, sessionId = "s1"): ToolCall {
  return {
    requestId: "req-1",
    sessionId,
    runId: "run-1",
    callId: "call-1",
    tool: "code.run",
    input: { code },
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
  provider: ReturnType<typeof createCodeProvider>,
  code: unknown,
  contextValue: ToolProviderContext,
  sessionId = "s1",
): Promise<ToolEvent[]> {
  return collect(provider.execute(call(code, sessionId), contextValue));
}

describe("code provider manifest", () => {
  it("declares code.run as a read tool with the code-mode byte ceiling", () => {
    const { provider } = harness();
    const entries = provider.tools();
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      name: "code.run",
      route: "rpc",
      category: "read",
      mutability: "read",
    });
    expect(entries[0].inputSchema).toMatchObject({
      type: "object",
      required: ["code"],
      properties: {
        code: { type: "string", maxLength: 32_000 },
      },
      additionalProperties: false,
    });
    expect(entries[0].description).toContain("15 seconds");
    
    expect(new ToolCatalog([provider]).tools).toEqual(["code.run"]);
  });
});

describe("code provider execution", () => {
  it("maps a completed run to a non-error result", async () => {
    const { provider, executeCode } = harness(async () =>
      result({ status: "completed", value: { sum: 3 }, stdout: "log" }),
    );
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "return 3;",
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: false,
      result: {
        status: "completed",
        value: { sum: 3 },
        stdout: "log",
        truncated: false,
      },
    });
    expect(executeCode).toHaveBeenCalledWith(
      expect.objectContaining({
        code: "return 3;",
        sessionId: "s1",
        toolCallId: "call-1",
        allowYield: false,
      }),
      expect.anything(),
      expect.anything(),
    );
  });

  it("maps timeout and failure statuses to model-readable errors", async () => {
    const timedOut = harness(async () =>
      result({
        status: "timed_out",
        error: "Code Mode execution deadline exceeded.",
        durationMs: 15_000,
      }),
    );
    await timedOut.provider.openSession(scope("s1"));
    const timeoutEvents = await run(
      timedOut.provider,
      "while (true) {}",
      context(new AbortController()),
    );
    expect(timeoutEvents.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        status: "timed_out",
        error: "Code Mode execution deadline exceeded.",
        durationMs: 15_000,
      },
    });

    const failed = harness(async () =>
      result({ status: "failed", error: "Invalid JavaScript." }),
    );
    await failed.provider.openSession(scope("s1"));
    const failedEvents = await run(
      failed.provider,
      "not javascript",
      context(new AbortController()),
    );
    expect(failedEvents.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { status: "failed", error: "Invalid JavaScript." },
    });
  });

  it("maps unavailable to an error result", async () => {
    const { provider } = harness(async () =>
      result({
        status: "unavailable",
        error: "Code Mode worker pool is closed.",
      }),
    );
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "return 1;",
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        status: "unavailable",
        error: "Code Mode worker pool is closed.",
      },
    });
  });

  it("propagates cancellation instead of returning a result", async () => {
    const started = Promise.withResolvers<void>();
    const { provider } = harness(async (input) => {
      started.resolve();
      await new Promise<void>((resolve) => {
        if (input.signal?.aborted) resolve();
        else {
          input.signal?.addEventListener("abort", () => resolve(), {
            once: true,
          });
        }
      });
      return result({
        status: "cancelled",
        error: "Execution cancelled.",
      });
    });
    await provider.openSession(scope("s1"));
    const controller = new AbortController();
    const pending = collect(
      provider.execute(
        call("while (true) {}"),
        context(controller),
      ),
    );
    await started.promise;
    controller.abort(new Error("cancelled by test"));
    await expect(pending).rejects.toThrow("cancelled by test");
  });

  it("reports a cancelled executor result as REQUEST_ABORTED", async () => {
    const { provider } = harness(async () =>
      result({ status: "cancelled", error: "Execution cancelled." }),
    );
    await provider.openSession(scope("s1"));
    await expect(
      run(provider, "return 1;", context(new AbortController())),
    ).rejects.toMatchObject({ code: "REQUEST_ABORTED" });
  });

  it("refuses nested tool composition with a clear error", async () => {
    const { provider } = harness(async (input: ExecuteCodeInput) => {
      try {
        await input.callTool("file.read", { path: "a" }, input.signal!);
        return result({ status: "completed", value: "unexpected" });
      } catch (error) {
        return result({
          status: "failed",
          error: error instanceof Error ? error.message : String(error),
        });
      }
    });
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "return await tools.call('file.read', {path: 'a'});",
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: {
        status: "failed",
        error: expect.stringContaining("composition is not available"),
      },
    });
  });

  it("passes a host-provided composition caller through", async () => {
    const callTool = vi.fn(
      async (toolId: string, _args: Record<string, unknown>) => ({ toolId }),
    );
    const provider = createCodeProvider({
      callTool,
      executeCode: async (input) =>
        result({
          status: "completed",
          value: await input.callTool("file.read", {}, input.signal!),
        }),
      createPool: () => new FakePool() as unknown as CodeWorkerPool,
    });
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "return await tools.call('file.read', {});",
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: false,
      result: { value: { toolId: "file.read" } },
    });
    expect(callTool).toHaveBeenCalledWith(
      "file.read",
      {},
      expect.any(AbortSignal),
    );
  });

  it("rejects an oversized program before executing it", async () => {
    const { provider, executeCode } = harness();
    await provider.openSession(scope("s1"));
    const events = await run(
      provider,
      "x".repeat(32_001),
      context(new AbortController()),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      isError: true,
      result: { error: expect.stringContaining("Invalid input") },
    });
    expect(executeCode).not.toHaveBeenCalled();
  });
});

describe("code provider session lifecycle", () => {
  it("disposes the previous pool and cells when a session is re-opened", async () => {
    const pools: FakePool[] = [];
    const cells: Array<{ disposeSession: ReturnType<typeof vi.fn> }> = [];
    const provider = createCodeProvider({
      executeCode: async () => result(),
      createPool: () => {
        const pool = new FakePool();
        pools.push(pool);
        return pool as unknown as CodeWorkerPool;
      },
      createCells: () => {
        const registry = { disposeSession: vi.fn() };
        cells.push(registry);
        return registry as unknown as CodeCellRegistry;
      },
    });
    await provider.openSession(scope("s1"));
    await provider.openSession(scope("s1"));
    expect(pools[0].close).toHaveBeenCalledTimes(1);
    expect(cells[0].disposeSession).toHaveBeenCalledWith("s1");
    expect(pools[1].close).not.toHaveBeenCalled();
  });

  it("creates a pool per session and releases only the requested one", async () => {
    const { provider, pools } = harness();
    await provider.openSession(scope("s1"));
    await provider.openSession(scope("s2"));
    expect(pools.size).toBe(2);
    expect(pools.get("s1")).not.toBe(pools.get("s2"));

    await provider.closeSession("s1");
    expect(pools.get("s1")?.close).toHaveBeenCalledTimes(1);
    expect(pools.get("s2")?.close).not.toHaveBeenCalled();
    await expect(
      run(
        provider,
        "return 1;",
        context(new AbortController(), { sessionId: "s1" }),
        "s1",
      ),
    ).rejects.toMatchObject({ code: "SESSION_RELEASED" });

    const events = await run(
      provider,
      "return 1;",
      context(new AbortController(), { sessionId: "s2" }),
      "s2",
    );
    expect(events.at(-1)).toMatchObject({ type: "result", isError: false });
    await provider.closeSession("s1");
  });
});
