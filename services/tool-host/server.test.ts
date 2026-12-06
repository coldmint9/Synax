import http from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  TOOL_HOST_PROTOCOL,
  TOOL_HOST_TOKEN_ENV,
  type CancelResponse,
  type EnsureSessionResponse,
  type ExecuteStreamEvent,
  type HealthResponse,
  type ReleaseSessionResponse,
  type SessionToolProvider,
  type ToolCall,
  type ToolEvent,
  type ToolHostErrorResponse,
  type ToolHostSessionLimits,
  type ToolManifestEntry,
  type ToolManifestResponse,
  type ToolProvider,
  type ToolProviderContext,
  type ToolProviderSource,
  type ToolSessionScope,
} from "./protocol.js";
import {
  ToolHostConfigError,
  createToolHostServer,
  type ToolHostServer,
} from "./server.js";
import { createEchoProvider } from "./session-registry.js";

const TOKEN = "test-token";
const roots: string[] = [];
const servers: ToolHostServer[] = [];

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

interface RawResponse {
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}

function makeSocketPath(): string {
  const root = mkdtempSync(join(tmpdir(), "synax-tool-host-"));
  roots.push(root);
  return join(root, "tool-host.sock");
}

async function startServer(
  options: { providers?: ToolProviderSource[]; token?: string | null } = {},
): Promise<{ server: ToolHostServer; socketPath: string }> {
  const socketPath = makeSocketPath();
  const server = createToolHostServer({
    socketPath,
    token: options.token === null ? undefined : (options.token ?? TOKEN),
    providers: options.providers,
  });
  servers.push(server);
  await server.listen();
  return { server, socketPath };
}

function request(
  socketPath: string,
  path: string,
  body?: unknown,
  options: { token?: string | null; method?: string } = {},
): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const headers: http.OutgoingHttpHeaders = {};
    if (payload !== undefined) {
      headers["content-type"] = "application/json";
      headers["content-length"] = Buffer.byteLength(payload);
    }
    const token = options.token === undefined ? TOKEN : options.token;
    if (token !== null) headers.authorization = `Bearer ${token}`;
    const call = http.request(
      {
        socketPath,
        path,
        method: options.method ?? "POST",
        headers,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    call.on("error", reject);
    if (payload !== undefined) call.write(payload);
    call.end();
  });
}

function json<T>(response: RawResponse): T {
  return JSON.parse(response.body) as T;
}

function ndjson(response: RawResponse): ExecuteStreamEvent[] {
  return response.body
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => JSON.parse(line) as ExecuteStreamEvent);
}

