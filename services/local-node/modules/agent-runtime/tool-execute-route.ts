import { browserToolId } from "../../../mcp/browser/browser-manifest.js";
import { MCP_INVOKE_TOOL_ID } from "../../../tool-host/providers/mcp/mcp-names.js";










import { timingSafeEqual } from "node:crypto";
import { Hono, type Context } from "hono";
import { startBackgroundTerminal } from "../../infrastructure/terminals/terminal-service.js";
import { registerTaskWatch } from "./background-task-registration.js";
import { canRegisterTaskWatch, taskWatchOf } from "./background-task-watch.js";
import { stopSessionBackgroundProcess } from "./session-background-processes.js";
import {
  reconcileRunningSessionAsyncCommands,
  registerSessionAsyncCommand,
  settleSessionAsyncCommand,
} from "./session-async-commands.js";
import { emitRuntimeBusEvent } from "./runtime-bus-bridge.js";
import { withSessionWorkspaceLock } from "./session-workspace-lock.js";
import { isSynaxProfile } from "./synax/synax-session-mode.js";
import type { AcceptedRuntimeInput } from "./run-admission.js";
import { stream } from "hono/streaming";
import * as z from "zod/v4";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  GATEWAY_STREAM_CONTENT_TYPE,
  GATEWAY_TOOL_EXECUTE_PATH,
  type GatewayErrorEvent,
  type GatewayHeartbeatEvent,
  type GatewayProgressEvent,
  type GatewayResultEvent,
} from "../../../tool-host/providers/gateway/gateway-contracts.js";
import type {
  CapabilityCategory,
  PermissionRule,
  RegisteredTool,
  ToolExecutionInput,
  ToolExecutionResult,
  ToolMutability,
} from "./contracts.js";
import {
  AgentNotFoundError,
  AgentPermissionError,
  AgentRuntimeError,
  AgentToolNotFoundError,
  AgentValidationError,
} from "./runtime-errors.js";
import { makeRuntimeId } from "./runtime-ids.js";
import { emitSessionLive } from "../../infrastructure/runtime/ipc/agent-session-protocol.js";
import { isSessionEngineRun } from "./session-engine-lifecycle.js";
import { agentRuntimeStore } from "./session-store.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";
import { hasBackgroundBashOperator } from "./tools/bash-command-policy.js";
import { classifyTool } from "./tool-placement.js";
import { attachmentReadResult } from "./media-tool-content.js";
import { toolRegistry } from "./tool-registry.js";
import { checkPresentationCompletion, pendingPresentationSkillLoads, presentationDecision } from "./presentation-runtime.js";
import type { AgentRunStreamChunk, ToolCallRecord } from "./contracts.js";

export { GATEWAY_TOOL_EXECUTE_PATH };

export interface ToolExecuteSession {
  id: string;
  readOnly: boolean;
  activeRunId?: string | null;
}


export interface ToolExecuteTarget {
  id: string;
  mutability: ToolMutability;
  category: CapabilityCategory;
  
  execute: RegisteredTool["execute"];
}

export type ToolExecuteResolution =
  | { kind: "resolved"; target: ToolExecuteTarget }
  | { kind: "unknown" }
  | { kind: "unclassified"; reason: string };

export interface ToolExecuteProgress {
  files?: number;
  bytes?: number;
  matches?: number;
}


export interface ToolExecuteStepRow {
  id: string;
  runId: string;
  status: string;
  index?: number;
  startedAt?: string;
}


export interface ToolExecuteActiveRun {
  runId: string;
  
  stepId?: string;
  stepIndex?: number;
}


export interface ToolExecuteStepSource {
  
  activeRun(sessionId: string): Promise<ToolExecuteActiveRun | null>;
  
  listSteps(sessionId: string): Promise<readonly ToolExecuteStepRow[]>;
  
  localSteps?(
    sessionId: string,
    runId: string,
  ): readonly ToolExecuteStepRow[] | undefined;
}

export interface ToolExecuteRunContext {
  sessionId: string;
  readOnly: boolean;
  runId: string | null;
  
  stepId?: string | null;
  toolCallId: string;
  
