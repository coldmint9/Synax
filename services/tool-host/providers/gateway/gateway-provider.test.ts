import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import {
  ToolHostError,
  type ToolCall,
  type ToolEvent,
  type ToolProviderContext,
} from "../../protocol.js";
import { ToolCatalog } from "../../manifest.js";
import {
  GATEWAY_TIMEOUT_MS_ENV,
  GATEWAY_TOKEN_ENV,
  GATEWAY_TOOLS_ENV,
  GATEWAY_URL_ENV,
  createGatewayProviderFromEnv,
} from "./gateway-config.js";
import { GATEWAY_TOOL_EXECUTE_PATH } from "./gateway-contracts.js";
import {
  createGatewayProvider,
  type GatewayProviderOptions,
  type GatewayToolDefinition,
} from "./gateway-provider.js";

interface RecordedRequest {
  method: string;
  url: string;
  headers: http.IncomingHttpHeaders;
  body: string;
}

type GatewayHandler = (
  request: RecordedRequest,
  response: http.ServerResponse,
) => void;

interface FakeGateway {
  baseUrl: string;
  requests: RecordedRequest[];
  readonly abortedResponses: number;
  close(): Promise<void>;
}

const gateways: FakeGateway[] = [];

async function startFakeGateway(handler: GatewayHandler): Promise<FakeGateway> {
  const requests: RecordedRequest[] = [];
  const sockets = new Set<Socket>();
  let abortedResponses = 0;
  const server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      const recorded: RecordedRequest = {
        method: request.method ?? "",
        url: request.url ?? "",
        headers: request.headers,
        body: Buffer.concat(chunks).toString("utf8"),
      };
      requests.push(recorded);
      response.on("close", () => {
        if (!response.writableEnded) abortedResponses += 1;
      });
      handler(recorded, response);
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const gateway: FakeGateway = {
    baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    requests,
    get abortedResponses() {
      return abortedResponses;
    },
    async close() {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
  gateways.push(gateway);
  return gateway;
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 2_000,
): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) {
      throw new Error("condition was not met before the timeout");
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
}

const TOOLS: GatewayToolDefinition[] = [
  { name: "memory.save", description: "Save a memory" },
  { name: "kanban.query", description: "Query the kanban", mutability: "read" },
];

function providerFor(
  gateway: FakeGateway,
  overrides: Partial<GatewayProviderOptions> = {},
): ReturnType<typeof createGatewayProvider> {
  return createGatewayProvider({
    baseUrl: gateway.baseUrl,
    token: "gateway-test-token",
    tools: TOOLS,
    timeoutMs: 2_000,
    ...overrides,
  });
}

interface TestCall {
  call: ToolCall;
  context: ToolProviderContext;
  controller: AbortController;
}

function callContext(
  options: {
    tool?: string;
    input?: unknown;
    readOnly?: boolean;
    deadlineMs?: number;
    idleTimeoutMs?: number;
  } = {},
): TestCall {
  const controller = new AbortController();
  const deadlineMs = options.deadlineMs ?? 2_000;
  const ids = {
    requestId: "req-1",
    sessionId: "session-1",
    runId: "run-1",
    callId: "call-1",
  };
  return {
    controller,
    call: {
      ...ids,
      tool: options.tool ?? "memory.save",
      input: options.input ?? { text: "hello" },
      metadata: {},
    },
    context: {
      ...ids,
      workspaceRoot: "/tmp/gateway-workspace",
      readOnly: options.readOnly === true,
      unrestricted: false,
      deadlineMs,
      deadline: Date.now() + deadlineMs,
      ...(options.idleTimeoutMs !== undefined
        ? { idleTimeoutMs: options.idleTimeoutMs }
        : {}),
      signal: controller.signal,
      metadata: {},
      progress: () => undefined,
      emitProgress: () => undefined,
    },
  };
}

async function collect(
  events: AsyncIterable<ToolEvent>,
): Promise<ToolEvent[]> {
  const collected: ToolEvent[] = [];
  for await (const event of events) collected.push(event);
  return collected;
}

async function rejection(
  events: AsyncIterable<ToolEvent>,
): Promise<unknown> {
  try {
    await collect(events);
  } catch (error) {
    return error;
  }
  throw new Error("expected the call to fail");
}

function ndjson(event: unknown): string {
  return `${JSON.stringify(event)}\n`;
}

afterEach(async () => {
  for (const gateway of gateways.splice(0)) await gateway.close();
});

describe("gateway provider manifest", () => {
  it("projects the allowlist into manifest entries with conservative defaults", () => {
    const provider = createGatewayProvider({
      baseUrl: "http://127.0.0.1:1",
      token: "token",
      tools: [
        { name: "memory.save" },
        {
          name: "kanban.query",
          description: "Query the kanban",
          inputSchema: { type: "object", properties: { board: { type: "string" } } },
          mutability: "read",
          category: "kanban",
        },
      ],
    });
    expect(provider.tools()).toEqual([
      {
        name: "memory.save",
        description: "Run memory.save through the local gateway.",
        inputSchema: { type: "object", additionalProperties: true },
        route: "rpc",
        category: "session",
        mutability: "write",
      },
      {
        name: "memory_save",
        description: "Run memory.save through the local gateway.",
        inputSchema: { type: "object", additionalProperties: true },
        route: "rpc",
        category: "session",
        mutability: "write",
      },
      {
        name: "kanban.query",
        description: "Query the kanban",
        inputSchema: {
          type: "object",
          properties: { board: { type: "string" } },
        },
        route: "rpc",
        category: "kanban",
        mutability: "read",
      },
      {
        name: "kanban_query",
        description: "Query the kanban",
        inputSchema: {
          type: "object",
          properties: { board: { type: "string" } },
        },
        route: "rpc",
        category: "kanban",
        mutability: "read",
      },
    ]);
  });

  it("rejects an empty allowlist and duplicate names", () => {
    expect(() =>
      createGatewayProvider({ baseUrl: "http://127.0.0.1:1", token: "t", tools: [] }),
    ).toThrow(/at least one configured tool/);
    expect(() =>
      createGatewayProvider({
        baseUrl: "http://127.0.0.1:1",
        token: "t",
        tools: [{ name: "memory.save" }, { name: "memory.save" }],
      }),
    ).toThrow(/duplicate gateway tool name/);
    expect(() =>
      createGatewayProvider({
        baseUrl: "http://127.0.0.1:1",
        token: "t",
        tools: [
          { name: "memory.save" },
          { name: "memory.store", modelName: "memory_save" },
        ],
      }),
    ).toThrow(/duplicate gateway tool name: memory_save/);
  });
});

describe("gateway provider execute", () => {
  it("posts the call and streams gateway progress before the result", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, {
        "content-type": "application/x-ndjson; charset=utf-8",
      });
      response.write(
        ndjson({ type: "progress", progress: { message: "loading" } }),
      );
      response.write(
        ndjson({ type: "progress", progress: { message: "saving", data: { rows: 2 } } }),
      );
      response.write(ndjson({ type: "result", result: { ok: true, id: "mem-1" } }));
      response.end();
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext({ input: { text: "hello" } });

    const events = await collect(provider.execute(call, context));

    expect(events).toEqual([
      { type: "progress", progress: { message: "loading" } },
      { type: "progress", progress: { message: "saving", data: { rows: 2 } } },
      { type: "result", result: { ok: true, id: "mem-1" }, isError: false },
    ]);
    expect(gateway.requests).toHaveLength(1);
    const request = gateway.requests[0]!;
    expect(request.method).toBe("POST");
    expect(request.url).toBe(GATEWAY_TOOL_EXECUTE_PATH);
    expect(request.headers.authorization).toBe("Bearer gateway-test-token");
    expect(request.headers.accept).toBe("application/x-ndjson");
    expect(JSON.parse(request.body)).toEqual({
      sessionId: "session-1",
      toolName: "memory.save",
      input: { text: "hello" },
      runId: "run-1",
      callId: "call-1",
    });
  });

  it("sends the dotted id when the engine calls the model-safe name", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "result", result: { saved: true } }));
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext({ tool: "memory_save" });

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      { type: "result", result: { saved: true }, isError: false },
    ]);
    expect(JSON.parse(gateway.requests[0]!.body)).toEqual({
      sessionId: "session-1",
      toolName: "memory.save",
      input: { text: "hello" },
      runId: "run-1",
      callId: "call-1",
    });
  });

  it("keeps the read-only gate on the model-safe name", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "result", result: { rows: 1 } }));
    });
    const provider = providerFor(gateway);

    const denied = callContext({ tool: "memory_save", readOnly: true });
    const refused = await collect(provider.execute(denied.call, denied.context));
    expect(refused[0]).toMatchObject({ type: "result", isError: true });
    expect(gateway.requests).toHaveLength(0);

    const allowed = callContext({ tool: "kanban_query", readOnly: true });
    await expect(collect(provider.execute(allowed.call, allowed.context))).resolves.toEqual([
      { type: "result", result: { rows: 1 }, isError: false },
    ]);
    expect(JSON.parse(gateway.requests[0]!.body).toolName).toBe("kanban.query");
  });

  it("forwards a streamed progress event while the result is still pending", async () => {
    let release: (() => void) | undefined;
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(ndjson({ type: "progress", progress: { message: "step 1" } }));
      void released.then(() => {
        response.write(ndjson({ type: "result", result: { ok: true } }));
        response.end();
      });
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();
    const iterator = provider.execute(call, context)[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "progress", progress: { message: "step 1" } },
    });
    release?.();
    await expect(iterator.next()).resolves.toEqual({
      done: false,
      value: { type: "result", result: { ok: true }, isError: false },
    });
  });

  it("returns a tool error as content", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        ndjson({ type: "result", result: { error: "disk full" }, isError: true }),
      );
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      { type: "result", result: { error: "disk full" }, isError: true },
    ]);
  });

  it("maps a gateway error line to a terminal error event", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        ndjson({
          type: "error",
          error: { code: "SESSION_NOT_FOUND", message: "no such session" },
        }),
      );
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      {
        type: "error",
        error: { code: "SESSION_NOT_FOUND", message: "no such session" },
      },
    ]);
  });

  it("downgrades an unknown gateway error code to TOOL_FAILED", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        ndjson({ type: "error", error: { code: "MADE_UP", message: "boom" } }),
      );
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      { type: "error", error: { code: "TOOL_FAILED", message: "boom" } },
    ]);
  });

  it("fails with UNAUTHORIZED when the gateway rejects the bearer token", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(401, { "content-type": "application/json" });
      response.end(
        JSON.stringify({
          error: { code: "UNAUTHORIZED", message: "invalid runtime token" },
        }),
      );
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ status: 401, code: "UNAUTHORIZED" });
    expect((error as ToolHostError).message).toContain("invalid runtime token");
  });

  it("times out an unresponsive gateway with DEADLINE_EXCEEDED", async () => {
    const gateway = await startFakeGateway(() => undefined);
    const provider = providerFor(gateway, { timeoutMs: 100 });
    const { call, context } = callContext({ deadlineMs: 5_000 });

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ status: 504, code: "DEADLINE_EXCEEDED" });
    expect(context.signal.aborted).toBe(false);
    await waitFor(() => gateway.abortedResponses > 0);
  });

  it(
    "passes the configured timeout on the production env path",
    async () => {
      const gateway = await startFakeGateway(() => undefined);
      const provider = createGatewayProviderFromEnv({
        [GATEWAY_URL_ENV]: gateway.baseUrl,
        [GATEWAY_TOKEN_ENV]: "gateway-test-token",
        [GATEWAY_TOOLS_ENV]: JSON.stringify(["memory.save"]),
        [GATEWAY_TIMEOUT_MS_ENV]: "100",
      });
      expect(provider).toBeDefined();
      const { call, context } = callContext({ deadlineMs: 10_000 });

      const error = await rejection(provider!.execute(call, context));

      expect(error).toBeInstanceOf(ToolHostError);
      expect(error).toMatchObject({ status: 504, code: "DEADLINE_EXCEEDED" });
      await waitFor(() => gateway.abortedResponses > 0);
    },
    3_000,
  );

  it("keeps a liveness-governed call alive while heartbeats arrive", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      let beats = 0;
      const timer = setInterval(() => {
        beats += 1;
        response.write(ndjson({ type: "heartbeat" }));
        if (beats === 5) {
          clearInterval(timer);
          response.end(ndjson({ type: "result", result: { ok: true } }));
        }
      }, 40);
    });
    
    const provider = providerFor(gateway, { timeoutMs: 50 });
    const { call, context } = callContext({ idleTimeoutMs: 120 });

    const events = await collect(provider.execute(call, context));

    
    
    expect(events.filter((event) => event.type !== "heartbeat")).toEqual([
      { type: "result", result: { ok: true }, isError: false },
    ]);
    expect(events.some((event) => event.type === "heartbeat")).toBe(true);
  });

  it("fails a liveness-governed call after the idle window of silence", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(ndjson({ type: "heartbeat" }));
    });
    const provider = providerFor(gateway, { timeoutMs: 5_000 });
    const { call, context } = callContext({ idleTimeoutMs: 100 });

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ status: 504, code: "DEADLINE_EXCEEDED" });
    expect((error as ToolHostError).message).toContain("made no progress");
    await waitFor(() => gateway.abortedResponses > 0);
  });

  it("stops the stream with the caller's abort reason", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(ndjson({ type: "progress", progress: { message: "working" } }));
    });
    const provider = providerFor(gateway);
    const { call, context, controller } = callContext();
    const iterator = provider.execute(call, context)[Symbol.asyncIterator]();

    await expect(iterator.next()).resolves.toMatchObject({
      value: { type: "progress", progress: { message: "working" } },
    });
    const reason = new ToolHostError(
      499,
      "REQUEST_ABORTED",
      "request req-1 was cancelled",
    );
    controller.abort(reason);

    await expect(iterator.next()).rejects.toBe(reason);
    await waitFor(() => gateway.abortedResponses > 0);
  });

  it("drops progress after the byte budget but still returns the result", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      for (let index = 0; index < 5; index += 1) {
        response.write(
          ndjson({ type: "progress", progress: { message: `step ${index}` } }),
        );
      }
      response.write(ndjson({ type: "result", result: { ok: true } }));
      response.end();
    });
    const provider = providerFor(gateway, { progressBudgetBytes: 10 });
    const { call, context } = callContext();

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      { type: "result", result: { ok: true }, isError: false },
    ]);
  });

  it("fails when an unterminated stream line exceeds the byte cap", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write("x".repeat(2_048));
    });
    const provider = providerFor(gateway, { maxLineBytes: 1_024 });
    const { call, context } = callContext();

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ code: "TOOL_FAILED" });
    expect((error as ToolHostError).message).toContain("exceeded 1024");
  });

  it("fails an overlength line that arrives complete with its newline", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(`${"x".repeat(2_048)}\n`);
    });
    const provider = providerFor(gateway, { maxLineBytes: 1_024 });
    const { call, context } = callContext();
    const iterator = provider.execute(call, context)[Symbol.asyncIterator]();

    await expect(iterator.next()).rejects.toMatchObject({
      code: "TOOL_FAILED",
      message: expect.stringContaining("exceeded 1024 bytes"),
    });
  });

  it("caps the line by UTF-8 bytes, not characters", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        ndjson({ type: "progress", progress: { message: "é".repeat(600) } }),
      );
    });
    const provider = providerFor(gateway, { maxLineBytes: 1_024 });
    const { call, context } = callContext();

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ code: "TOOL_FAILED" });
    expect((error as ToolHostError).message).toContain("exceeded 1024 bytes");
  });

  it("fails when the stream ends without a terminal event", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "progress", progress: { message: "only progress" } }));
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext();

    const error = await rejection(provider.execute(call, context));

    expect(error).toBeInstanceOf(ToolHostError);
    expect(error).toMatchObject({ code: "TOOL_FAILED" });
    expect((error as ToolHostError).message).toContain(
      "without a result or error event",
    );
  });

  it("refuses a write tool in a read-only session without calling the gateway", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "result", result: { ok: true } }));
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext({ readOnly: true });

    const events = await collect(provider.execute(call, context));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "result", isError: true });
    expect(gateway.requests).toHaveLength(0);
  });

  it("allows a read-only tool declared as read", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "result", result: { rows: 1 } }));
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext({ tool: "kanban.query", readOnly: true });

    await expect(collect(provider.execute(call, context))).resolves.toEqual([
      { type: "result", result: { rows: 1 }, isError: false },
    ]);
  });

  it("fails an unconfigured tool without calling the gateway", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(ndjson({ type: "result", result: { ok: true } }));
    });
    const provider = providerFor(gateway);
    const { call, context } = callContext({ tool: "other.tool" });

    const events = await collect(provider.execute(call, context));

    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: "result", isError: true });
    expect(gateway.requests).toHaveLength(0);
  });
});