function ensure(
  socketPath: string,
  sessionId: string,
  allowedTools: string[],
  options: {
    workspaceRoot?: string;
    limits?: ToolHostSessionLimits;
    readOnly?: boolean;
    unrestricted?: boolean;
  } = {},
): Promise<RawResponse> {
  return request(socketPath, "/v1/sessions/ensure", {
    sessionId,
    workspaceRoot: options.workspaceRoot ?? "/tmp/tool-host-workspace",
    allowedTools,
    ...(options.readOnly !== undefined ? { readOnly: options.readOnly } : {}),
    ...(options.unrestricted !== undefined
      ? { unrestricted: options.unrestricted }
      : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  });
}

let callCounter = 0;

function execute(
  socketPath: string,
  sessionId: string,
  tool: string,
  input: unknown,
  options: {
    requestId?: string;
    callId?: string;
    deadlineMs?: number;
    idleTimeoutMs?: number;
    context?: Record<string, unknown>;
  } = {},
): Promise<RawResponse> {
  callCounter += 1;
  return request(socketPath, "/v1/execute", {
    requestId: options.requestId ?? `req-${callCounter}`,
    sessionId,
    runId: "run-1",
    callId: options.callId ?? `call-${callCounter}`,
    tool,
    input,
    context: options.context ?? {},
    ...(options.deadlineMs !== undefined
      ? { deadlineMs: options.deadlineMs }
      : {}),
    ...(options.idleTimeoutMs !== undefined
      ? { idleTimeoutMs: options.idleTimeoutMs }
      : {}),
  });
}

async function waitForNoInFlight(
  socketPath: string,
  timeoutMs = 5_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await request(socketPath, "/v1/health");
    if (json<HealthResponse>(response).inFlight === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("tool host still reports an in-flight call");
}

async function waitForInFlight(
  socketPath: string,
  count: number,
): Promise<void> {
  const deadline = Date.now() + 5_000;
  while (Date.now() < deadline) {
    const response = await request(socketPath, "/v1/health");
    if (json<HealthResponse>(response).inFlight >= count) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`tool host never reported ${count} in-flight calls`);
}


function trackedProvider(
  state: { runs: number; settled: number; disposedWhileRunning?: boolean },
  options: { ms: number; ignoreAbort?: boolean },
): SessionToolProvider {
  return {
    name: "test.tracked",
    description: "Counts executions and can ignore cancellation.",
    inputSchema: { type: "object" },
    createSessionTool() {
      return {
        execute(_input: unknown, context: ToolProviderContext) {
          state.runs += 1;
          return new Promise((resolve, reject) => {
            let done = false;
            const settle = (): void => {
              done = true;
              state.settled += 1;
            };
            const timer = setTimeout(() => {
              settle();
              resolve({ result: { run: state.runs } });
            }, options.ms);
            if (options.ignoreAbort) return;
            context.signal.addEventListener(
              "abort",
              () => {
                clearTimeout(timer);
                if (done) return;
                settle();
                reject(context.signal.reason);
              },
              { once: true },
            );
          });
        },
        dispose() {
          if (state.settled < state.runs) state.disposedWhileRunning = true;
        },
      };
    },
  };
}

function waitProvider(onDispose?: () => void): SessionToolProvider {
  return {
    name: "test.wait",
    description: "Waits, reports progress, and honors cancellation.",
    inputSchema: {
      type: "object",
      properties: { ms: { type: "number" } },
      required: ["ms"],
      additionalProperties: false,
    },
    createSessionTool() {
      return {
        execute(input, context: ToolProviderContext) {
          const raw =
            input !== null && typeof input === "object" && "ms" in input
              ? (input as { ms?: unknown }).ms
              : undefined;
          const ms = typeof raw === "number" ? raw : 0;
          context.progress({ message: `waiting ${ms}ms` });
          return new Promise((resolve, reject) => {
            const onAbort = (): void => {
              clearTimeout(timer);
              reject(context.signal.reason);
            };
            const timer = setTimeout(() => {
              context.signal.removeEventListener("abort", onAbort);
              resolve({ result: { waitedMs: ms } });
            }, ms);
            if (context.signal.aborted) {
              onAbort();
              return;
            }
            context.signal.addEventListener("abort", onAbort, { once: true });
          });
        },
        dispose() {
          onDispose?.();
        },
      };
    },
  };
}

describe("tool host health and auth", () => {
  it("reports the protocol, pid, tools and live counts", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/health");
    expect(response.status).toBe(200);
    const body = json<HealthResponse>(response);
    expect(body).toMatchObject({
      ok: true,
      protocol: TOOL_HOST_PROTOCOL,
      tools: ["echo"],
      sessions: 0,
      inFlight: 0,
    });
    expect(typeof body.pid).toBe("number");
    expect(body.uptimeMs).toBeGreaterThanOrEqual(0);
  });

  it("rejects a missing or wrong token without creating a session", async () => {
    const { socketPath } = await startServer();
    const missing = await request(
      socketPath,
      "/v1/sessions/ensure",
      { sessionId: "s-a", workspaceRoot: "/tmp/ws", allowedTools: ["echo"] },
      { token: null },
    );
    expect(missing.status).toBe(401);
    expect(missing.headers["www-authenticate"]).toContain("Bearer");
    expect(json<ToolHostErrorResponse>(missing).error.code).toBe(
      "UNAUTHORIZED",
    );

    const wrong = await request(socketPath, "/v1/health", undefined, {
      token: "not-the-token",
    });
    expect(wrong.status).toBe(401);

    const health = await request(socketPath, "/v1/health");
    expect(json<HealthResponse>(health).sessions).toBe(0);
  });

  it("reads the token from SYNAX_TOOL_HOST_TOKEN", async () => {
    const previous = process.env[TOOL_HOST_TOKEN_ENV];
    process.env[TOOL_HOST_TOKEN_ENV] = "env-token";
    try {
      const { socketPath } = await startServer({ token: null });
      const accepted = await request(socketPath, "/v1/health", undefined, {
        token: "env-token",
      });
      expect(accepted.status).toBe(200);
      const rejected = await request(socketPath, "/v1/health", undefined, {
        token: TOKEN,
      });
      expect(rejected.status).toBe(401);
    } finally {
      if (previous === undefined) delete process.env[TOOL_HOST_TOKEN_ENV];
      else process.env[TOOL_HOST_TOKEN_ENV] = previous;
    }
  });

  it("refuses to start without a token", () => {
    const previous = process.env[TOOL_HOST_TOKEN_ENV];
    delete process.env[TOOL_HOST_TOKEN_ENV];
    try {
      expect(() =>
        createToolHostServer({ socketPath: makeSocketPath() }),
      ).toThrow(ToolHostConfigError);
    } finally {
      if (previous !== undefined) process.env[TOOL_HOST_TOKEN_ENV] = previous;
    }
  });

  it("requires an absolute, caller-supplied socket path", () => {
    expect(() => createToolHostServer({ socketPath: "", token: TOKEN })).toThrow(
      ToolHostConfigError,
    );
    expect(() =>
      createToolHostServer({ socketPath: "relative.sock", token: TOKEN }),
    ).toThrow(ToolHostConfigError);
  });
});

describe("sessions/ensure", () => {
  it("creates a session scope with resolved limits", async () => {
    const { socketPath } = await startServer();
    const response = await ensure(socketPath, "s-1", ["echo", "echo"], {
      limits: { deadlineMs: 1_000 },
    });
    expect(response.status).toBe(200);
    expect(json<EnsureSessionResponse>(response)).toEqual({
      ok: true,
      created: true,
      session: {
        sessionId: "s-1",
        workspaceRoot: "/tmp/tool-host-workspace",
        allowedTools: ["echo"],
        readOnly: false,
        unrestricted: false,
        limits: {
          maxConcurrentCalls: 4,
          maxInputBytes: 8 * 1024 * 1024,
          deadlineMs: 1_000,
        },
      },
    });
  });

  it("is idempotent for an unchanged scope", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-1", ["echo"]);
    const again = await ensure(socketPath, "s-1", ["echo"]);
    expect(again.status).toBe(200);
    expect(json<EnsureSessionResponse>(again).created).toBe(false);
  });

  it("drops a tool name this host does not serve instead of failing", async () => {
    const { socketPath } = await startServer();
    
    const response = await ensure(socketPath, "s-1", [
      "echo",
      "browser.click",
    ]);
    expect(response.status).toBe(200);
    expect(json<EnsureSessionResponse>(response).session.allowedTools).toEqual([
      "echo",
    ]);
  });

  it("records the session access mode from ensure", async () => {
    const { socketPath } = await startServer();
    const response = await ensure(socketPath, "s-1", ["echo"], {
      readOnly: true,
    });
    expect(response.status).toBe(200);
    expect(json<EnsureSessionResponse>(response).session.readOnly).toBe(true);
  });

  it("records the unrestricted tier from ensure", async () => {
    const { socketPath } = await startServer();
    const response = await ensure(socketPath, "s-1", ["echo"], {
      unrestricted: true,
    });
    expect(response.status).toBe(200);
    expect(json<EnsureSessionResponse>(response).session.unrestricted).toBe(true);
  });

  it("rejects a relative workspace root", async () => {
    const { socketPath } = await startServer();
    const response = await ensure(socketPath, "s-1", ["echo"], {
      workspaceRoot: "relative/workspace",
    });
    expect(response.status).toBe(400);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "INVALID_REQUEST",
    );
  });
});