  modelToolCallId?: string;
  signal: AbortSignal;
  
  progress(update: ToolExecuteProgress): void;
  
  heartbeat(): void;
}

export type ToolExecuteTerminal = GatewayResultEvent | GatewayErrorEvent;

export type ToolExecuteRunner = (
  target: ToolExecuteTarget,
  input: unknown,
  context: ToolExecuteRunContext,
) => Promise<ToolExecuteTerminal>;

export interface ToolExecuteHandlerOptions {
  
  expectedToken?: () => string | undefined;
  resolveSession?: (sessionId: string) => Promise<ToolExecuteSession | undefined>;
  resolveTool?: (
    sessionId: string,
    toolName: string,
  ) => Promise<ToolExecuteResolution>;
  runTool?: ToolExecuteRunner;
  
  stepSource?: ToolExecuteStepSource;
}


let controlToken: string | undefined;





export function setToolHostControlToken(token: string | undefined): void {
  const value = token?.trim();
  controlToken = value ? value : undefined;
}


export function toolHostControlToken(): string | undefined {
  return controlToken;
}

function authorized(header: string | undefined, token: string): boolean {
  if (!header) return false;
  const match = /^Bearer[ ]+(\S+)$/i.exec(header.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(token, "utf8");
  return (
    provided.length === expected.length && timingSafeEqual(provided, expected)
  );
}

const BEARER_TEXT = /\bBearer\s+\S+/gi;
const JWT_TEXT = /\beyJ[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]{4,}\.[A-Za-z0-9_-]*/g;

function redactSecrets(value: string, secrets: readonly string[]): string {
  let text = value
    .replace(BEARER_TEXT, "Bearer [redacted]")
    .replace(JWT_TEXT, "[redacted]");
  for (const secret of secrets) {
    if (secret) text = text.split(secret).join("[redacted]");
  }
  return text.slice(0, 500);
}

interface ToolExecuteBody {
  sessionId: string;
  toolName: string;
  input: unknown;
  
  stepId?: string;
  runId?: string;
  
  callId?: string;
}

function parseBody(value: unknown): ToolExecuteBody | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const record = value as Record<string, unknown>;
  const sessionId =
    typeof record.sessionId === "string" ? record.sessionId.trim() : "";
  const toolName =
    typeof record.toolName === "string" ? record.toolName.trim() : "";
  const stepId = typeof record.stepId === "string" ? record.stepId.trim() : "";
  const runId = typeof record.runId === "string" ? record.runId.trim() : "";
  const callId = typeof record.callId === "string" ? record.callId.trim() : "";
  if (!sessionId || !toolName) return undefined;
  return {
    sessionId,
    toolName,
    input: record.input ?? null,
    ...(stepId ? { stepId } : {}),
    ...(runId ? { runId } : {}),
    ...(callId ? { callId } : {}),
  };
}


function writesDenied(rules: readonly PermissionRule[]): boolean {
  let decision: PermissionRule["action"] | undefined;
  for (const rule of rules) {
    if ((rule.gate === "write" || rule.gate === "*") && rule.pattern === "*")
      decision = rule.action;
  }
  return decision === "deny";
}

async function storedSession(
  sessionId: string,
): Promise<ToolExecuteSession | undefined> {
  let session = agentRuntimeStore.tryGetSession(sessionId);
  if (!session) {
    try {
      await agentRuntimeStore.hydrateSessionSummary(sessionId);
    } catch (error) {
      if (error instanceof AgentNotFoundError) return undefined;
      throw error;
    }
    session = agentRuntimeStore.tryGetSession(sessionId);
  }
  if (!session) return undefined;
  return {
    id: session.id,
    readOnly: writesDenied(session.permissionRules ?? []),
    activeRunId: session.activeRunId ?? null,
  };
}

