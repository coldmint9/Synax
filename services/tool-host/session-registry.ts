









import { isAbsolute } from "node:path";
import {
  TOOL_HOST_COMPLETED_CALLS,
  TOOL_HOST_DEFAULT_DEADLINE_MS,
  TOOL_HOST_DEFAULT_MAX_CONCURRENT_CALLS,
  TOOL_HOST_MAX_BODY_BYTES,
  TOOL_HOST_MAX_CONCURRENT_CALLS,
  TOOL_HOST_MAX_DEADLINE_MS,
  TOOL_HOST_RELEASE_GRACE_MS,
  ToolHostError,
  type CancelResponse,
  type EnsureSessionResponse,
  type ReleaseSessionResponse,
  type ResolvedToolHostSessionLimits,
  type SessionToolAdmission,
  type SessionToolHandle,
  type SessionToolProvider,
  type ToolExecuteContext,
  type ToolHostSessionDescription,
  type ToolHostWireError,
  type ToolManifestEntry,
  type ToolProvider,
  type ToolProviderOutput,
  type ToolSessionScope,
} from "./protocol.js";

export interface ToolHostRegistryHealth {
  sessions: number;
  inFlight: number;
  tools: string[];
}

export interface StartedToolCall {
  requestId: string;
  sessionId: string;
  runId: string;
  callId: string;
  tool: string;
  input: unknown;
  metadata: Readonly<Record<string, unknown>>;
  workspaceRoot: string;
  readOnly: boolean;
  unrestricted: boolean;
  deadlineMs: number;
  
  idleTimeoutMs?: number;
  signal: AbortSignal;
  handle: SessionToolHandle;
  
  abort(reason: ToolHostError): void;
}


export interface ReplayedToolCall {
  requestId: string;
  callId: string;
  outcome: CompletedCallOutcome;
}


export type BeginCallResult =
  | { kind: "execute"; call: StartedToolCall }
  | { kind: "replay"; replay: ReplayedToolCall };


export type CompletedCallOutcome =
  | ({ ok: true; isError: boolean } & ToolProviderOutput)
  | { ok: false; error: ToolHostWireError };



export type CallCompletion = CompletedCallOutcome | { ok: "cancelled" };

interface ParsedEnsureRequest {
  sessionId: string;
  workspaceRoot: string;
  allowedTools: string[];
  readOnly: boolean;
  unrestricted: boolean;
  limits: ResolvedToolHostSessionLimits;
}

interface ParsedExecuteRequest {
  requestId: string;
  sessionId: string;
  runId: string;
  callId: string;
  tool: string;
  input: unknown;
  context: ToolExecuteContext;
  deadlineMs?: number;
  idleTimeoutMs?: number;
}

interface SessionEntry {
  sessionId: string;
  workspaceRoot: string;
  allowedTools: string[];
  
  admittedTools: string[];
  readOnly: boolean;
  unrestricted: boolean;
  limits: ResolvedToolHostSessionLimits;
  handles: Map<string, SessionToolHandle>;
}

interface InFlightCall {
  requestId: string;
  callId: string;
  sessionId: string;
  controller: AbortController;
  
  settled: Promise<void>;
  markSettled(): void;
}

function invalid(message: string): ToolHostError {
  return new ToolHostError(400, "INVALID_REQUEST", message);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function readString(value: unknown, field: string, maxLength = 256): string {
  if (typeof value !== "string" || value.trim().length === 0) {
    throw invalid(`${field} must be a non-empty string`);
  }
  if (value.length > maxLength) {
    throw invalid(`${field} must be at most ${maxLength} characters`);
  }
  return value;
}

function readPositiveInteger(
  value: unknown,
  field: string,
  maximum: number,
): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value <= 0) {
    throw invalid(`${field} must be a positive integer`);
  }
  if (value > maximum) {
    throw invalid(`${field} must be at most ${maximum}`);
  }
  return value;
}