describe("/v1/execute", () => {
  it("streams one final result line for echo", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-echo", ["echo"]);
    const response = await execute(socketPath, "s-echo", "echo", {
      hello: "world",
    });
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/x-ndjson");
    const events = ndjson(response);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "result",
      ok: true,
      result: { input: { hello: "world" } },
      isError: false,
    });
  });

  it("rejects a tool outside the session allowlist", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-empty", []);
    const response = await execute(socketPath, "s-empty", "echo", {});
    expect(response.status).toBe(403);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "TOOL_NOT_ALLOWED",
    );
  });

  it("rejects a call for a session that was never ensured", async () => {
    const { socketPath } = await startServer();
    const response = await execute(socketPath, "s-missing", "echo", {});
    expect(response.status).toBe(404);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "SESSION_NOT_FOUND",
    );
  });

  it("rejects a workspace root borrowed from another session", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-a", ["echo"], { workspaceRoot: "/tmp/ws-a" });
    const response = await execute(socketPath, "s-a", "echo", {}, {
      context: { workspaceRoot: "/tmp/ws-b" },
    });
    expect(response.status).toBe(400);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "WORKSPACE_MISMATCH",
    );
  });

  it("emits progress before the result", async () => {
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), waitProvider()],
    });
    await ensure(socketPath, "s-1", ["test.wait"]);
    const events = ndjson(
      await execute(socketPath, "s-1", "test.wait", { ms: 5 }),
    );
    expect(events.map((event) => event.type)).toEqual(["progress", "result"]);
    expect(events.at(-1)).toMatchObject({
      type: "result",
      ok: true,
      result: { waitedMs: 5 },
    });
  });

  it("rejects a duplicate in-flight requestId", async () => {
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), waitProvider()],
    });
    await ensure(socketPath, "s-1", ["test.wait"]);
    const first = execute(
      socketPath,
      "s-1",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-dup" },
    );
    await waitForInFlight(socketPath, 1);
    const duplicate = await execute(
      socketPath,
      "s-1",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-dup" },
    );
    expect(duplicate.status).toBe(409);
    expect(json<ToolHostErrorResponse>(duplicate).error.code).toBe(
      "REQUEST_IN_PROGRESS",
    );
    await request(socketPath, "/v1/cancel", { requestId: "req-dup" });
    expect(ndjson(await first).at(-1)).toMatchObject({
      type: "error",
      requestId: "req-dup",
      error: { code: "REQUEST_ABORTED" },
    });
  });

  it("enforces the per-session concurrency limit", async () => {
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), waitProvider()],
    });
    await ensure(socketPath, "s-1", ["test.wait"], {
      limits: { maxConcurrentCalls: 1 },
    });
    const first = execute(
      socketPath,
      "s-1",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-limit-1" },
    );
    await waitForInFlight(socketPath, 1);
    const second = await execute(
      socketPath,
      "s-1",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-limit-2" },
    );
    expect(second.status).toBe(429);
    expect(json<ToolHostErrorResponse>(second).error.code).toBe(
      "SESSION_LIMIT_EXCEEDED",
    );
    await request(socketPath, "/v1/cancel", { requestId: "req-limit-1" });
    await first;
  });

  it("keeps allowlists and workspaces session-scoped", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-a", ["echo"], { workspaceRoot: "/tmp/ws-a" });
    await ensure(socketPath, "s-b", [], { workspaceRoot: "/tmp/ws-b" });

    const a = await execute(socketPath, "s-a", "echo", { session: "a" });
    expect(ndjson(a).at(-1)).toMatchObject({
      type: "result",
      result: { input: { session: "a" } },
    });

    const b = await execute(socketPath, "s-b", "echo", { session: "b" });
    expect(b.status).toBe(403);

    const mismatch = await execute(socketPath, "s-a", "echo", {}, {
      context: { workspaceRoot: "/tmp/ws-b" },
    });
    expect(mismatch.status).toBe(400);
  });
});

