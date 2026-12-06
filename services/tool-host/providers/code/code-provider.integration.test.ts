







import { describe, expect, it } from "vitest";
import type {
  ToolCall,
  ToolEvent,
  ToolProviderContext,
  ToolSessionScope,
} from "../../protocol.js";
import { createCodeProvider } from "./code-provider.js";

function scope(sessionId: string): ToolSessionScope {
  return {
    sessionId,
    workspaceRoot: "/tmp/tool-host-code-integration",
    readOnly: false,
    unrestricted: false,
    limits: {
      maxConcurrentCalls: 1,
      maxInputBytes: 8 * 1024 * 1024,
      deadlineMs: 30_000,
    },
  };
}

function context(
  controller: AbortController,
  sessionId: string,
): ToolProviderContext {
  return {
    requestId: "req-integration",
    sessionId,
    runId: "run-integration",
    callId: "call-integration",
    workspaceRoot: "/tmp/tool-host-code-integration",
    readOnly: false,
    unrestricted: false,
    deadlineMs: 30_000,
    deadline: Date.now() + 30_000,
    signal: controller.signal,
    metadata: {},
    progress: () => undefined,
    emitProgress: () => undefined,
  };
}

function call(sessionId: string, code: string): ToolCall {
  return {
    requestId: "req-integration",
    sessionId,
    runId: "run-integration",
    callId: "call-integration",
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

describe("code provider with a real V8 worker", () => {
  it("runs JavaScript in an isolated QuickJS runtime", async () => {
    const sessionId = "s-code-real";
    const provider = createCodeProvider({
      poolOptions: { maxWorkers: 1, maxWaiting: 1 },
    });
    await provider.openSession(scope(sessionId));
    try {
      const events = await collect(
        provider.execute(
          call(sessionId, "const value = await Promise.resolve(21); return value * 2;"),
          context(new AbortController(), sessionId),
        ),
      );
      expect(events.at(-1)).toMatchObject({
        type: "result",
        isError: false,
        result: { status: "completed", value: 42 },
      });
    } finally {
      await provider.closeSession(sessionId);
    }
  }, 20_000);

  it("stops an endless program at the execution deadline", async () => {
    const sessionId = "s-code-timeout";
    const provider = createCodeProvider({
      poolOptions: { maxWorkers: 1, maxWaiting: 1 },
      limits: { timeoutMs: 100 },
    });
    await provider.openSession(scope(sessionId));
    try {
      const events = await collect(
        provider.execute(
          call(sessionId, "while (true) {}"),
          context(new AbortController(), sessionId),
        ),
      );
      expect(events.at(-1)).toMatchObject({
        type: "result",
        isError: true,
        result: {
          status: "timed_out",
          error: "Code Mode execution deadline exceeded.",
        },
      });
    } finally {
      await provider.closeSession(sessionId);
    }
  }, 20_000);

  it("cancels an in-flight program with the call's abort signal", async () => {
    const sessionId = "s-code-cancel";
    const provider = createCodeProvider({
      poolOptions: { maxWorkers: 1, maxWaiting: 1 },
    });
    await provider.openSession(scope(sessionId));
    try {
      const controller = new AbortController();
      const pending = collect(
        provider.execute(
          call(sessionId, "while (true) {}"),
          context(controller, sessionId),
        ),
      );
      setTimeout(() => controller.abort(new Error("cancelled by test")), 100);
      await expect(pending).rejects.toThrow("cancelled by test");
    } finally {
      await provider.closeSession(sessionId);
    }
  }, 20_000);
});