function resolveLimits(input: unknown): ResolvedToolHostSessionLimits {
  if (input === undefined) {
    return {
      maxConcurrentCalls: TOOL_HOST_DEFAULT_MAX_CONCURRENT_CALLS,
      maxInputBytes: TOOL_HOST_MAX_BODY_BYTES,
      deadlineMs: TOOL_HOST_DEFAULT_DEADLINE_MS,
    };
  }
  if (!isRecord(input)) throw invalid("limits must be an object");
  return {
    maxConcurrentCalls:
      input.maxConcurrentCalls === undefined
        ? TOOL_HOST_DEFAULT_MAX_CONCURRENT_CALLS
        : readPositiveInteger(
            input.maxConcurrentCalls,
            "limits.maxConcurrentCalls",
            TOOL_HOST_MAX_CONCURRENT_CALLS,
          ),
    maxInputBytes:
      input.maxInputBytes === undefined
        ? TOOL_HOST_MAX_BODY_BYTES
        : readPositiveInteger(
            input.maxInputBytes,
            "limits.maxInputBytes",
            TOOL_HOST_MAX_BODY_BYTES,
          ),
    deadlineMs:
      input.deadlineMs === undefined
        ? TOOL_HOST_DEFAULT_DEADLINE_MS
        : readPositiveInteger(
            input.deadlineMs,
            "limits.deadlineMs",
            TOOL_HOST_MAX_DEADLINE_MS,
          ),
  };
}

function parseEnsureRequest(body: unknown): ParsedEnsureRequest {
  if (!isRecord(body)) throw invalid("ensure body must be a JSON object");
  const sessionId = readString(body.sessionId, "sessionId");
  const workspaceRoot = readString(body.workspaceRoot, "workspaceRoot", 4096);
  if (!isAbsolute(workspaceRoot)) {
    throw invalid("workspaceRoot must be an absolute path");
  }
  if (body.readOnly !== undefined && typeof body.readOnly !== "boolean") {
    throw invalid("readOnly must be a boolean");
  }
  if (body.unrestricted !== undefined && typeof body.unrestricted !== "boolean") {
    throw invalid("unrestricted must be a boolean");
  }
  if (!Array.isArray(body.allowedTools)) {
    throw invalid("allowedTools must be an array of tool names");
  }
  const allowedTools: string[] = [];
  for (const [index, value] of body.allowedTools.entries()) {
    allowedTools.push(readString(value, `allowedTools[${index}]`));
  }
  return {
    sessionId,
    workspaceRoot,
    allowedTools,
    readOnly: body.readOnly === true,
    unrestricted: body.unrestricted === true,
    limits: resolveLimits(body.limits),
  };
}

function parseExecuteContext(value: unknown): ToolExecuteContext {
  if (value === undefined) return {};
  if (!isRecord(value)) throw invalid("context must be an object");
  if (
    value.workspaceRoot !== undefined &&
    (typeof value.workspaceRoot !== "string" ||
      value.workspaceRoot.trim().length === 0)
  ) {
    throw invalid("context.workspaceRoot must be a non-empty string");
  }
  if (value.readOnly !== undefined && typeof value.readOnly !== "boolean") {
    throw invalid("context.readOnly must be a boolean");
  }
  return value;
}

function parseExecuteRequest(body: unknown): ParsedExecuteRequest {
  if (!isRecord(body)) throw invalid("execute body must be a JSON object");
  return {
    requestId: readString(body.requestId, "requestId"),
    sessionId: readString(body.sessionId, "sessionId"),
    runId: readString(body.runId, "runId"),
    callId: readString(body.callId, "callId"),
    tool: readString(body.tool, "tool"),
    input: "input" in body ? body.input : null,
    context: parseExecuteContext(body.context),
    deadlineMs:
      body.deadlineMs === undefined
        ? undefined
        : readPositiveInteger(
            body.deadlineMs,
            "deadlineMs",
            TOOL_HOST_MAX_DEADLINE_MS,
          ),
    idleTimeoutMs:
      body.idleTimeoutMs === undefined
        ? undefined
        : readPositiveInteger(
            body.idleTimeoutMs,
            "idleTimeoutMs",
            TOOL_HOST_MAX_DEADLINE_MS,
          ),
  };
}