describe("cancel and deadlines", () => {
  it("cancels only the named call in its own session", async () => {
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), waitProvider()],
    });
    await ensure(socketPath, "s-a", ["test.wait"]);
    await ensure(socketPath, "s-b", ["test.wait"]);
    const a = execute(
      socketPath,
      "s-a",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-a" },
    );
    const b = execute(
      socketPath,
      "s-b",
      "test.wait",
      { ms: 300 },
      { requestId: "req-b" },
    );
    await waitForInFlight(socketPath, 2);

    const cancelled = await request(socketPath, "/v1/cancel", {
      requestId: "req-a",
    });
    expect(json<CancelResponse>(cancelled)).toEqual({
      ok: true,
      requestId: "req-a",
      cancelled: true,
    });

    expect(ndjson(await a).at(-1)).toMatchObject({
      type: "error",
      requestId: "req-a",
      error: { code: "REQUEST_ABORTED" },
    });
    expect(ndjson(await b).at(-1)).toMatchObject({
      type: "result",
      requestId: "req-b",
      result: { waitedMs: 300 },
    });
    expect(
      json<HealthResponse>(await request(socketPath, "/v1/health")).inFlight,
    ).toBe(0);
  });

  it("reports an unknown request id as not cancelled", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/cancel", {
      requestId: "missing",
    });
    expect(json<CancelResponse>(response)).toEqual({
      ok: true,
      requestId: "missing",
      cancelled: false,
    });
  });

  it("turns an expired deadline into a DEADLINE_EXCEEDED error line", async () => {
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), waitProvider()],
    });
    await ensure(socketPath, "s-1", ["test.wait"], {
      limits: { deadlineMs: 30 },
    });
    const response = await execute(socketPath, "s-1", "test.wait", {
      ms: 5_000,
    });
    expect(ndjson(response).at(-1)).toMatchObject({
      type: "error",
      error: { code: "DEADLINE_EXCEEDED" },
    });
    expect(
      json<HealthResponse>(await request(socketPath, "/v1/health")).inFlight,
    ).toBe(0);
  });
});

describe("call idempotency", () => {
  it("replays a completed call instead of executing it again", async () => {
    const state = { runs: 0, settled: 0 };
    const { socketPath } = await startServer({
      providers: [trackedProvider(state, { ms: 5 })],
    });
    await ensure(socketPath, "s-1", ["test.tracked"]);

    const first = await execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-first",
      callId: "call-fixed",
    });
    expect(ndjson(first).at(-1)).toMatchObject({
      type: "result",
      result: { run: 1 },
    });

    
    const retry = await execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-retry",
      callId: "call-fixed",
    });
    expect(ndjson(retry).at(-1)).toMatchObject({
      type: "result",
      requestId: "req-retry",
      result: { run: 1 },
    });
    expect(state.runs).toBe(1);
  });

  it("rejects a retried callId while the first call is still running", async () => {
    const state = { runs: 0, settled: 0 };
    const { socketPath } = await startServer({
      providers: [trackedProvider(state, { ms: 5_000 })],
    });
    await ensure(socketPath, "s-1", ["test.tracked"]);

    const first = execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-live",
      callId: "call-live",
    });
    await waitForInFlight(socketPath, 1);

    const retry = await execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-live-retry",
      callId: "call-live",
    });
    expect(retry.status).toBe(409);
    expect(json<ToolHostErrorResponse>(retry).error.code).toBe(
      "REQUEST_IN_PROGRESS",
    );

    await request(socketPath, "/v1/cancel", { requestId: "req-live" });
    await first;
  });

  it("keeps a cancelled call in flight until its provider settles", async () => {
    const state = { runs: 0, settled: 0 };
    const { socketPath } = await startServer({
      providers: [trackedProvider(state, { ms: 120, ignoreAbort: true })],
    });
    await ensure(socketPath, "s-1", ["test.tracked"]);

    const call = execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-slow",
      callId: "call-slow",
    });
    await waitForInFlight(socketPath, 1);
    await request(socketPath, "/v1/cancel", { requestId: "req-slow" });
    expect(ndjson(await call).at(-1)).toMatchObject({
      type: "error",
      error: { code: "REQUEST_ABORTED" },
    });

    
    expect(
      json<HealthResponse>(await request(socketPath, "/v1/health")).inFlight,
    ).toBe(1);
    const retry = await execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-slow-retry",
      callId: "call-slow",
    });
    expect(retry.status).toBe(409);

    await waitForNoInFlight(socketPath);
    expect(state.runs).toBe(1);
    
    const replayed = await execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-slow-retry-2",
      callId: "call-slow",
    });
    expect(ndjson(replayed).at(-1)).toMatchObject({
      type: "result",
      result: { run: 1 },
    });
    expect(state.runs).toBe(1);
  });
});