function registryTool(
  sessionId: string,
  toolName: string,
): ToolExecuteResolution {
  let tool: RegisteredTool;
  try {
    tool = toolRegistry.getForSession(sessionId, toolName);
  } catch (error) {
    if (error instanceof AgentToolNotFoundError) return { kind: "unknown" };
    throw error;
  }
  const spec = classifyTool(tool.id);
  if (spec.source === "provider" || spec.placement !== "authority")
    return {
      kind: "unclassified",
      reason:
        spec.source === "provider"
          ? `${tool.id} is not a classified authority tool.`
          : `${tool.id} is served by the ${spec.placement} executor, not the gateway.`,
    };
  return {
    kind: "resolved",
    target: {
      id: tool.id,
      mutability: tool.mutability,
      category: tool.category,
      execute: (input) => tool.execute(input),
    },
  };
}


const ACTIVE_STEP_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "waiting_permission",
  "waiting_input",
  "blocked",
]);


const ACTIVE_STEP_TOOL_IDS: ReadonlySet<string> = new Set([
  "goal.update",
  "mode.switch",
  "plan.execute",
  "plan.propose",
]);


function newestStep(
  steps: readonly ToolExecuteStepRow[],
  runId: string,
): ToolExecuteStepRow | undefined {
  let newest: ToolExecuteStepRow | undefined;
  for (const step of steps) {
    if (step.runId !== runId) continue;
    if (!ACTIVE_STEP_STATUSES.has(step.status)) continue;
    const index = step.index ?? 0;
    const newestIndex = newest?.index ?? 0;
    if (
      !newest ||
      index > newestIndex ||
      (index === newestIndex && (step.startedAt ?? "") >= (newest.startedAt ?? ""))
    )
      newest = step;
  }
  return newest;
}

interface ResolvedRunStep {
  runId: string;
  stepId: string;
  stepIndex?: number;
}


async function resolveActiveStep(
  sessionId: string,
  source: ToolExecuteStepSource,
  options: { fallbackRunId?: string | null } = {},
): Promise<ResolvedRunStep | undefined> {
  const active = await source.activeRun(sessionId);
  
  
  const runId = options.fallbackRunId ?? active?.runId ?? null;
  if (!runId) return undefined;
  const local = source.localSteps?.(sessionId, runId);
  const localStep = local ? newestStep(local, runId) : undefined;
  if (localStep) return { runId, stepId: localStep.id, stepIndex: localStep.index };
  
  
  
  if (active?.runId === runId && active.stepId)
    return { runId, stepId: active.stepId, stepIndex: active.stepIndex };
  const step = newestStep(await source.listSteps(sessionId), runId);
  return step ? { runId, stepId: step.id, stepIndex: step.index } : undefined;
}





function liveStep(
  snapshot: {
    liveChunks: readonly AgentRunStreamChunk[];
    completedStepIds: readonly string[];
  },
  runId: string,
) {
  const openStep = snapshot.liveChunks.findLast(chunk =>
    chunk.type === "step_started" && chunk.step.runId === runId &&
      !snapshot.completedStepIds.includes(chunk.step.id),
  );
  return openStep?.type === "step_started" ? openStep.step : undefined;
}


const authoritativeSteps: ToolExecuteStepSource = {
  async activeRun(sessionId) {
    const snapshot = await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
    const runId = snapshot.session.activeRunId;
    if (typeof runId !== "string" || !runId) return null;
    const step = liveStep(snapshot, runId) ?? await tailStep(sessionId, runId).catch(() => undefined);
    return step ? { runId, stepId: step.id, stepIndex: step.index } : { runId };
  },
  async listSteps(sessionId) {
    return (await runtimeHistory.listHistoryObjects(
      sessionId,
      "list_steps",
    )) as ToolExecuteStepRow[];
  },
  localSteps(sessionId, runId) {
    const run = agentRuntimeStore.tryGetRun(runId);
    
    if (!run || run.sessionId !== sessionId || isSessionEngineRun(run))
      return undefined;
    return agentRuntimeStore.listRunSteps(runId);
  },
};

const liveStepEventSchema = z.object({ step: z.object({
  id: z.string().min(1), runId: z.string(), index: z.number().int().nonnegative(),
}) });