function parseReleaseSessionId(body: unknown): string {
  if (!isRecord(body)) throw invalid("release body must be a JSON object");
  return readString(body.sessionId, "sessionId");
}

function sameStrings(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const a = [...left].sort();
  const b = [...right].sort();
  return a.every((value, index) => value === b[index]);
}

function sameLimits(
  left: ResolvedToolHostSessionLimits,
  right: ResolvedToolHostSessionLimits,
): boolean {
  return (
    left.maxConcurrentCalls === right.maxConcurrentCalls &&
    left.maxInputBytes === right.maxInputBytes &&
    left.deadlineMs === right.deadlineMs
  );
}

function describeSession(entry: SessionEntry): ToolHostSessionDescription {
  return {
    sessionId: entry.sessionId,
    workspaceRoot: entry.workspaceRoot,
    allowedTools: [...entry.allowedTools],
    readOnly: entry.readOnly,
    unrestricted: entry.unrestricted,
    limits: { ...entry.limits },
  };
}

async function disposeHandles(
  handles: Iterable<SessionToolHandle>,
): Promise<string[]> {
  const errors: string[] = [];
  await Promise.all(
    [...handles].map(async (handle) => {
      try {
        await handle.dispose?.();
      } catch (error) {
        errors.push(error instanceof Error ? error.message : String(error));
      }
    }),
  );
  return errors;
}