describe("/v1/sessions/release", () => {
  it("drops one session and leaves the others usable", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-a", ["echo"]);
    await ensure(socketPath, "s-b", ["echo"]);

    const released = await request(socketPath, "/v1/sessions/release", {
      sessionId: "s-a",
    });
    expect(json<ReleaseSessionResponse>(released)).toEqual({
      ok: true,
      sessionId: "s-a",
      released: true,
      cancelled: [],
    });

    const gone = await execute(socketPath, "s-a", "echo", {});
    expect(gone.status).toBe(404);

    const stillThere = await execute(socketPath, "s-b", "echo", { value: 1 });
    expect(ndjson(stillThere).at(-1)).toMatchObject({
      type: "result",
      result: { input: { value: 1 } },
    });

    const again = await request(socketPath, "/v1/sessions/release", {
      sessionId: "s-a",
    });
    expect(json<ReleaseSessionResponse>(again)).toEqual({
      ok: true,
      sessionId: "s-a",
      released: false,
      cancelled: [],
    });
  });

  it("waits for a provider that ignores its abort before disposing handles", async () => {
    const state: {
      runs: number;
      settled: number;
      disposedWhileRunning?: boolean;
    } = { runs: 0, settled: 0 };
    const { socketPath } = await startServer({
      providers: [trackedProvider(state, { ms: 80, ignoreAbort: true })],
    });
    await ensure(socketPath, "s-1", ["test.tracked"]);
    const pending = execute(socketPath, "s-1", "test.tracked", {}, {
      requestId: "req-release-slow",
    });
    await waitForInFlight(socketPath, 1);

    const released = await request(socketPath, "/v1/sessions/release", {
      sessionId: "s-1",
    });
    expect(json<ReleaseSessionResponse>(released)).toMatchObject({
      ok: true,
      sessionId: "s-1",
      released: true,
      cancelled: ["req-release-slow"],
    });
    
    expect(state.settled).toBe(1);
    expect(state.disposedWhileRunning).toBeUndefined();
    await pending;
  });

  it("aborts in-flight calls and disposes session handles", async () => {
    let disposed = 0;
    const { socketPath } = await startServer({
      providers: [
        createEchoProvider(),
        waitProvider(() => {
          disposed += 1;
        }),
      ],
    });
    await ensure(socketPath, "s-1", ["test.wait"]);
    const pending = execute(
      socketPath,
      "s-1",
      "test.wait",
      { ms: 5_000 },
      { requestId: "req-release" },
    );
    await waitForInFlight(socketPath, 1);

    const released = await request(socketPath, "/v1/sessions/release", {
      sessionId: "s-1",
    });
    expect(json<ReleaseSessionResponse>(released)).toEqual({
      ok: true,
      sessionId: "s-1",
      released: true,
      cancelled: ["req-release"],
    });
    expect(ndjson(await pending).at(-1)).toMatchObject({
      type: "error",
      requestId: "req-release",
      error: { code: "SESSION_RELEASED" },
    });
    expect(disposed).toBe(1);
  });
});

describe("transport routing", () => {
  it("answers a non-POST verb with 405", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/health", undefined, {
      method: "GET",
    });
    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe("POST");
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "METHOD_NOT_ALLOWED",
    );
  });

  it("returns 404 for an unknown endpoint", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/unknown", {});
    expect(response.status).toBe(404);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe("NOT_FOUND");
  });

  it("returns 400 when a required body is missing", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/sessions/ensure");
    expect(response.status).toBe(400);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "INVALID_REQUEST",
    );
  });
});

interface StreamingState {
  opened: ToolSessionScope[];
  closed: string[];
  finished: number;
}