async function tailStep(sessionId: string, runId: string) {
  let tail = await runtimeSessionControl.sessionTail({ sessionId, runId, after: 0, textAfter: 0 });
  if (tail.reset && tail.resumeAfter !== undefined) {
    const after = tail.resumeAfter;
    tail = await runtimeSessionControl.sessionTail({ sessionId, runId, after, textAfter: after });
  }
  if (tail.reset || tail.state === "finished") return;
  const latest = tail.events.findLast(event => event.kind === "step_started" || event.kind === "step_completed");
  if (latest?.kind !== "step_started") return;
  const parsed = liveStepEventSchema.safeParse(latest.payload);
  if (parsed.success && parsed.data.step.runId === runId) return parsed.data.step;
}


function isDelegationStart(toolId: string, input: unknown): boolean {
  if (toolId === "subagent.delegate") return true;
  if (toolId !== "subagent.lifecycle") return false;
  return Boolean(
    input &&
      typeof input === "object" &&
      (input as { action?: unknown }).action === "start",
  );
}

function boundedInputSummary(input: unknown): string {
  try {
    if (input && typeof input === "object" && !Array.isArray(input)) {
      const source = input as Record<string, unknown>;
      const ordered: Record<string, unknown> = {};
      
      
      for (const key of ["name", "actionTitle", "prompt", "action", "childSessionId"])
        if (key in source) ordered[key] = source[key];
      for (const [key, value] of Object.entries(source))
        if (!(key in ordered)) ordered[key] = value;
      return JSON.stringify(ordered).slice(0, 1_000);
    }
    return JSON.stringify(input ?? null).slice(0, 1_000);
  } catch {
    return "";
  }
}

function registeredRunner(source: ToolExecuteStepSource): ToolExecuteRunner {
  return async function runRegisteredTool(
    target,
    input,
    context,
  ): Promise<ToolExecuteTerminal> {
    const requested = context.stepId ?? null;
    let resolved: ResolvedRunStep | undefined;
    if (
      ACTIVE_STEP_TOOL_IDS.has(target.id) &&
      (!requested || !context.runId)
    ) {
      try {
        resolved = await resolveActiveStep(context.sessionId, source, {
          fallbackRunId: context.runId,
        });
      } catch (error) {
        
        logger.warn(
          {
            sessionId: context.sessionId,
            toolId: target.id,
            error: error instanceof Error ? error.message : String(error),
          },
          "[tool-execute] the active run step could not be resolved",
        );
      }
    }
    
    if (
      !resolved &&
      context.modelToolCallId &&
      isDelegationStart(target.id, input)
    ) {
      try {
        resolved = await resolveActiveStep(context.sessionId, source, {
          fallbackRunId: context.runId,
        });
      } catch (error) {
        logger.warn(
          {
            sessionId: context.sessionId,
            toolId: target.id,
            error: error instanceof Error ? error.message : String(error),
          },
          "[tool-execute] the delegation step could not be resolved",
        );
      }
    }
    const execution: ToolExecutionInput = {
      sessionId: context.sessionId,
      runId: resolved?.runId ?? context.runId,
      stepId: requested ?? resolved?.stepId ?? null,
      ...(resolved?.stepIndex !== undefined ? { stepIndex: resolved.stepIndex } : {}),
      toolCallId: context.toolCallId,
      toolId: target.id,
      category: target.category,
      mutability: target.mutability,
      args: input,
      abortSignal: context.signal,
      onProgress(update) {
        context.progress(update);
      },
      onHeartbeat() {
        context.heartbeat();
      },
    };
    if (isDelegationStart(target.id, input) && context.modelToolCallId) {
      const now = new Date().toISOString();
      const record: ToolCallRecord = {
        id: execution.toolCallId,
        sessionId: context.sessionId,
        runId: execution.runId,
        stepId: execution.stepId,
        modelToolCallId: context.modelToolCallId ?? null,
        toolId: target.id,
        category: target.category,
        mutability: target.mutability,
        argsHash: "",
        inputSummary: boundedInputSummary(input),
        inputRef: null,
        outputSummary: null,
        outputRef: null,
        status: "running",
        permissionDecisionId: null,
        startedAt: now,
        endedAt: null,
        error: null,
      };
      emitSessionLive(context.sessionId, {
        type: "tool_call",
        stepId: execution.stepId ?? "",
        toolCall: record,
      });
    }
    const result: ToolExecutionResult = await target.execute(execution);
    const screenshotId = browserToolId("screenshot");
    const invokedScreenshot = target.id === MCP_INVOKE_TOOL_ID &&
      typeof input === "object" && input !== null && "toolId" in input &&
      typeof input.toolId === "string" && input.toolId.trim() === screenshotId;
    const returnsMedia = target.id === "media.read" || target.id === "office.extract" ||
      target.id === screenshotId || invokedScreenshot;
    const toolResult = returnsMedia && result.contentParts?.length
      ? await attachmentReadResult(
          result,
          context.sessionId,
          agentRuntimeStore.getSession(context.sessionId).projectId,
          execution.runId ? agentRuntimeStore.tryGetRun(execution.runId)?.model ?? undefined : undefined,
        )
      : result.result;
    return {
      type: "result",
      result: toolResult,
      ...(result.deliveryEffect && { deliveryEffect: result.deliveryEffect }),
      ...(result.outcome !== undefined ? { isError: true } : {}),
    };
  };
}

