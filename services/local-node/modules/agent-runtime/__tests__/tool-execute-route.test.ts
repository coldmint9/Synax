import { Hono } from "hono";
import { afterEach, describe, expect, it, vi, type Mock } from "vitest";
import type { RegisteredTool, ToolExecutionInput } from "../contracts.js";
import { AgentToolNotFoundError, AgentValidationError } from "../runtime-errors.js";
import {
  GATEWAY_TOOL_EXECUTE_PATH,
  createToolExecuteHandler,
  setToolHostControlToken,
  type ToolExecuteHandlerOptions,
  type ToolExecuteStepSource,
} from "../tool-execute-route.js";
import { toolRegistry } from "../tool-registry.js";
import { sessionLiveBus } from "../session-live-bus.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";

const HOST_TOKEN = "tool-host-token-0123456789";
const PATH = GATEWAY_TOOL_EXECUTE_PATH;

function registered(overrides: Partial<RegisteredTool> = {}): RegisteredTool {
  return {
    id: "session.list",
    label: "Sessions",
    description: "List sessions.",
    category: "read",
    internalGate: "none",
    mutability: "read",
    resumeBehavior: "auto",
    execute: vi.fn(async () => ({
      result: { items: [] },
      displaySummary: "ok",
      artifacts: [],
    })),
    ...overrides,
  };
}

function registryReturns(tool: RegisteredTool): RegisteredTool {
  vi.spyOn(toolRegistry, "getForSession").mockReturnValue(tool);
  return tool;
}

function appWith(options: ToolExecuteHandlerOptions = {}): Hono {
  const app = new Hono();
  app.post(
    PATH,
    createToolExecuteHandler({
      expectedToken: () => HOST_TOKEN,
      resolveSession: async (id) => ({
        id,
        readOnly: false,
        activeRunId: "run-1",
      }),
      ...options,
    }),
  );
  return app;
}


function appWithoutToken(): Hono {
  const app = new Hono();
  app.post(
    PATH,
    createToolExecuteHandler({
      resolveSession: async (id) => ({ id, readOnly: false }),
    }),
  );
  return app;
}