function streamingProvider(state: StreamingState): ToolProvider {
  return {
    name: "fixture",
    openSession(scope) {
      state.opened.push(scope);
    },
    closeSession(sessionId) {
      state.closed.push(sessionId);
    },
    tools() {
      return [
        {
          name: "fixture.report",
          description: "Reports progress.",
          inputSchema: { type: "object", additionalProperties: true },
          route: "rpc",
          category: "test",
          mutability: "read",
        },
        {
          name: "fixture.write",
          description: "Declared as writing.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "write",
        },
        {
          name: "fixture.forever",
          description: "Yields progress until the transport stops it.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "task",
        },
        {
          name: "fixture.lazy",
          description: "One heartbeat, then a long silence.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "task",
        },
        {
          name: "fixture.fail",
          description: "Fails with a protocol error.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "read",
        },
      ];
    },
    async *execute(
      call: ToolCall,
      context: ToolProviderContext,
    ): AsyncGenerator<ToolEvent> {
      if (call.tool === "fixture.report") {
        context.emitProgress({ message: "half" });
        yield { type: "progress", progress: { message: "done" } };
        yield {
          type: "result",
          result: {
            input: call.input,
            sessionId: context.sessionId,
            workspaceRoot: context.workspaceRoot,
            readOnly: context.readOnly,
            deadlineInFuture: context.deadline > Date.now(),
          },
        };
        
        yield { type: "progress", progress: { message: "after-result" } };
        return;
      }
      if (call.tool === "fixture.lazy") {
        yield { type: "heartbeat" };
        await new Promise((resolve) => setTimeout(resolve, 150));
        yield { type: "result", result: { late: true } };
        return;
      }
      if (call.tool === "fixture.fail") {
        yield {
          type: "error",
          error: { code: "TOOL_FAILED", message: "boom" },
        };
        return;
      }
      
      try {
        for (let tick = 1; ; tick += 1) {
          yield { type: "progress", progress: { message: `tick ${tick}` } };
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
      } finally {
        state.finished += 1;
      }
    },
  };
}

function manifest(
  socketPath: string,
  sessionId: string,
  options: { token?: string | null } = {},
): Promise<RawResponse> {
  return request(
    socketPath,
    `/v1/manifest?sessionId=${encodeURIComponent(sessionId)}`,
    undefined,
    { method: "GET", ...options },
  );
}

function newStreamingState(): StreamingState {
  return { opened: [], closed: [], finished: 0 };
}

describe("GET /v1/manifest", () => {
  it("returns the allowlist intersected with the provider catalog", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), streamingProvider(state)],
    });
    await ensure(socketPath, "s-manifest", [
      "fixture.report",
      "echo",
      "fixture.write",
    ]);
    const response = await manifest(socketPath, "s-manifest");
    expect(response.status).toBe(200);
    expect(response.headers["content-type"]).toContain("application/json");
    const body = json<ToolManifestResponse>(response);
    expect(body).toEqual({
      ok: true,
      sessionId: "s-manifest",
      tools: [
        {
          name: "fixture.report",
          description: "Reports progress.",
          inputSchema: { type: "object", additionalProperties: true },
          route: "rpc",
          category: "test",
          mutability: "read",
        },
        {
          name: "echo",
          description: "Returns its input.",
          inputSchema: { type: "object", additionalProperties: true },
          route: "rpc",
          mutability: "read",
        },
        {
          name: "fixture.write",
          description: "Declared as writing.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "write",
        },
      ],
    });
    
    expect(Object.hasOwn(body.tools[2], "category")).toBe(false);
  });

  it("keeps each session's manifest to its own allowlist", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-a", ["fixture.report"]);
    await ensure(socketPath, "s-b", ["fixture.write"]);

    const a = json<ToolManifestResponse>(await manifest(socketPath, "s-a"));
    const b = json<ToolManifestResponse>(await manifest(socketPath, "s-b"));
    expect(a.tools.map((tool) => tool.name)).toEqual(["fixture.report"]);
    expect(b.tools.map((tool) => tool.name)).toEqual(["fixture.write"]);
  });

  it("describes a legacy provider conservatively", async () => {
    const { socketPath } = await startServer({
      providers: [waitProvider()],
    });
    await ensure(socketPath, "s-legacy", ["test.wait"]);
    const body = json<ToolManifestResponse>(
      await manifest(socketPath, "s-legacy"),
    );
    expect(body.tools).toHaveLength(1);
    expect(body.tools[0]).toMatchObject({
      name: "test.wait",
      route: "rpc",
      mutability: "write",
    });
  });

  it("rejects an unknown session", async () => {
    const { socketPath } = await startServer();
    const response = await manifest(socketPath, "s-missing");
    expect(response.status).toBe(404);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "SESSION_NOT_FOUND",
    );
  });

  it("requires the sessionId query parameter", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/manifest", undefined, {
      method: "GET",
    });
    expect(response.status).toBe(400);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "INVALID_REQUEST",
    );
  });

  it("requires the bearer token", async () => {
    const { socketPath } = await startServer();
    await ensure(socketPath, "s-manifest", ["echo"]);
    const response = await manifest(socketPath, "s-manifest", { token: null });
    expect(response.status).toBe(401);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "UNAUTHORIZED",
    );
  });

  it("answers a POST with 405 and an Allow header", async () => {
    const { socketPath } = await startServer();
    const response = await request(socketPath, "/v1/manifest", {}, {
      method: "POST",
    });
    expect(response.status).toBe(405);
    expect(response.headers.allow).toBe("GET");
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "METHOD_NOT_ALLOWED",
    );
  });

  it("opens provider resources once per session and closes them on release", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    
    await ensure(socketPath, "s-life", ["fixture.report", "fixture.write"]);
    expect(state.opened.map((scope) => scope.sessionId)).toEqual(["s-life"]);
    expect(state.opened[0].workspaceRoot).toBe("/tmp/tool-host-workspace");

    
    await ensure(socketPath, "s-life", ["fixture.report", "fixture.write"]);
    expect(state.opened).toHaveLength(1);

    
    
    await ensure(socketPath, "s-life", ["fixture.write"]);
    expect(state.closed).toEqual([]);
    expect(state.opened).toHaveLength(1);

    
    await ensure(socketPath, "s-life", ["fixture.write"], {
      workspaceRoot: "/tmp/tool-host-other-workspace",
    });
    expect(state.closed).toEqual(["s-life"]);
    expect(state.opened).toHaveLength(2);
    expect(state.opened[1].workspaceRoot).toBe(
      "/tmp/tool-host-other-workspace",
    );

    const released = await request(socketPath, "/v1/sessions/release", {
      sessionId: "s-life",
    });
    expect(json<ReleaseSessionResponse>(released).released).toBe(true);
    expect(state.closed).toEqual(["s-life", "s-life"]);
  });

  it("fails ensure when a provider cannot open its session", async () => {
    const failing: ToolProvider = {
      name: "failing",
      tools: () => [
        {
          name: "failing.run",
          description: "Never opens.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "read",
        },
      ],
      async *execute(): AsyncGenerator<ToolEvent> {},
      openSession() {
        throw new Error("no browser");
      },
    };
    const { socketPath } = await startServer({ providers: [failing] });
    const response = await ensure(socketPath, "s-open-fail", ["failing.run"]);
    expect(response.status).toBe(500);
    expect(json<ToolHostErrorResponse>(response).error.code).toBe(
      "SESSION_SETUP_FAILED",
    );
    
    expect((await manifest(socketPath, "s-open-fail")).status).toBe(404);
  });

  it("reports a provider close failure without resurrecting the session", async () => {
    const state = newStreamingState();
    const provider: ToolProvider = {
      ...streamingProvider(state),
      closeSession() {
        throw new Error("close boom");
      },
    };
    const { socketPath } = await startServer({ providers: [provider] });
    await ensure(socketPath, "s-close-fail", ["fixture.report"]);
    const released = json<ReleaseSessionResponse>(
      await request(socketPath, "/v1/sessions/release", {
        sessionId: "s-close-fail",
      }),
    );
    expect(released).toMatchObject({
      ok: true,
      sessionId: "s-close-fail",
      released: true,
      errors: ["close boom"],
    });
    expect((await manifest(socketPath, "s-close-fail")).status).toBe(404);
  });
});