async function settleWithin(
  pending: readonly Promise<void>[],
  timeoutMs: number,
): Promise<void> {
  if (pending.length === 0) return;
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, timeoutMs);
  });
  try {
    await Promise.race([Promise.allSettled(pending), deadline]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export class SessionRegistry {
  private readonly providers = new Map<string, SessionToolProvider>();
  private readonly sessions = new Map<string, SessionEntry>();
  private readonly calls = new Map<string, InFlightCall>();
  

  private readonly completed = new Map<string, CompletedCallOutcome>();
  

  private readonly ensuring = new Map<string, Promise<EnsureSessionResponse>>();
  private closed = false;

  constructor(
    providers: readonly SessionToolProvider[],
    




    private readonly admission?: SessionToolAdmission,
  ) {
    for (const provider of providers) {
      const name = provider.name;
      if (typeof name !== "string" || name.trim().length === 0) {
        throw new Error("tool provider name must be a non-empty string");
      }
      if (this.providers.has(name)) {
        throw new Error(`duplicate tool provider: ${name}`);
      }
      this.providers.set(name, provider);
    }
  }

  get tools(): string[] {
    return [...this.providers.keys()].sort();
  }

  health(): ToolHostRegistryHealth {
    return {
      sessions: this.sessions.size,
      inFlight: this.calls.size,
      tools: this.tools,
    };
  }

  

  ensure(body: unknown): Promise<EnsureSessionResponse> {
    const request = parseEnsureRequest(body);
    const previous =
      this.ensuring.get(request.sessionId) ??
      Promise.resolve<unknown>(undefined);
    const queued = previous
      .catch(() => undefined)
      .then(() => this.ensureNow(request));
    this.ensuring.set(request.sessionId, queued);
    void queued
      .finally(() => {
        if (this.ensuring.get(request.sessionId) === queued) {
          this.ensuring.delete(request.sessionId);
        }
      })
      .catch(() => undefined);
    return queued;
  }

  private async ensureNow(
    request: ParsedEnsureRequest,
  ): Promise<EnsureSessionResponse> {
    this.assertOpen();
    const admitted = this.admitToolNames(request.allowedTools);
    const scope: ToolSessionScope = {
      sessionId: request.sessionId,
      workspaceRoot: request.workspaceRoot,
      readOnly: request.readOnly,
      unrestricted: request.unrestricted,
      limits: request.limits,
    };
    const existing = this.sessions.get(request.sessionId);
    const sameBase =
      existing !== undefined &&
      existing.workspaceRoot === request.workspaceRoot &&
      existing.readOnly === request.readOnly &&
      existing.unrestricted === request.unrestricted &&
      sameLimits(existing.limits, request.limits);
    
    
    
    if (sameBase && existing) {
      if (!sameStrings(existing.admittedTools, admitted)) {
        if (this.inFlightFor(request.sessionId) > 0) {
          throw new ToolHostError(
            409,
            "SESSION_BUSY",
            `session ${request.sessionId} has calls in flight; wait for them before changing its tools`,
          );
        }
        await this.admission?.reconcileSession(scope, admitted);
      }
      const current: readonly ToolManifestEntry[] = this.admission
        ? this.admission.reachableTools(request.sessionId, admitted)
        : admitted.map((name) => ({ name }) as ToolManifestEntry);
      const currentNames = current.map((entry) => entry.name);
      if (sameStrings(existing.allowedTools, currentNames)) {
        existing.admittedTools = [...admitted];
        return {
          ok: true,
          created: false,
          session: describeSession(existing),
        };
      }
      if (this.inFlightFor(request.sessionId) > 0) {
        throw new ToolHostError(
          409,
          "SESSION_BUSY",
          `session ${request.sessionId} has calls in flight; wait for them before changing its tools`,
        );
      }
      const keep = new Set(currentNames);
      const removed = [...existing.handles].filter(([name]) => !keep.has(name));
      for (const [name] of removed) existing.handles.delete(name);
      const added = await this.openHandles(
        scope,
        current.filter((entry) => !existing.handles.has(entry.name)),
      );
      for (const [name, handle] of added) existing.handles.set(name, handle);
      const disposeErrors = await disposeHandles(removed.map(([, handle]) => handle));
      if (disposeErrors.length > 0) {
        throw new ToolHostError(
          500,
          "SESSION_SETUP_FAILED",
          `failed to dispose removed tools for session ${request.sessionId}`,
          { errors: disposeErrors },
        );
      }
      existing.allowedTools = currentNames;
      existing.admittedTools = [...admitted];
      return {
        ok: true,
        created: false,
        session: describeSession(existing),
      };
    }
    if (existing) {
      if (this.inFlightFor(request.sessionId) > 0) {
        throw new ToolHostError(
          409,
          "SESSION_BUSY",
          `session ${request.sessionId} has calls in flight; wait for them before changing its scope`,
        );
      }
      
      this.sessions.delete(request.sessionId);
      const disposeErrors = await disposeHandles(existing.handles.values());
      if (disposeErrors.length > 0) {
        throw new ToolHostError(
          500,
          "SESSION_SETUP_FAILED",
          `failed to dispose session ${request.sessionId} before re-ensure`,
          { errors: disposeErrors },
        );
      }
      
      
      await this.admission?.closeSession(request.sessionId);
    }
    
    if (this.admission) {
      try {
        await this.admission.openSession(scope, admitted);
      } catch (error) {
        await this.admission.closeSession(request.sessionId).catch(() => undefined);
        throw new ToolHostError(
          500,
          "SESSION_SETUP_FAILED",
          `failed to open the session scope: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }
    const reachable: readonly ToolManifestEntry[] = this.admission
      ? this.admission.reachableTools(request.sessionId, admitted)
      : admitted.map((name) => ({ name }) as ToolManifestEntry);
    const toolNames = reachable.map((entry) => entry.name);
    const handles = await this.openHandles(scope, reachable).catch(
      async (error: unknown) => {
        
        await this.admission?.closeSession(request.sessionId);
        throw error;
      },
    );
    const entry: SessionEntry = {
      sessionId: request.sessionId,
      workspaceRoot: request.workspaceRoot,
      allowedTools: toolNames,
      admittedTools: [...admitted],
      readOnly: request.readOnly,
      unrestricted: request.unrestricted,
      limits: request.limits,
      handles,
    };
    this.sessions.set(entry.sessionId, entry);
    return {
      ok: true,
      created: existing === undefined,
      session: describeSession(entry),
    };
  }

  








  private admitToolNames(names: readonly string[]): string[] {
    const seen = new Set<string>();
    const tools: string[] = [];
    for (const name of names) {
      if (seen.has(name)) continue;
      if (!this.providers.has(name) && this.admission?.claims(name) !== true) {
        continue;
      }
      seen.add(name);
      tools.push(name);
    }
    return tools;
  }

  private async openHandles(
    scope: ToolSessionScope,
    reachable: readonly ToolManifestEntry[],
  ): Promise<Map<string, SessionToolHandle>> {
    const handles = new Map<string, SessionToolHandle>();
    for (const entry of reachable) {
      const tool = entry.name;
      const provider = this.providers.get(tool);
      try {
        const handle = provider
          ? await provider.createSessionTool(scope)
          : await this.admission!.createHandle(scope.sessionId, entry);
        handles.set(tool, handle);
      } catch (error) {
        await disposeHandles(handles.values());
        throw new ToolHostError(
          500,
          "SESSION_SETUP_FAILED",
          `failed to open ${tool}: ${error instanceof Error ? error.message : String(error)}`,
          { tool },
        );
      }
    }
    return handles;
  }

  
  beginCall(body: unknown): BeginCallResult {
    this.assertOpen();
    const request = parseExecuteRequest(body);
    const session = this.sessions.get(request.sessionId);
    if (!session) {
      throw new ToolHostError(
        404,
        "SESSION_NOT_FOUND",
        `session is not ensured: ${request.sessionId}`,
      );
    }
    if (!session.allowedTools.includes(request.tool)) {
      throw new ToolHostError(
        403,
        "TOOL_NOT_ALLOWED",
        `tool ${request.tool} is not allowed in session ${request.sessionId}`,
      );
    }
    const handle = session.handles.get(request.tool);
    if (!handle) {
      throw new ToolHostError(
        500,
        "INTERNAL_ERROR",
        `session ${request.sessionId} has no handle for ${request.tool}`,
      );
    }
    
    const completed = this.completed.get(request.callId);
    if (completed) {
      return {
        kind: "replay",
        replay: {
          requestId: request.requestId,
          callId: request.callId,
          outcome: completed,
        },
      };
    }
    for (const call of this.calls.values()) {
      if (call.requestId === request.requestId || call.callId === request.callId) {
        throw new ToolHostError(
          409,
          "REQUEST_IN_PROGRESS",
          `request is already in flight: ${
            call.requestId === request.requestId
              ? request.requestId
              : request.callId
          }`,
        );
      }
    }
    if (
      this.inFlightFor(request.sessionId) >= session.limits.maxConcurrentCalls
    ) {
      throw new ToolHostError(
        429,
        "SESSION_LIMIT_EXCEEDED",
        `session ${request.sessionId} reached ${session.limits.maxConcurrentCalls} concurrent calls`,
      );
    }
    const contextWorkspace = request.context.workspaceRoot;
    if (
      contextWorkspace !== undefined &&
      contextWorkspace !== session.workspaceRoot
    ) {
      throw new ToolHostError(
        400,
        "WORKSPACE_MISMATCH",
        `context.workspaceRoot does not belong to session ${request.sessionId}`,
      );
    }
    const inputBytes = Buffer.byteLength(
      JSON.stringify(request.input ?? null),
      "utf8",
    );
    if (inputBytes > session.limits.maxInputBytes) {
      throw new ToolHostError(
        413,
        "PAYLOAD_TOO_LARGE",
        `tool input exceeds the session limit of ${session.limits.maxInputBytes} bytes`,
      );
    }
    const deadlineMs = Math.min(
      request.deadlineMs ?? session.limits.deadlineMs,
      session.limits.deadlineMs,
    );
    const controller = new AbortController();
    let markSettled: () => void = () => undefined;
    const settled = new Promise<void>((resolve) => {
      markSettled = resolve;
    });
    this.calls.set(request.requestId, {
      requestId: request.requestId,
      callId: request.callId,
      sessionId: request.sessionId,
      controller,
      settled,
      markSettled,
    });
    const metadata: Record<string, unknown> = { ...request.context };
    delete metadata.workspaceRoot;
    delete metadata.readOnly;
    return {
      kind: "execute",
      call: {
        requestId: request.requestId,
        sessionId: request.sessionId,
        runId: request.runId,
        callId: request.callId,
        tool: request.tool,
        input: request.input,
        metadata,
        workspaceRoot: session.workspaceRoot,
        
        readOnly: session.readOnly,
        
        
        unrestricted: session.unrestricted,
        deadlineMs,
        ...(request.idleTimeoutMs !== undefined
          ? { idleTimeoutMs: request.idleTimeoutMs }
          : {}),
        signal: controller.signal,
        handle,
        abort: (reason) => controller.abort(reason),
      },
    };
  }

  







  finishCall(requestId: string, completion: CallCompletion): void {
    const call = this.calls.get(requestId);
    if (!call) return;
    this.calls.delete(requestId);
    if (completion.ok !== "cancelled") {
      this.completed.set(call.callId, completion);
      while (this.completed.size > TOOL_HOST_COMPLETED_CALLS) {
        const oldest = this.completed.keys().next();
        if (oldest.done) break;
        this.completed.delete(oldest.value);
      }
    }
    call.markSettled();
  }

  cancel(body: unknown): CancelResponse {
    if (!isRecord(body)) throw invalid("cancel body must be a JSON object");
    const requestId = readString(body.requestId, "requestId");
    const call = this.calls.get(requestId);
    if (!call) return { ok: true, requestId, cancelled: false };
    call.controller.abort(
      new ToolHostError(
        499,
        "REQUEST_ABORTED",
        `request ${requestId} was cancelled`,
      ),
    );
    return { ok: true, requestId, cancelled: true };
  }

  async release(body: unknown): Promise<ReleaseSessionResponse> {
    const sessionId = parseReleaseSessionId(body);
    const session = this.sessions.get(sessionId);
    if (!session) {
      return { ok: true, sessionId, released: false, cancelled: [] };
    }
    this.sessions.delete(sessionId);
    const cancelled: string[] = [];
    const settling: Promise<void>[] = [];
    for (const [requestId, call] of this.calls) {
      if (call.sessionId !== sessionId) continue;
      cancelled.push(requestId);
      call.controller.abort(
        new ToolHostError(
          410,
          "SESSION_RELEASED",
          `session ${sessionId} was released`,
        ),
      );
      settling.push(call.settled);
    }
    
    await settleWithin(settling, TOOL_HOST_RELEASE_GRACE_MS);
    const errors = await disposeHandles(session.handles.values());
    
    await this.admission?.closeSession(sessionId);
    return {
      ok: true,
      sessionId,
      released: true,
      cancelled,
      ...(errors.length > 0 ? { errors } : {}),
    };
  }

  
  async close(): Promise<void> {
    this.closed = true;
    await Promise.allSettled([...this.ensuring.values()]);
    for (const sessionId of [...this.sessions.keys()]) {
      await this.release({ sessionId });
    }
  }

  private assertOpen(): void {
    if (this.closed) {
      throw new ToolHostError(
        503,
        "SHUTTING_DOWN",
        "tool host is shutting down",
      );
    }
  }

  private inFlightFor(sessionId: string): number {
    let count = 0;
    for (const call of this.calls.values()) {
      if (call.sessionId === sessionId) count += 1;
    }
    return count;
  }
}






export function createEchoProvider(): ToolProvider {
  return {
    name: "echo",
    tools() {
      return [
        {
          name: "echo",
          description: "Returns its input.",
          inputSchema: { type: "object", additionalProperties: true },
          route: "rpc",
          mutability: "read",
        },
      ];
    },
    async *execute(call) {
      yield { type: "result", result: { input: call.input } };
    },
  };
}
