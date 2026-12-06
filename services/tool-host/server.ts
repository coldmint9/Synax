










import http, { type IncomingMessage, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { lstatSync, unlinkSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  TOOL_HOST_ENDPOINTS,
  TOOL_HOST_MAX_BODY_BYTES,
  TOOL_HOST_PROGRESS_BUDGET_BYTES,
  TOOL_HOST_PROTOCOL,
  TOOL_HOST_SOCKET_ENV,
  TOOL_HOST_TOKEN_ENV,
  ToolHostError,
  type ExecuteStreamEvent,
  type HealthResponse,
  type ToolHostErrorResponse,
  type ToolHostWireError,
  type ToolManifestResponse,
  type ToolProgressUpdate,
  type ToolProviderContext,
  type ToolProviderSource,
} from "./protocol.js";
import { ToolCatalog } from "./manifest.js";
import {
  SessionRegistry,
  createEchoProvider,
} from "./session-registry.js";


export class ToolHostConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ToolHostConfigError";
  }
}

export interface ToolHostServerOptions {
  
  socketPath: string;
  
  token?: string;
  
  providers?: readonly ToolProviderSource[];
}

export interface ToolHostServer {
  readonly socketPath: string;
  readonly registry: SessionRegistry;
  
  listen(): Promise<void>;
  

  close(): Promise<void>;
}

interface SocketIdentity {
  dev: bigint;
  ino: bigint;
}


function isNamedPipePath(socketPath: string): boolean {
  return /^\\\\[.?]\\pipe\\/i.test(socketPath);
}

function resolveToken(override: string | undefined): string {
  const fromEnv = process.env[TOOL_HOST_TOKEN_ENV];
  const token = override ?? fromEnv;
  if (typeof token !== "string" || token.trim().length === 0) {
    throw new ToolHostConfigError(
      `${TOOL_HOST_TOKEN_ENV} must be set to a non-empty bearer token`,
    );
  }
  
  if (fromEnv !== undefined && (override === undefined || override === fromEnv)) {
    delete process.env[TOOL_HOST_TOKEN_ENV];
  }
  return token;
}

function isAuthorized(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const match = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(token, "utf8");
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer =
      typeof chunk === "string" ? Buffer.from(chunk, "utf8") : Buffer.from(chunk);
    size += buffer.length;
    if (size > TOOL_HOST_MAX_BODY_BYTES) {
      throw new ToolHostError(
        413,
        "PAYLOAD_TOO_LARGE",
        `request body exceeds ${TOOL_HOST_MAX_BODY_BYTES} bytes`,
      );
    }
    chunks.push(buffer);
  }
  if (size === 0) {
    throw new ToolHostError(
      400,
      "INVALID_REQUEST",
      "a JSON request body is required",
    );
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new ToolHostError(
      400,
      "INVALID_REQUEST",
      "request body must be valid JSON",
    );
  }
}

function sendJson(
  response: ServerResponse,
  status: number,
  body: unknown,
): void {
  if (response.writableEnded) return;
  const payload = JSON.stringify(body);
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(payload),
    "Cache-Control": "no-store",
  });
  response.end(payload);
}

function sendToolHostError(response: ServerResponse, error: unknown): void {
  const known = error instanceof ToolHostError ? error : undefined;
  const status = known?.status ?? 500;
  const payload: ToolHostErrorResponse = {
    ok: false,
    error: {
      code: known?.code ?? "INTERNAL_ERROR",
      message:
        known?.message ??
        (error instanceof Error ? error.message : "internal error"),
      ...(known?.details !== undefined ? { details: known.details } : {}),
    },
  };
  if (status === 401) {
    response.setHeader("WWW-Authenticate", 'Bearer realm="synax-tool-host"');
  }
  sendJson(response, status, payload);
}

function abortReason(signal: AbortSignal): unknown {
  return (
    signal.reason ??
    new ToolHostError(499, "REQUEST_ABORTED", "tool call was aborted")
  );
}

function readManifestSessionId(url: URL): string {
  const sessionId = url.searchParams.get("sessionId");
  if (typeof sessionId !== "string" || sessionId.trim().length === 0) {
    throw new ToolHostError(
      400,
      "INVALID_REQUEST",
      "sessionId query parameter is required",
    );
  }
  if (sessionId.length > 256) {
    throw new ToolHostError(
      400,
      "INVALID_REQUEST",
      "sessionId must be at most 256 characters",
    );
  }
  return sessionId;
}






function raceAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortReason(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortReason(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener("abort", onAbort);
        reject(error);
      },
    );
  });
}