describe("streaming provider execution", () => {
  it("forwards progress and the terminal result as NDJSON", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-run", ["fixture.report"]);
    const events = ndjson(
      await execute(socketPath, "s-run", "fixture.report", { x: 1 }),
    );
    expect(events.map((event) => event.type)).toEqual([
      "progress",
      "progress",
      "result",
    ]);
    expect(events[0]).toMatchObject({
      type: "progress",
      requestId: expect.any(String),
      progress: { message: "half" },
    });
    expect(events[1]).toMatchObject({
      type: "progress",
      progress: { message: "done" },
    });
    expect(events.at(-1)).toMatchObject({
      type: "result",
      ok: true,
      isError: false,
      result: {
        input: { x: 1 },
        sessionId: "s-run",
        workspaceRoot: "/tmp/tool-host-workspace",
        readOnly: false,
        deadlineInFuture: true,
      },
    });
    
    expect(events.filter((event) => event.type === "result")).toHaveLength(1);
  });

  it("turns a provider error event into the terminal error line", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-fail", ["fixture.fail"]);
    const events = ndjson(
      await execute(socketPath, "s-fail", "fixture.fail", {}),
    );
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "error",
      ok: false,
      error: { code: "TOOL_FAILED", message: "boom" },
    });
  });

  it("stops a provider that ignores cancellation and reports REQUEST_ABORTED", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-cancel", ["fixture.forever"]);
    const pending = execute(socketPath, "s-cancel", "fixture.forever", {}, {
      requestId: "req-stream-cancel",
    });
    await waitForInFlight(socketPath, 1);
    const cancelled = await request(socketPath, "/v1/cancel", {
      requestId: "req-stream-cancel",
    });
    expect(json<CancelResponse>(cancelled).cancelled).toBe(true);

    const events = ndjson(await pending);
    expect(events.at(-1)).toMatchObject({
      type: "error",
      requestId: "req-stream-cancel",
      error: { code: "REQUEST_ABORTED" },
    });
    expect(events.filter((event) => event.type === "result")).toHaveLength(0);
    await waitForNoInFlight(socketPath);
    
    expect(state.finished).toBe(1);
  });

  it("enforces the deadline even when the provider keeps yielding", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-deadline", ["fixture.forever"], {
      limits: { deadlineMs: 40 },
    });
    const events = ndjson(
      await execute(socketPath, "s-deadline", "fixture.forever", {}),
    );
    expect(events.at(-1)).toMatchObject({
      type: "error",
      error: { code: "DEADLINE_EXCEEDED" },
    });
    await waitForNoInFlight(socketPath);
    expect(state.finished).toBe(1);
  });

  it("keeps a liveness-governed call alive while it reports progress", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-live", ["fixture.forever"]);
    const pending = execute(socketPath, "s-live", "fixture.forever", {}, {
      requestId: "req-live",
      idleTimeoutMs: 40,
    });
    await waitForInFlight(socketPath, 1);
    
    await new Promise((resolve) => setTimeout(resolve, 160));
    await request(socketPath, "/v1/cancel", { requestId: "req-live" });

    const events = ndjson(await pending);
    expect(events.at(-1)).toMatchObject({
      type: "error",
      requestId: "req-live",
      error: { code: "REQUEST_ABORTED" },
    });
  });

  it("fails a liveness-governed call after the idle window of silence", async () => {
    const state = newStreamingState();
    const { socketPath } = await startServer({
      providers: [streamingProvider(state)],
    });
    await ensure(socketPath, "s-idle", ["fixture.lazy"], {
      limits: { deadlineMs: 60_000 },
    });

    const events = ndjson(
      await execute(socketPath, "s-idle", "fixture.lazy", {}, {
        idleTimeoutMs: 40,
      }),
    );

    expect(events.at(-1)).toMatchObject({
      type: "error",
      error: { code: "DEADLINE_EXCEEDED" },
    });
    expect((events.at(-1) as { error: { message: string } }).error.message).toContain(
      "made no progress",
    );
  });

  it("refuses two providers that claim the same tool", () => {
    expect(() =>
      createToolHostServer({
        socketPath: makeSocketPath(),
        token: TOKEN,
        providers: [
          streamingProvider(newStreamingState()),
          streamingProvider(newStreamingState()),
        ],
      }),
    ).toThrow(/duplicate tool name/);
  });
});