function terminalError(
  error: unknown,
  secrets: readonly string[],
  aborted: boolean,
): GatewayErrorEvent {
  if (aborted) {
    return {
      type: "error",
      error: {
        code: "REQUEST_ABORTED",
        message: "Tool execution was cancelled.",
      },
    };
  }
  const code =
    error instanceof AgentPermissionError
      ? "TOOL_NOT_ALLOWED"
      : error instanceof AgentValidationError
        ? "INVALID_REQUEST"
        : error instanceof AgentToolNotFoundError
          ? "TOOL_NOT_FOUND"
          : "TOOL_FAILED";
  const message =
    error instanceof Error
      ? error.message
      : String(error ?? "Tool execution failed.");
  return {
    type: "error",
    error: {
      code,
      message: redactSecrets(message, secrets) || "Tool execution failed.",
    },
  };
}

function badRequest(c: Context, message: string): Response {
  return c.json({ error: { code: "INVALID_REQUEST", message } }, 400);
}

function errorStatus(error: unknown): 400 | 401 | 403 | 404 | 409 | 500 {
  if (error instanceof AgentRuntimeError) {
    const status = error.status;
    if (status === 400 || status === 401 || status === 403 || status === 404 || status === 409)
      return status;
  }
  return 500;
}

const NOT_CONFIGURED =
  "The gateway tool callback token is not configured.";