describe("gateway provider in the host catalog", () => {
  it("is admitted for its allowlisted names and streams through the handle adapter", async () => {
    const gateway = await startFakeGateway((_request, response) => {
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.write(
        ndjson({ type: "progress", progress: { message: "working" } }),
      );
      response.end(ndjson({ type: "result", result: { ok: true } }));
    });
    const provider = providerFor(gateway);
    const catalog = new ToolCatalog([provider]);
    const scope = {
      sessionId: "session-1",
      workspaceRoot: "/tmp/gateway-workspace",
      readOnly: false,
      unrestricted: false,
      limits: { maxConcurrentCalls: 1, maxInputBytes: 1024, deadlineMs: 2_000 },
    };
    catalog.rememberSession({
      ...scope,
      allowedTools: ["memory.save", "not.owned"],
    });

    expect(catalog.manifest("session-1").map((entry) => entry.name)).toEqual([
      "memory.save",
    ]);

    await catalog.openSession(scope, ["memory.save"]);
    const adapted = catalog
      .sessionProviders()
      .find((candidate) => candidate.name === "memory.save");
    expect(adapted).toBeDefined();
    const handle = await adapted!.createSessionTool(scope);
    const progress: unknown[] = [];
    const { call, context } = callContext();
    try {
      const output = await handle.execute(call.input, {
        ...context,
        progress: (update) => progress.push(update),
        emitProgress: (update) => progress.push(update),
      });
      expect(progress).toEqual([{ message: "working" }]);
      expect(output).toEqual({ result: { ok: true }, isError: false });
    } finally {
      await handle.dispose?.();
    }
  });
});