function dynamicProvider(opened: string[] = []): ToolProvider {
  return {
    name: "dynamic",
    tools(): readonly ToolManifestEntry[] {
      return [];
    },
    canServe(name: string): boolean {
      return name.startsWith("dyn.");
    },
    sessionTools(sessionId: string): readonly ToolManifestEntry[] {
      if (!opened.includes(sessionId)) return [];
      return [
        {
          name: "dyn.tool",
          description: "Discovered after the session connected.",
          inputSchema: { type: "object" },
          route: "rpc",
          mutability: "read",
        },
      ];
    },
    openSession(scope: ToolSessionScope): void {
      opened.push(scope.sessionId);
    },
    closeSession(sessionId: string): void {
      const index = opened.indexOf(sessionId);
      if (index >= 0) opened.splice(index, 1);
    },
    async *execute(call, context): AsyncIterable<ToolEvent> {
      yield {
        type: "result",
        result: {
          tool: call.tool,
          input: call.input,
          readOnly: context.readOnly,
        },
      };
    },
  };
}

describe("dynamic session tools", () => {
  it("serves a tool a provider only discovers when the session opens", async () => {
    const opened: string[] = [];
    const { socketPath } = await startServer({
      providers: [dynamicProvider(opened)],
    });
    
    const ensured = await ensure(socketPath, "s-dyn", [
      "dyn.tool",
      "unknown.tool",
    ]);
    expect(ensured.status).toBe(200);
    expect(json<EnsureSessionResponse>(ensured).session.allowedTools).toEqual([
      "dyn.tool",
    ]);
    
    const again = await ensure(socketPath, "s-dyn", [
      "dyn.tool",
      "unknown.tool",
    ]);
    expect(json<EnsureSessionResponse>(again).created).toBe(false);
    expect(opened).toEqual(["s-dyn"]);

    const manifestResponse = await manifest(socketPath, "s-dyn");
    expect(
      json<ToolManifestResponse>(manifestResponse).tools.map(
        (entry) => entry.name,
      ),
    ).toEqual(["dyn.tool"]);

    const events = ndjson(
      await execute(socketPath, "s-dyn", "dyn.tool", { x: 1 }),
    );
    expect(events.at(-1)).toMatchObject({
      type: "result",
      result: { tool: "dyn.tool", input: { x: 1 } },
    });
  });

  it("does not open a provider whose names the session never allows", async () => {
    const opened: string[] = [];
    const { socketPath } = await startServer({
      providers: [createEchoProvider(), dynamicProvider(opened)],
    });
    await ensure(socketPath, "s-echo", ["echo"]);
    expect(opened).toEqual([]);
  });
});

describe("call defaults", () => {
  it("gives a call the longest migrated tool's budget", async () => {
    const { socketPath } = await startServer();
    const response = await ensure(socketPath, "s-default", ["echo"]);
    expect(
      json<EnsureSessionResponse>(response).session.limits.deadlineMs,
    ).toBe(600_000);
  });
});

describe("tool host credentials", () => {
  it("removes the bearer token from the process environment", async () => {
    const previous = process.env[TOOL_HOST_TOKEN_ENV];
    process.env[TOOL_HOST_TOKEN_ENV] = "env-token-that-must-not-leak";
    const server = createToolHostServer({ socketPath: makeSocketPath() });
    try {
      expect(process.env[TOOL_HOST_TOKEN_ENV]).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env[TOOL_HOST_TOKEN_ENV];
      else process.env[TOOL_HOST_TOKEN_ENV] = previous;
    }
    await server.close();
  });
});