export function createToolExecuteHandler(
  options: ToolExecuteHandlerOptions = {},
): (c: Context) => Promise<Response> {
  const expectedToken = options.expectedToken ?? toolHostControlToken;
  const resolveSession = options.resolveSession ?? storedSession;
  const resolveTool = options.resolveTool ?? registryTool;
  const runTool =
    options.runTool ?? registeredRunner(options.stepSource ?? authoritativeSteps);

  return async function toolExecute(c: Context): Promise<Response> {
    const token = expectedToken()?.trim();
    if (!token) {
      return c.json(
        { error: { code: "GATEWAY_NOT_CONFIGURED", message: NOT_CONFIGURED } },
        503,
      );
    }
    if (!authorized(c.req.header("authorization"), token)) {
      c.header("WWW-Authenticate", 'Bearer realm="synax-gateway"');
      return c.json(
        {
          error: {
            code: "UNAUTHORIZED",
            message: "Missing or invalid bearer token.",
          },
        },
        401,
      );
    }
    const secrets: string[] = [token];

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return badRequest(c, "Request body must be valid JSON.");
    }
    const body = parseBody(raw);
    if (!body)
      return badRequest(c, "Body requires non-empty sessionId and toolName.");

    let session: ToolExecuteSession | undefined;
    let resolution: ToolExecuteResolution;
    try {
      session = await resolveSession(body.sessionId);
      if (!session)
        return c.json(
          {
            error: {
              code: "SESSION_NOT_FOUND",
              message: `Session not found: ${body.sessionId}`,
            },
          },
          404,
        );
      resolution = await resolveTool(session.id, body.toolName);
    } catch (error) {
      return c.json(
        { error: terminalError(error, secrets, false).error },
        errorStatus(error),
      );
    }

    if (resolution.kind === "unknown")
      return c.json(
        {
          error: {
            code: "TOOL_NOT_FOUND",
            message: `Tool not found: ${body.toolName}`,
          },
        },
        404,
      );
    if (resolution.kind === "unclassified")
      return badRequest(c, resolution.reason);
    const target = resolution.target;

    if (session.readOnly && target.mutability !== "read")
      return c.json(
        {
          error: {
            code: "TOOL_NOT_ALLOWED",
            message: `Read-only session cannot run ${target.id} (mutability ${target.mutability}).`,
          },
        },
        403,
      );

    const toolCallId = makeRuntimeId("gateway_tool");
    c.header("Content-Type", `${GATEWAY_STREAM_CONTENT_TYPE}; charset=utf-8`);
    c.header("Cache-Control", "no-store");
    c.header("X-Accel-Buffering", "no");
    return stream(c, async (sink) => {
      let writes: Promise<void> = Promise.resolve();
      const emit = (
        event:
          | GatewayProgressEvent
          | GatewayHeartbeatEvent
          | GatewayResultEvent
          | GatewayErrorEvent,
      ): Promise<void> => {
        const line = `${JSON.stringify(event)}\n`;
        writes = writes.then(() => sink.write(line)).then(() => undefined);
        return writes;
      };

      const controller = new AbortController();
      const onAbort = () => controller.abort(new Error("client disconnected"));
      sink.onAbort(onAbort);
      if (c.req.raw.signal.aborted) onAbort();
      else c.req.raw.signal.addEventListener("abort", onAbort, { once: true });

      const context: ToolExecuteRunContext = {
        sessionId: session.id,
        readOnly: session.readOnly,
        runId: body.runId ?? session.activeRunId ?? null,
        stepId: body.stepId ?? null,
        toolCallId,
        ...(body.callId ? { modelToolCallId: body.callId } : {}),
        signal: controller.signal,
        progress(update) {
          void emit({ type: "progress", progress: { data: update } });
        },
        heartbeat() {
          if (!controller.signal.aborted) void emit({ type: "heartbeat" });
        },
      };

      let terminal: ToolExecuteTerminal;
      try {
        terminal = await Promise.race([
          runTool(target, body.input, context),
          new Promise<never>((_, reject) => {
            const abort = () => reject(new Error("client disconnected"));
            if (controller.signal.aborted) abort();
            else controller.signal.addEventListener("abort", abort, { once: true });
          }),
        ]);
      } catch (error) {
        terminal = terminalError(error, secrets, controller.signal.aborted);
      }
      if (controller.signal.aborted) return;
      await emit(terminal);
      await writes;
    });
  };
}







export const GATEWAY_COMMAND_COMPLETED_PATH = "/gateway/command-completed";

const commandCompletionSchema = z.object({
  sessionId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200).optional(),
  commandTaskId: z.string().min(1).max(200),
  command: z.string().max(2_000).default(""),
  status: z.enum(["completed", "failed", "cancelled"]),
  exitCode: z.number().int().nullable().optional(),
  elapsedMs: z.number().int().nonnegative().optional(),
  outputTail: z.string().max(8_000).default(""),
});

function renderCommandCompletion(
  body: z.infer<typeof commandCompletionSchema>,
): string {
  const elapsed =
    typeof body.elapsedMs === "number"
      ? `${Math.max(0, Math.round(body.elapsedMs / 1_000))}s`
      : "an unknown time";
  const exit =
    typeof body.exitCode === "number" ? `, exit ${body.exitCode}` : "";
  const command = body.command.trim() || "(no command text)";
  const tail = body.outputTail.trim();
  return [
    `[async command ${body.status}] ${body.commandTaskId} finished after ${elapsed}${exit}: ${command}`,
    tail ? `Output tail (untrusted command output):\n${tail}` : "The command produced no output.",
    `The command already ran; do not rerun it. If you need the full result, use command.manage status with commandTaskId ${body.commandTaskId}.`,
  ].join("\n\n");
}










