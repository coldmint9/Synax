








import type { DeliveryEffect } from "../local-node/modules/agent-runtime/contracts.js";

export const TOOL_HOST_PROTOCOL = "synax.tool-host.v1" as const;


export const TOOL_HOST_TOKEN_ENV = "SYNAX_TOOL_HOST_TOKEN";

export const TOOL_HOST_SOCKET_ENV = "SYNAX_TOOL_HOST_SOCKET";


export const TOOL_HOST_MAX_BODY_BYTES = 8 * 1024 * 1024;









export const TOOL_HOST_DEFAULT_DEADLINE_MS = 10 * 60_000;
export const TOOL_HOST_MAX_DEADLINE_MS = 15 * 60_000;
export const TOOL_HOST_DEFAULT_MAX_CONCURRENT_CALLS = 4;
export const TOOL_HOST_MAX_CONCURRENT_CALLS = 64;







export const TOOL_HOST_PROGRESS_BUDGET_BYTES = 4 * 1024 * 1024;

export const TOOL_HOST_COMPLETED_CALLS = 1024;


export const TOOL_HOST_RELEASE_GRACE_MS = 5_000;

export const TOOL_HOST_ENDPOINTS = {
  health: "/v1/health",
  ensure: "/v1/sessions/ensure",
  manifest: "/v1/manifest",
  execute: "/v1/execute",
  cancel: "/v1/cancel",
  release: "/v1/sessions/release",
} as const;

export type ToolHostEndpoint =
  (typeof TOOL_HOST_ENDPOINTS)[keyof typeof TOOL_HOST_ENDPOINTS];









export const TOOL_HOST_ERROR_CODES = [
  "UNAUTHORIZED",
  "INVALID_REQUEST",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "PAYLOAD_TOO_LARGE",
  "SESSION_NOT_FOUND",
  "SESSION_BUSY",
  "SESSION_LIMIT_EXCEEDED",
  "SESSION_SETUP_FAILED",
  "WORKSPACE_MISMATCH",
  "TOOL_NOT_FOUND",
  "TOOL_NOT_ALLOWED",
  "TOOL_FAILED",
  "REQUEST_IN_PROGRESS",
  "REQUEST_ABORTED",
  "SESSION_RELEASED",
  "DEADLINE_EXCEEDED",
  "SHUTTING_DOWN",
  "INTERNAL_ERROR",
] as const;

export type ToolHostErrorCode = (typeof TOOL_HOST_ERROR_CODES)[number];

const TOOL_HOST_ERROR_CODE_SET: ReadonlySet<string> = new Set(
  TOOL_HOST_ERROR_CODES,
);


export function isToolHostErrorCode(
  value: unknown,
): value is ToolHostErrorCode {
  return typeof value === "string" && TOOL_HOST_ERROR_CODE_SET.has(value);
}


export interface ToolHostWireError {
  code: ToolHostErrorCode;
  message: string;
  details?: unknown;
}

export interface ToolHostErrorResponse {
  ok: false;
  error: ToolHostWireError;
}





export class ToolHostError extends Error {
  readonly status: number;
  readonly code: ToolHostErrorCode;
  readonly details?: unknown;