function post(
  app: Hono,
  body: unknown = {
    sessionId: "session-1",
    toolName: "session.list",
    input: { query: "board" },
  },
  authorization: string | null = `Bearer ${HOST_TOKEN}`,
) {
  return app.request(`http://localhost${PATH}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

function events(text: string): Array<Record<string, unknown>> {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

afterEach(() => {
  vi.restoreAllMocks();
  setToolHostControlToken(undefined);
});

describe("gateway tool execute route", () => {
  it("streams a registered tool's progress and result as NDJSON", async () => {
    const execute = vi.fn(async (input: ToolExecutionInput) => {
      input.onProgress?.({ files: 2, bytes: 12 });
      return {
        result: { items: ["a"] },
        displaySummary: "found",
        artifacts: [],
      };
    });
    registryReturns(registered({ execute }));
    const app = appWith();

    const response = await post(app);

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );
    expect(events(await response.text())).toEqual([
      { type: "progress", progress: { data: { files: 2, bytes: 12 } } },
      { type: "result", result: { items: ["a"] } },
    ]);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute.mock.calls[0][0]).toMatchObject({
      sessionId: "session-1",
      runId: "run-1",
      toolId: "session.list",
      category: "read",
      mutability: "read",
      args: { query: "board" },
    });
  });

  it("announces a delegation start before the engine's result can reach the transcript", async () => {
    registryReturns(
      registered({
        id: "subagent.delegate",
        category: "task",
        mutability: "task",
        execute: vi.fn(async () => ({
          result: { childSessionId: "child-1" },
          displaySummary: "delegated",
          artifacts: [],
        })),
      }),
    );
    const live: unknown[] = [];
    const unsubscribe = sessionLiveBus.subscribe("session-1", (event) =>
      live.push(event),
    );
    const stepSource: ToolExecuteStepSource = {
      activeRun: async () => ({ runId: "run-1" }),
      listSteps: async () => [
        { id: "step-1", runId: "run-1", status: "running", index: 1 },
      ],
    };
    try {
      const response = await post(
        appWith({ stepSource }),
        {
          sessionId: "session-1",
          toolName: "subagent.delegate",
          input: { name: "结构", prompt: "梳理仓库顶层目录结构" },
          runId: "run-1",
          callId: "call-1",
        },
      );
      await response.text();
    } finally {
      unsubscribe();
      sessionLiveBus.cleanup("session-1");
    }
    expect(live).toContainEqual({
      type: "tool_call",
      stepId: "step-1",
      toolCall: expect.objectContaining({
        id: expect.any(String),
        sessionId: "session-1",
        runId: "run-1",
        stepId: "step-1",
        modelToolCallId: "call-1",
        toolId: "subagent.delegate",
        status: "running",
        inputSummary: expect.stringContaining('"name":"结构"'),
      }),
    });
  });

  it("forwards supervision liveness as a heartbeat line, not as progress", async () => {
    const execute = vi.fn(async (input: ToolExecutionInput) => {
      input.onHeartbeat?.();
      return {
        result: { items: [] },
        displaySummary: "ok",
        artifacts: [],
      };
    });
    registryReturns(registered({ execute }));

    const response = await post(appWith());

    expect(events(await response.text())).toEqual([
      { type: "heartbeat" },
      { type: "result", result: { items: [] } },
    ]);
  });

  it("marks a failed tool outcome as a result error", async () => {
    registryReturns(
      registered({
        execute: vi.fn(async () => ({
          outcome: "failed" as const,
          result: { error: "board missing" },
          displaySummary: "board missing",
          artifacts: [],
        })),
      }),
    );
    const app = appWith();

    const response = await post(app);

    expect(response.status).toBe(200);
    expect(events(await response.text())).toEqual([
      { type: "result", result: { error: "board missing" }, isError: true },
    ]);
  });

  it("rejects a caller whose bearer is not the tool host token", async () => {
    const tool = registryReturns(registered());
    const app = appWith();

    for (const header of ["Bearer wrong-token", "Bearer ", "Basic abc", null]) {
      const response = await post(app, undefined, header);
      expect(response.status).toBe(401);
      expect(await response.json()).toMatchObject({
        error: { code: "UNAUTHORIZED" },
      });
    }
    expect(tool.execute).not.toHaveBeenCalled();
    expect(toolRegistry.getForSession).not.toHaveBeenCalled();
  });

  it("authenticates with the control token the supervisor registered", async () => {
    registryReturns(registered());
    setToolHostControlToken(HOST_TOKEN);
    const app = appWithoutToken();

    const response = await post(app);

    expect(response.status).toBe(200);
    expect(events(await response.text())).toEqual([
      { type: "result", result: { items: [] } },
    ]);
  });

  it("fails closed with 503 when no callback token was ever set", async () => {
    registryReturns(registered());
    const app = appWithoutToken();
    const response = await post(app);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "GATEWAY_NOT_CONFIGURED" },
    });
    expect(toolRegistry.getForSession).not.toHaveBeenCalled();
  });

  it("fails closed with 503 when an explicit token source is unset", async () => {
    const app = appWith({ expectedToken: () => undefined });
    const response = await post(app);
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      error: { code: "GATEWAY_NOT_CONFIGURED" },
    });
  });

  it("answers 404 for a tool the registry does not have", async () => {
    vi.spyOn(toolRegistry, "getForSession").mockImplementation(() => {
      throw new AgentToolNotFoundError("no.such.tool");
    });
    const app = appWith();
    const response = await post(app, {
      sessionId: "session-1",
      toolName: "no.such.tool",
      input: {},
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "TOOL_NOT_FOUND" },
    });
  });

  it("answers 400 for a registered tool the gateway cannot classify", async () => {
    registryReturns(registered({ id: "file.read" }));
    const app = appWith();
    const response = await post(app, {
      sessionId: "session-1",
      toolName: "file.read",
      input: {},
    });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: {
        code: "INVALID_REQUEST",
        message: "file.read is served by the kernel executor, not the gateway.",
      },
    });
  });

  it("refuses a write tool in a read-only session before execution", async () => {
    const tool = registryReturns(
      registered({
        id: "task.create",
        category: "task",
        mutability: "write",
      }),
    );
    const app = appWith({
      resolveSession: async (id) => ({ id, readOnly: true }),
    });

    const response = await post(app, {
      sessionId: "session-1",
      toolName: "task.create",
      input: { title: "x" },
    });

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({
      error: { code: "TOOL_NOT_ALLOWED" },
    });
    expect(tool.execute).not.toHaveBeenCalled();
  });






  it("answers 404 for an unknown session", async () => {
    const app = appWith({ resolveSession: async () => undefined });
    const response = await post(app);
    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({
      error: { code: "SESSION_NOT_FOUND" },
    });
  });

  it("answers 400 for a body without a session or tool name", async () => {
    const app = appWith();
    const response = await post(app, { sessionId: "session-1", input: {} });
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: { code: "INVALID_REQUEST" },
    });
  });
});


function stepTool(id: "plan.propose" | "mode.switch" | "closeout.report"): {
  tool: RegisteredTool;
  execute: Mock;
} {
  
  
  const refusal =
    id === "plan.propose"
      ? "A plan requires an active run step."
      : id === "mode.switch"
        ? "A mode switch requires an active run step."
        : "A closeout requires an active run.";
  const needsStep = id !== "closeout.report";
  const execute = vi.fn(async (input: ToolExecutionInput) => {
    if (!input.runId || (needsStep && !input.stepId))
      throw new AgentValidationError(refusal);
    return {
      result: { id, runId: input.runId, stepId: input.stepId },
      displaySummary: "ok",
      artifacts: [],
    };
  });
  return {
    tool: registered({ id, category: "task", mutability: "task", execute }),
    execute,
  };
}

describe("control tools that need the active run step", () => {
  it("hands plan.propose the newest active step from session history", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-1" })),
      listSteps: vi.fn(async () => [
        { id: "step-1", runId: "run-1", index: 0, status: "completed" },
        { id: "step-2", runId: "run-1", index: 1, status: "running" },
      ]),
    };
    const { tool, execute } = stepTool("plan.propose");
    registryReturns(tool);

    const response = await post(appWith({ stepSource: source }), {
      sessionId: "session-1",
      toolName: "plan.propose",
      input: { title: "x", steps: [] },
    });

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "plan.propose", runId: "run-1", stepId: "step-2" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: "step-2",
    });
    expect(source.activeRun).toHaveBeenCalledTimes(1);
    expect(source.listSteps).toHaveBeenCalledTimes(1);
  });

  it("hands mode.switch the step a hot session already mirrors", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-9" })),
      listSteps: vi.fn(async () => []),
      localSteps: vi.fn(() => [
        { id: "step-7", runId: "run-9", index: 2, status: "running" },
      ]),
    };
    const { tool, execute } = stepTool("mode.switch");
    registryReturns(tool);

    const response = await post(
      appWith({
        stepSource: source,
        resolveSession: async (id) => ({ id, readOnly: false, activeRunId: null }),
      }),
      { sessionId: "session-1", toolName: "mode.switch", input: { mode: "goal" } },
    );

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "mode.switch", runId: "run-9", stepId: "step-7" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-9",
      stepId: "step-7",
    });
    expect(source.listSteps).not.toHaveBeenCalled();
  });

  it("hands mode.switch the open live step before history holds its row", async () => {
    
    
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-9", stepId: "step-live" })),
      listSteps: vi.fn(async () => []),
      localSteps: vi.fn(() => []),
    };
    const { tool, execute } = stepTool("mode.switch");
    registryReturns(tool);

    const response = await post(
      appWith({
        stepSource: source,
        resolveSession: async (id) => ({ id, readOnly: false, activeRunId: null }),
      }),
      {
        sessionId: "session-1",
        toolName: "mode.switch",
        input: { mode: "chat" },
      },
    );

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "mode.switch", runId: "run-9", stepId: "step-live" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-9",
      stepId: "step-live",
    });
    expect(source.localSteps).toHaveBeenCalledTimes(1);
    expect(source.listSteps).not.toHaveBeenCalled();
  });

  it("ignores a live step that belongs to another run", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-old", stepId: "step-old" })),
      listSteps: vi.fn(async () => [
        { id: "step-2", runId: "run-1", index: 1, status: "running" },
      ]),
    };
    const { tool, execute } = stepTool("plan.propose");
    registryReturns(tool);

    const response = await post(appWith({ stepSource: source }), {
      sessionId: "session-1",
      toolName: "plan.propose",
      input: { title: "x", steps: [] },
      runId: "run-1",
    });

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "plan.propose", runId: "run-1", stepId: "step-2" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: "step-2",
    });
  });

  it("reads the open step from the authoritative live projection", async () => {
    const snapshot = {
      session: {
        id: "session-1",
        status: "running",
        activeRunId: "run-1",
        updatedAt: "2026-11-22T12:00:00.000Z",
      },
      run: null,
      cursor: 1,
      liveChunks: [
        {
          type: "step_started",
          step: {
            id: "step-previous",
            runId: "run-1",
            sessionId: "session-1",
            index: 1,
            status: "running",
          },
        },
        {
          type: "step_started",
          step: {
            id: "step-live",
            runId: "run-1",
            sessionId: "session-1",
            index: 2,
            status: "running",
          },
        },
      ],
      completedStepIds: ["step-previous"],
    };
    vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockResolvedValue(
      snapshot as never,
    );
    const listSteps = vi.spyOn(runtimeFacade, "listHistoryObjects");
    const { tool, execute } = stepTool("mode.switch");
    registryReturns(tool);

    const response = await post(appWith(), {
      sessionId: "session-1",
      toolName: "mode.switch",
      input: { mode: "chat" },
    });

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "mode.switch", runId: "run-1", stepId: "step-live" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: "step-live",
    });
    expect(listSteps).not.toHaveBeenCalled();
  });

  it("never borrows a live step from a run the projection already replaced", async () => {
    const snapshot = {
      session: {
        id: "session-1",
        status: "queued",
        activeRunId: "run-new",
        updatedAt: "2026-11-22T12:00:00.000Z",
      },
      run: { id: "run-new", sessionId: "session-1" },
      cursor: 2,
      liveChunks: [
        {
          type: "step_started",
          step: {
            id: "step-old",
            runId: "run-old",
            sessionId: "session-1",
            index: 1,
            status: "running",
          },
        },
      ],
      completedStepIds: [],
    };
    vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockResolvedValue(
      snapshot as never,
    );
    vi.spyOn(runtimeFacade, "listHistoryObjects").mockResolvedValue([]);
    const { tool, execute } = stepTool("mode.switch");
    registryReturns(tool);

    const response = await post(
      appWith({
        resolveSession: async (id) => ({
          id,
          readOnly: false,
          activeRunId: "run-new",
        }),
      }),
      { sessionId: "session-1", toolName: "mode.switch", input: { mode: "chat" } },
    );

    expect(events(await response.text())).toEqual([
      {
        type: "error",
        error: {
          code: "INVALID_REQUEST",
          message: "A mode switch requires an active run step.",
        },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-new",
      stepId: null,
    });
  });

  it("runs closeout.report on the callback's run before any step is visible", async () => {
    
    
    
    
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-1" })),
      listSteps: vi.fn(async () => []),
    };
    const { tool, execute } = stepTool("closeout.report");
    registryReturns(tool);

    const response = await post(appWith({ stepSource: source }), {
      sessionId: "session-1",
      toolName: "closeout.report",
      runId: "run-1",
      input: { recap: ["完成"], steps: [] },
    });

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "closeout.report", runId: "run-1", stepId: null },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: null,
    });
    expect(source.activeRun).not.toHaveBeenCalled();
    expect(source.listSteps).not.toHaveBeenCalled();
  });

  it("lets closeout.report report its own error when no run is named", async () => {
    const { tool, execute } = stepTool("closeout.report");
    registryReturns(tool);

    const response = await post(
      appWith({
        resolveSession: async (id) => ({ id, readOnly: false, activeRunId: null }),
      }),
      {
        sessionId: "session-1",
        toolName: "closeout.report",
        input: { recap: ["完成"], steps: [] },
      },
    );

    expect(events(await response.text())).toEqual([
      {
        type: "error",
        error: {
          code: "INVALID_REQUEST",
          message: "A closeout requires an active run.",
        },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: null,
      stepId: null,
    });
  });

  it("lets plan.propose report its own error when no step is active", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-1" })),
      listSteps: vi.fn(async () => [
        { id: "step-1", runId: "run-1", index: 0, status: "completed" },
        { id: "step-2", runId: "other-run", index: 1, status: "running" },
      ]),
    };
    const { tool, execute } = stepTool("plan.propose");
    registryReturns(tool);

    const response = await post(appWith({ stepSource: source }), {
      sessionId: "session-1",
      toolName: "plan.propose",
      input: { title: "x", steps: [] },
    });

    expect(events(await response.text())).toEqual([
      {
        type: "error",
        error: {
          code: "INVALID_REQUEST",
          message: "A plan requires an active run step.",
        },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: null,
    });
  });

  it("lets mode.switch report its own error when the session has no active run", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => null),
      listSteps: vi.fn(async () => [
        { id: "step-1", runId: "run-1", index: 0, status: "running" },
      ]),
    };
    const { tool, execute } = stepTool("mode.switch");
    registryReturns(tool);

    const response = await post(
      appWith({
        stepSource: source,
        resolveSession: async (id) => ({ id, readOnly: false, activeRunId: null }),
      }),
      { sessionId: "session-1", toolName: "mode.switch", input: { mode: "goal" } },
    );

    expect(events(await response.text())).toEqual([
      {
        type: "error",
        error: {
          code: "INVALID_REQUEST",
          message: "A mode switch requires an active run step.",
        },
      },
    ]);
    expect(source.listSteps).not.toHaveBeenCalled();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("spends no snapshot or step read on a tool that needs no step", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-1" })),
      listSteps: vi.fn(async () => []),
    };
    registryReturns(registered());

    const response = await post(appWith({ stepSource: source }));

    expect(events(await response.text())).toEqual([
      { type: "result", result: { items: [] } },
    ]);
    expect(source.activeRun).not.toHaveBeenCalled();
    expect(source.listSteps).not.toHaveBeenCalled();
  });

  it("uses a step the callback named without reading the session", async () => {
    const source: ToolExecuteStepSource = {
      activeRun: vi.fn(async () => ({ runId: "run-1" })),
      listSteps: vi.fn(async () => []),
    };
    const { tool, execute } = stepTool("plan.propose");
    registryReturns(tool);

    const response = await post(appWith({ stepSource: source }), {
      sessionId: "session-1",
      toolName: "plan.propose",
      stepId: "step-requested",
      input: { title: "x", steps: [] },
    });

    expect(events(await response.text())).toEqual([
      {
        type: "result",
        result: { id: "plan.propose", runId: "run-1", stepId: "step-requested" },
      },
    ]);
    expect(execute.mock.calls[0][0]).toMatchObject({
      runId: "run-1",
      stepId: "step-requested",
    });
    expect(source.activeRun).not.toHaveBeenCalled();
    expect(source.listSteps).not.toHaveBeenCalled();
  });
});