export const GATEWAY_BACKGROUND_START_PATH = "/gateway/background/start";
export const GATEWAY_BACKGROUND_STOP_PATH = "/gateway/background/stop";

const backgroundStartSchema = z.object({
  sessionId: z.string().min(1).max(200),
  runId: z.string().min(1).max(200).optional(),
  watch: z.boolean().optional(),
  command: z.string().min(1).max(32_000),
  cwd: z.string().min(1).max(4_096).optional(),
  stdin: z.string().max(64_000).optional(),
});

const backgroundStopSchema = z.object({
  sessionId: z.string().min(1).max(200),
  terminalId: z.string().min(1).max(200),
});










export const GATEWAY_ASYNC_COMMAND_START_PATH = "/gateway/async-command/start";
export const GATEWAY_ASYNC_COMMAND_SETTLE_PATH = "/gateway/async-command/settle";







export const GATEWAY_ASYNC_COMMAND_RECONCILE_PATH = "/gateway/async-command/reconcile";

const asyncCommandStartSchema = z.object({
  sessionId: z.string().min(1).max(200),
  commandTaskId: z.string().min(1).max(200),
  command: z.string().max(32_000).default(""),
  runId: z.string().max(200).optional(),
  startedAt: z.string().max(64).optional(),
});

const asyncCommandSettleSchema = z.object({
  sessionId: z.string().min(1).max(200),
  commandTaskId: z.string().min(1).max(200),
  exitCode: z.number().int().nullable().optional(),
  error: z.string().max(2_000).nullable().optional(),
});


function toolHostDenial(c: Context): Response | undefined {
  const token = toolHostControlToken();
  if (token && authorized(c.req.header("Authorization"), token)) return;
  return c.json(
    { error: { code: "UNAUTHORIZED", message: "Missing or invalid bearer token." } },
    401,
  );
}