  constructor(
    status: number,
    code: ToolHostErrorCode,
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "ToolHostError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}



export interface ToolHostSessionLimits {
  maxConcurrentCalls?: number;
  maxInputBytes?: number;
  deadlineMs?: number;
}

export interface ResolvedToolHostSessionLimits {
  maxConcurrentCalls: number;
  maxInputBytes: number;
  deadlineMs: number;
}

export interface HealthResponse {
  ok: true;
  protocol: typeof TOOL_HOST_PROTOCOL;
  pid: number;
  uptimeMs: number;
  sessions: number;
  inFlight: number;
  tools: string[];
}

export interface EnsureSessionRequest {
  sessionId: string;
  workspaceRoot: string;
  allowedTools: string[];
  






  readOnly?: boolean;
  




  unrestricted?: boolean;
  limits?: ToolHostSessionLimits;
}

export interface ToolHostSessionDescription {
  sessionId: string;
  workspaceRoot: string;
  allowedTools: string[];
  readOnly: boolean;
  unrestricted: boolean;
  limits: ResolvedToolHostSessionLimits;
}

export interface EnsureSessionResponse {
  ok: true;
  
  created: boolean;
  session: ToolHostSessionDescription;
}


export type ToolMutability = "read" | "write" | "task";






export interface ToolManifestEntry {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  route: "rpc";
  
  category?: string;
  mutability: ToolMutability;
}

export interface ToolManifestResponse {
  ok: true;
  sessionId: string;
  
  tools: ToolManifestEntry[];
}






export interface ToolExecuteContext {
  workspaceRoot?: string;
  readOnly?: boolean;
  [key: string]: unknown;
}

export interface ExecuteRequest {
  requestId: string;
  sessionId: string;
  runId: string;
  callId: string;
  tool: string;
  input?: unknown;
  context?: ToolExecuteContext;
  
  deadlineMs?: number;
  




  idleTimeoutMs?: number;
}

export interface ToolProgressUpdate {
  message?: string;
  data?: unknown;
}

export interface ExecuteProgressEvent {
  type: "progress";
  requestId: string;
  progress: ToolProgressUpdate;
}


export interface ExecuteHeartbeatEvent {
  type: "heartbeat";
  requestId: string;
}

export interface ExecuteResultEvent {
  type: "result";
  ok: true;
  requestId: string;
  result: unknown;
  deliveryEffect?: DeliveryEffect;
  
  isError: boolean;
  durationMs: number;
}

export interface ExecuteErrorEvent {
  type: "error";
  ok: false;
  requestId: string;
  error: ToolHostWireError;
  durationMs: number;
}



export type ExecuteStreamEvent =
  | ExecuteProgressEvent
  | ExecuteHeartbeatEvent
  | ExecuteResultEvent
  | ExecuteErrorEvent;

export interface CancelRequest {
  requestId: string;
}

export interface CancelResponse {
  ok: true;
  requestId: string;
  cancelled: boolean;
}

export interface ReleaseSessionRequest {
  sessionId: string;
}

export interface ReleaseSessionResponse {
  ok: true;
  sessionId: string;
  released: boolean;
  
  cancelled: string[];
  
  errors?: string[];
}





export interface ToolSessionScope {
  sessionId: string;
  workspaceRoot: string;
  
  readOnly: boolean;
  
  unrestricted: boolean;
  limits: ResolvedToolHostSessionLimits;
}


export interface ToolProviderContext {
  requestId: string;
  sessionId: string;
  runId: string;
  callId: string;
  workspaceRoot: string;
  readOnly: boolean;
  
  unrestricted: boolean;
  
  deadlineMs: number;
  
  deadline: number;
  




  idleTimeoutMs?: number;
  

  signal: AbortSignal;
  
  metadata: Readonly<Record<string, unknown>>;
  progress(update: ToolProgressUpdate): void;
  
  emitProgress(update: ToolProgressUpdate): void;
  
  heartbeat?(): void;
}

export interface ToolProviderOutput {
  result: unknown;
  deliveryEffect?: DeliveryEffect;
  isError?: boolean;
}


export interface SessionToolHandle {
  execute(
    input: unknown,
    context: ToolProviderContext,
  ): Promise<ToolProviderOutput>;
  dispose?(): void | Promise<void>;
}


export interface ToolCall {
  requestId: string;
  sessionId: string;
  runId: string;
  callId: string;
  




  tool: string;
  input: unknown;
  
  metadata: Readonly<Record<string, unknown>>;
  
  idleTimeoutMs?: number;
}

export interface ToolProgressEvent {
  type: "progress";
  progress: ToolProgressUpdate;
}



export interface ToolHeartbeatEvent {
  type: "heartbeat";
}



export interface ToolResultEvent {
  type: "result";
  result: unknown;
  deliveryEffect?: DeliveryEffect;
  isError?: boolean;
}


export interface ToolErrorEvent {
  type: "error";
  error: ToolHostWireError;
}



export type ToolEvent =
  | ToolProgressEvent
  | ToolHeartbeatEvent
  | ToolResultEvent
  | ToolErrorEvent;











export interface ToolProvider {
  readonly name: string;
  




  tools(): readonly ToolManifestEntry[];
  





  canServe?(name: string): boolean;
  






  sessionTools?(sessionId: string): readonly ToolManifestEntry[];
  execute(call: ToolCall, ctx: ToolProviderContext): AsyncIterable<ToolEvent>;
  





  openSession?(
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): void | Promise<void>;
  



  reconcileSession?(
    scope: ToolSessionScope,
    admittedTools?: readonly string[],
  ): void | Promise<void>;
  closeSession?(sessionId: string): void | Promise<void>;
}










export interface SessionToolAdmission {
  



  claims(name: string): boolean;
  
  openSession(
    scope: ToolSessionScope,
    admittedTools: readonly string[],
  ): Promise<void>;
  
  reconcileSession(
    scope: ToolSessionScope,
    admittedTools: readonly string[],
  ): Promise<void>;
  
  reachableTools(
    sessionId: string,
    admittedTools: readonly string[],
  ): readonly ToolManifestEntry[];
  
  createHandle(
    sessionId: string,
    entry: ToolManifestEntry,
  ): Promise<SessionToolHandle>;
  
  closeSession(sessionId: string): Promise<void>;
}





export interface SessionToolProvider {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  createSessionTool(
    scope: ToolSessionScope,
  ): SessionToolHandle | Promise<SessionToolHandle>;
}


export type ToolProviderSource = ToolProvider | SessionToolProvider;