function toWireError(error: unknown, signal: AbortSignal): ToolHostWireError {
  if (error instanceof ToolHostError) {
    return { code: error.code, message: error.message };
  }
  if (signal.aborted && signal.reason instanceof ToolHostError) {
    return { code: signal.reason.code, message: signal.reason.message };
  }
  if (error instanceof Error && error.name === "AbortError") {
    return { code: "REQUEST_ABORTED", message: error.message };
  }
  return {
    code: "TOOL_FAILED",
    message: error instanceof Error ? error.message : String(error),
  };
}

function readSocketIdentity(socketPath: string): SocketIdentity | undefined {
  const stats = lstatSync(socketPath, { bigint: true, throwIfNoEntry: false });
  return stats ? { dev: stats.dev, ino: stats.ino } : undefined;
}

function prepareSocketPath(socketPath: string): void {
  const stats = lstatSync(socketPath, { bigint: true, throwIfNoEntry: false });
  if (!stats) return;
  if (!stats.isSocket()) {
    throw new ToolHostConfigError(
      `refusing to bind ${socketPath}: the path exists and is not a socket`,
    );
  }
  unlinkSync(socketPath);
}

function unlinkOwnSocket(
  socketPath: string,
  identity: SocketIdentity | undefined,
): void {
  if (!identity) return;
  const stats = lstatSync(socketPath, { bigint: true, throwIfNoEntry: false });
  if (
    !stats ||
    !stats.isSocket() ||
    stats.dev !== identity.dev ||
    stats.ino !== identity.ino
  ) {
    return;
  }
  try {
    unlinkSync(socketPath);
  } catch {
  }
}










interface NdjsonSink {
  write(event: ExecuteStreamEvent): Promise<void>;
  end(): Promise<void>;
}

function createNdjsonSink(response: ServerResponse): NdjsonSink {
  let chain: Promise<void> = Promise.resolve();
  const writeLine = (line: string): Promise<void> => {
    if (response.writableEnded || response.destroyed) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const done = (): void => {
        response.off("drain", done);
        response.off("close", done);
        response.off("error", done);
        resolve();
      };
      response.once("drain", done);
      response.once("close", done);
      response.once("error", done);
      if (response.write(line)) done();
    });
  };
  return {
    write(event: ExecuteStreamEvent): Promise<void> {
      const line = `${JSON.stringify(event)}\n`;
      chain = chain.then(() => writeLine(line));
      return chain;
    },
    async end(): Promise<void> {
      await chain.catch(() => undefined);
      if (!response.writableEnded) response.end();
    },
  };
}