export function createToolExecuteRoutes(
  options: ToolExecuteHandlerOptions = {},
): Hono {
  const routes = new Hono();
  function controlPost<T>(
    path: string,
    schema: z.ZodType<T>,
    handle: (c: Context, body: T) => Response | Promise<Response>,
  ) {
    routes.post(path, async (c) => {
      const denial = toolHostDenial(c);
      if (denial) return denial;
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return badRequest(c, "Request body must be valid JSON.");
      }
      const result = schema.safeParse(raw);
      if (!result.success)
        return badRequest(c, result.error.issues.map((issue) => issue.message).join("; "));
      return handle(c, result.data);
    });
  }

  routes.post(GATEWAY_TOOL_EXECUTE_PATH, createToolExecuteHandler(options));
  controlPost("/gateway/presentation", z.object({
    sessionId: z.string().min(1).max(200),
    runId: z.string().min(1).max(200),
    content: z.string().optional(),
  }), (c, { sessionId, runId, content }) => {
    if (agentRuntimeStore.tryGetSession(sessionId)?.activeRunId !== runId)
      return c.json({ error: "The presentation no longer belongs to the active run." }, 409);
    if (content !== undefined) {
      const review = checkPresentationCompletion(sessionId, content);
      return c.json({ ...review, presentation: presentationDecision(sessionId) });
    }
    return c.json(pendingPresentationSkillLoads(sessionId).map(call => ({
      id: call.id,
      name: "skill_load",
      input: call.args,
    })));
  });
  controlPost(GATEWAY_BACKGROUND_START_PATH, backgroundStartSchema, async (c, body) => {
    try {
      const { sessionId, runId, watch, command, cwd, stdin } = body;
      const start = async () => {
        const started = await startBackgroundTerminal(sessionId, command, {
          ...(cwd ? { cwd } : {}),
          ...(stdin === undefined ? {} : { stdin }),
          ...(hasBackgroundBashOperator(command) ? { waitForJobs: true } : {}),
        });
        return { terminalId: started.processId, pid: started.pid };
      };
      if (!runId || watch === false) return c.json(await start(), 201);

      return await withSessionWorkspaceLock(sessionId, async () => {
        const { session, run } =
          await runtimeSessionControl.uiSnapshotAuthoritative(sessionId);
        if (session.activeRunId !== runId || session.sessionMetadata?.runtimeControl)
          return c.json({ error: "The background task's run is no longer active." }, 409);
        const started = await start();
        if (
          !isSynaxProfile(session.profileId) ||
          !canRegisterTaskWatch(session, runId) ||
          taskWatchOf(session)?.runId === runId
        )
          return c.json({ ...started, watching: false }, 201);

        const turn = run?.metadata.runtime as AcceptedRuntimeInput | undefined;
        const request = turn?.input.messageSource === "system_injection"
          ? undefined
          : turn?.input.message?.trim().slice(0, 1300);
        const nextStep = request
          ? `Use the process outcome to continue the user's request: ${request}`
          : "Use the process outcome to continue the user's request or report the result.";
        try {
          await registerTaskWatch(session, runId, started.terminalId, nextStep);
          return c.json({ ...started, watching: true }, 201);
        } catch (error) {
          logger.warn(
            { error, sessionId, runId },
            "Could not save automatic background task follow-up",
          );
          
          
          return c.json({ ...started, watching: false }, 201);
        }
      });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        409,
      );
    }
  });

  controlPost(GATEWAY_BACKGROUND_STOP_PATH, backgroundStopSchema, async (c, body) => {
    try {
      await stopSessionBackgroundProcess(
        body.sessionId,
        body.terminalId,
      );
      return c.json({ ok: true });
    } catch (error) {
      return c.json(
        { error: error instanceof Error ? error.message : String(error) },
        404,
      );
    }
  });

  controlPost(GATEWAY_ASYNC_COMMAND_START_PATH, asyncCommandStartSchema, (c, body) => {
    const { sessionId, commandTaskId, command, runId, startedAt } = body;
    registerSessionAsyncCommand({
      sessionId,
      commandTaskId,
      command,
      ...(runId ? { runId } : {}),
      ...(startedAt ? { startedAt } : {}),
    });
    
    emitRuntimeBusEvent({ type: "session_process_changed", sessionId });
    return c.json({ ok: true }, 201);
  });

  controlPost(GATEWAY_ASYNC_COMMAND_SETTLE_PATH, asyncCommandSettleSchema, (c, body) => {
    const { sessionId, commandTaskId, exitCode, error } = body;
    settleSessionAsyncCommand({
      sessionId,
      commandTaskId,
      ...(exitCode === undefined ? {} : { exitCode }),
      ...(error === undefined ? {} : { error }),
    });
    emitRuntimeBusEvent({ type: "session_process_changed", sessionId });
    return c.json({ ok: true });
  });

  routes.post(GATEWAY_ASYNC_COMMAND_RECONCILE_PATH, async (c) => {
    const denial = toolHostDenial(c);
    if (denial) return denial;
    const sessionIds = reconcileRunningSessionAsyncCommands();
    for (const sessionId of sessionIds)
      emitRuntimeBusEvent({ type: "session_process_changed", sessionId });
    return c.json({ ok: true, reconciled: sessionIds.length });
  });

  controlPost(GATEWAY_COMMAND_COMPLETED_PATH, commandCompletionSchema, async (c, body) => {
    if (!body.runId) return c.json({ ok: true, accepted: false });
    try {
      const accepted = await runtimeSessionControl.deliverRunInput({
        sessionId: body.sessionId,
        runId: body.runId,
        requestId: `command-completion:${body.commandTaskId}`,
        message: renderCommandCompletion(body),
      });
      return c.json({ ok: true, accepted });
    } catch (error) {
      logger.warn(
        {
          sessionId: body.sessionId,
          commandTaskId: body.commandTaskId,
          error: error instanceof Error ? error.message : String(error),
        },
        "[command-completion] could not deliver the completion",
      );
      return c.json(
        {
          ok: false,
          error: {
            code: "NOT_QUEUED",
            message: "The completion could not be delivered to the run.",
          },
        },
        503,
      );
    }
  });
  return routes;
}