export function createToolHostServer(
  options: ToolHostServerOptions,
): ToolHostServer {
  const socketPath = options.socketPath?.trim();
  if (!socketPath) {
    throw new ToolHostConfigError(
      "createToolHostServer requires an explicit Unix socket path; binding a TCP port is not supported",
    );
  }
  if (socketPath.includes("\0")) {
    throw new ToolHostConfigError("socket path must not contain NUL bytes");
  }
  const namedPipe = isNamedPipePath(socketPath);
  if (!namedPipe && !isAbsolute(socketPath)) {
    throw new ToolHostConfigError(
      "socket path must be absolute so it does not depend on the caller's cwd",
    );
  }
  if (namedPipe && process.platform !== "win32") {
    throw new ToolHostConfigError(
      `${socketPath} is a Windows named pipe; this platform binds a Unix socket`,
    );
  }
  if (!namedPipe && process.platform === "win32") {
    throw new ToolHostConfigError(
      "Windows requires a \\\\.\\pipe\\... path; a filesystem socket cannot be bound",
    );
  }
  
  if (!namedPipe && Buffer.byteLength(socketPath, "utf8") > 100) {
    throw new ToolHostConfigError(
      "socket path must be at most 100 bytes to fit in sun_path",
    );
  }

  const token = resolveToken(options.token);
  const catalog = new ToolCatalog(options.providers ?? [createEchoProvider()]);
  const registry = new SessionRegistry(catalog.sessionProviders(), catalog);
  const startedAt = Date.now();
  let socketIdentity: SocketIdentity | undefined;
  let closing: Promise<void> | undefined;
  let stopping = false;

  const execute = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    
    const begun = registry.beginCall(await readJsonBody(request));
    if (begun.kind === "replay") {
      
      response.writeHead(200, {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      const { requestId, outcome } = begun.replay;
      const event: ExecuteStreamEvent = outcome.ok
        ? {
            type: "result",
            ok: true,
            requestId,
            result: outcome.result,
            isError: outcome.isError,
            ...(outcome.deliveryEffect && { deliveryEffect: outcome.deliveryEffect }),
            durationMs: 0,
          }
        : {
            type: "error",
            ok: false,
            requestId,
            error: outcome.error,
            durationMs: 0,
          };
      const sink = createNdjsonSink(response);
      await sink.write(event);
      await sink.end();
      return;
    }
    const call = begun.call;
    const startedAtMs = performance.now();
    const elapsed = (): number =>
      Math.max(0, Math.round(performance.now() - startedAtMs));

    response.writeHead(200, {
      "Content-Type": "application/x-ndjson; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    const sink = createNdjsonSink(response);
    
    let progressBytes = 0;
    let progressSuppressed = false;
    




    const idleTimeoutMs = call.idleTimeoutMs;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const armIdle = (): void => {
      if (idleTimeoutMs === undefined) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        call.abort(
          new ToolHostError(
            504,
            "DEADLINE_EXCEEDED",
            `tool call ${call.tool} made no progress for ${idleTimeoutMs}ms`,
          ),
        );
      }, idleTimeoutMs);
    };
    if (idleTimeoutMs === undefined) {
      timer = setTimeout(() => {
        call.abort(
          new ToolHostError(
            504,
            "DEADLINE_EXCEEDED",
            `tool call exceeded its ${call.deadlineMs}ms deadline`,
          ),
        );
      }, call.deadlineMs);
    } else {
      armIdle();
    }
    let providerSettled = false;

    response.on("close", () => {
      
      if (!providerSettled) registry.cancel({ requestId: call.requestId });
    });

    const emitProgress = (update: ToolProgressUpdate): void => {
      
      
      
      armIdle();
      const event: ExecuteStreamEvent = {
        type: "progress",
        requestId: call.requestId,
        progress: update,
      };
      const size = Buffer.byteLength(JSON.stringify(event), "utf8") + 1;
      if (progressBytes + size > TOOL_HOST_PROGRESS_BUDGET_BYTES) {
        if (!progressSuppressed) {
          progressSuppressed = true;
          console.warn(
            `[tool-host] progress budget reached for ${call.tool} (${call.requestId}); later updates are dropped so the result still fits`,
          );
        }
        return;
      }
      progressBytes += size;
      void sink.write(event);
    };
    const emitHeartbeat = (): void => {
      armIdle();
      if (progressBytes >= TOOL_HOST_PROGRESS_BUDGET_BYTES) return;
      void sink.write({
        type: "heartbeat",
        requestId: call.requestId,
      } satisfies ExecuteStreamEvent);
    };
    const context: ToolProviderContext = {
      requestId: call.requestId,
      sessionId: call.sessionId,
      runId: call.runId,
      callId: call.callId,
      workspaceRoot: call.workspaceRoot,
      readOnly: call.readOnly,
      unrestricted: call.unrestricted,
      deadlineMs: call.idleTimeoutMs ?? call.deadlineMs,
      deadline: Date.now() + (call.idleTimeoutMs ?? call.deadlineMs),
      ...(call.idleTimeoutMs !== undefined
        ? { idleTimeoutMs: call.idleTimeoutMs }
        : {}),
      signal: call.signal,
      metadata: call.metadata,
      progress: emitProgress,
      emitProgress,
      heartbeat: emitHeartbeat,
    };

    
    const work = Promise.resolve().then(() =>
      call.handle.execute(call.input, context),
    );
    const settledWork = work.then(
      (output) => {
        providerSettled = true;
        clearTimeout(timer);
        registry.finishCall(call.requestId, {
          ok: true,
          result: output.result,
          isError: output.isError === true,
          ...(output.deliveryEffect && { deliveryEffect: output.deliveryEffect }),
        });
        return output;
      },
      (error: unknown) => {
        providerSettled = true;
        clearTimeout(timer);
        const wire = toWireError(error, call.signal);
        registry.finishCall(
          call.requestId,
          wire.code === "REQUEST_ABORTED" || wire.code === "SESSION_RELEASED"
            ? { ok: "cancelled" }
            : { ok: false, error: wire },
        );
        throw error;
      },
    );
    void settledWork.catch(() => undefined);

    try {
      const output = await raceAbort(settledWork, call.signal);
      await sink.write({
        type: "result",
        ok: true,
        requestId: call.requestId,
        result: output.result,
        isError: output.isError === true,
        ...(output.deliveryEffect && { deliveryEffect: output.deliveryEffect }),
        durationMs: elapsed(),
      });
      await sink.end();
    } catch (error) {
      await sink.write({
        type: "error",
        ok: false,
        requestId: call.requestId,
        error: toWireError(error, call.signal),
        durationMs: elapsed(),
      });
      await sink.end();
    }
  };

  const handleRequest = async (
    request: IncomingMessage,
    response: ServerResponse,
  ): Promise<void> => {
    try {
      if (stopping) {
        throw new ToolHostError(
          503,
          "SHUTTING_DOWN",
          "tool host is shutting down",
        );
      }
      const url = new URL(request.url ?? "/", "http://tool-host");
      const pathname = url.pathname;
      const expectedMethod =
        pathname === TOOL_HOST_ENDPOINTS.manifest ? "GET" : "POST";
      if (request.method !== expectedMethod) {
        response.setHeader("Allow", expectedMethod);
        throw new ToolHostError(
          405,
          "METHOD_NOT_ALLOWED",
          `${expectedMethod} is required for ${pathname}`,
        );
      }
      if (!isAuthorized(request.headers.authorization, token)) {
        throw new ToolHostError(
          401,
          "UNAUTHORIZED",
          "missing or invalid bearer token",
        );
      }
      switch (pathname) {
        case TOOL_HOST_ENDPOINTS.health: {
          request.resume();
          const body = {
            ok: true,
            protocol: TOOL_HOST_PROTOCOL,
            pid: process.pid,
            uptimeMs: Date.now() - startedAt,
            ...registry.health(),
          } satisfies HealthResponse;
          sendJson(response, 200, body);
          return;
        }
        case TOOL_HOST_ENDPOINTS.manifest: {
          request.resume();
          const sessionId = readManifestSessionId(url);
          const body = {
            ok: true,
            sessionId,
            tools: catalog.manifest(sessionId),
          } satisfies ToolManifestResponse;
          sendJson(response, 200, body);
          return;
        }
        case TOOL_HOST_ENDPOINTS.ensure: {
          const ensured = await registry.ensure(await readJsonBody(request));
          
          catalog.rememberSession(ensured.session);
          sendJson(response, 200, ensured);
          return;
        }
        case TOOL_HOST_ENDPOINTS.execute:
          await execute(request, response);
          return;
        case TOOL_HOST_ENDPOINTS.cancel:
          sendJson(
            response,
            200,
            registry.cancel(await readJsonBody(request)),
          );
          return;
        case TOOL_HOST_ENDPOINTS.release: {
          const released = await registry.release(await readJsonBody(request));
          catalog.forgetSession(released.sessionId);
          sendJson(response, 200, released);
          return;
        }
        default:
          throw new ToolHostError(
            404,
            "NOT_FOUND",
            `unknown endpoint: ${pathname}`,
          );
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy();
        return;
      }
      sendToolHostError(response, error);
    }
  };

  const server = http.createServer((request, response) => {
    void handleRequest(request, response).catch((error: unknown) => {
      if (!response.headersSent) sendToolHostError(response, error);
      else response.destroy();
    });
  });

  const listen = async (): Promise<void> => {
    if (server.listening) return;
    if (!namedPipe) prepareSocketPath(socketPath);
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error): void => {
        server.off("listening", onListening);
        reject(error);
      };
      const onListening = (): void => {
        server.off("error", onError);
        resolve();
      };
      server.once("error", onError);
      server.once("listening", onListening);
      server.listen(socketPath);
    });
    if (!namedPipe) socketIdentity = readSocketIdentity(socketPath);
  };

  const close = async (): Promise<void> => {
    if (closing) return closing;
    closing = (async () => {
      stopping = true;
      const closed = server.listening
        ? new Promise<void>((resolve, reject) => {
            server.close((error) => (error ? reject(error) : resolve()));
          })
        : Promise.resolve();
      server.closeIdleConnections();
      await registry.close();
      await closed;
      if (!namedPipe) unlinkOwnSocket(socketPath, socketIdentity);
    })();
    return closing;
  };

  return { socketPath, registry, listen, close };
}


export async function startToolHostFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  providers?: readonly ToolProviderSource[],
): Promise<ToolHostServer> {
  const socketPath = env[TOOL_HOST_SOCKET_ENV]?.trim();
  if (!socketPath) {
    throw new ToolHostConfigError(
      `${TOOL_HOST_SOCKET_ENV} must be set to the caller-supplied Unix socket path`,
    );
  }
  delete env[TOOL_HOST_SOCKET_ENV];
  const server = createToolHostServer({
    socketPath,
    token: env[TOOL_HOST_TOKEN_ENV],
    ...(providers === undefined ? {} : { providers }),
  });
  await server.listen();
  return server;
}
