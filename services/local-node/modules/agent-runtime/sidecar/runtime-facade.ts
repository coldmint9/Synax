import { appendHistoryPayload } from "./history-upload.js";
import { boundHistoryEntity, HISTORY_ENTITY_BUDGET, measureEntity } from "./history-entity-budget.js";
import { sessionEntityBudget } from "./history-entity-assets.js";
import { capTerminalOutputTail, terminalWriteKey, terminalWriteMemo } from "../terminal-history.js";


const TERMINAL_HISTORY_ROWS = 50;
import { boundedStreamChunk } from "../runtime-stream-projection.js";
import { createHash, randomUUID } from "node:crypto";
import {
  decodeRuntimeRecordState,
  decodeUiSnapshot,
  type RuntimeRecordState,
} from "../../../../../packages/runtime-protocol/stream.js";
import {
  isMultiRequestUsage,
  recordedUsageRequests,
} from "../../../infrastructure/llm-runtime/usage.js";
import { logger } from "../../../infrastructure/runtime/logger.js";
import { runtimeControlClient, runtimeDataClient } from "../../../infrastructure/runtime/ipc/sidecar-connection.js";
import { decodeSidecarJson } from "../../../infrastructure/runtime/ipc/sidecar-json.js";
import { RuntimeAssetRepository } from "./runtime-asset-repository.js";
import type { ContextComposition } from "../context-composition.js";
import { countUserInputs, type AnalyticsModelUsage } from "../analytics-projection.js";
import { measuredTokenTotal, recordedUsageModel, SessionUsageAccumulator, stepReceipts } from "../usage-projection.js";
import type {
  AgentRun,
  AgentRunStep,
  AgentRunStreamChunk,
  AgentRuntimeMessage,
  AgentSession,
  StreamTurnRequest,
  RuntimeEvent,
  ToolCallRecord,
} from "../contracts.js";
import {
  coveredDurationMs,
  openSpan,
  stepExecutionSpans,
  type TimeSpan,
} from "../step-execution-time.js";
import type { AcceptedRuntimeInput } from "../run-admission.js";
import { AgentRuntimeError, AgentValidationError } from "../runtime-errors.js";
import { storedTurnReferences } from "../turn-reference-metadata.js";
import { agentRuntimeStore } from "../session-store.js";
import { goalStopPatch } from "../goal-runtime.js";
import { isChatSessionId } from "../session-scope.js";
import {
  RuntimeSidecarClient,
  RuntimeSidecarError,
  PROJECTION_MISSING,
  SESSION_UNAVAILABLE,
  isSessionManagementOperation,
  isSidecarNotReady,
  type SessionBackgroundActivity,
  type SessionMaintenance,
  type SessionTailInput,
} from "./sidecar-client.js";
import { readStorageUpgradeStatus } from './storage-upgrade.js';
import type { SessionRepairResult, StorageUpgradeStatus } from './sidecar-protocol.js';
import {
  canDeferCommit,
  HistoryCommitAbandonedError,
  HistoryCommitBatcher,
  type HistoryCommitBatcherOptions,
  type HistoryCommitDegradation,
  type HistoryEntity,
} from "./history-commit-batcher.js";
import { executeControlCommand, withSessionRevision } from './control-commands.js';
import { historyPages, hydrateHistoryValues, readHistoryList, readSessionList } from './history-pages.js';
import { fileCommand, pendingRuntimeFiles, FILE_EXCLUSIONS, type RuntimeFileChange, type RuntimeFileConflict } from '../runtime-files.js';
export type RuntimeSidecarStreamMode = "authoritative";


export type SessionExistence = "present" | "pending" | "deleted";


type SessionBadgeRow = Pick<AgentSession,
  'id' | 'projectId' | 'profileId' | 'status' | 'updatedAt' | 'parentSessionId' | 'blockedReason' | 'sessionMetadata'>;







const SESSION_EXISTENCE_WAIT_MS = 200;
const SESSION_EXISTENCE_STEP_MS = 40;










export const STARTUP_RETRY_DELAYS_MS: readonly number[] = [100, 200, 400, 800, 1600, 1600, 1600, 1600, 1600];
export const STARTUP_RETRY_BUDGET_MS = 10_000;


export interface RuntimeFacadeStartupRetryOptions {
  delaysMs?: readonly number[];
  budgetMs?: number;
  now?: () => number;
  sleep?: (milliseconds: number) => Promise<void>;
}

const HISTORY_ENTITY_PAGE_BYTES = 768 * 1024;




const HISTORY_PUBLISH_OPERATIONS = new Set([
  "append_entities",
  "append_entities_blob",
  "put_blob_chunk",
  "put_blob_manifest",
  "delete_blob",
  "put_object",
  "write_root",
  "maintain_history_outbox",
]);

const PROJECTION_FREE_CONTROL_OPERATIONS = new Set([
  "execution_check", "execution_close", "stop_begin", "stop_unconfirmed", "resume", "lease_open", "lease_close",
  
  "session_tail",
  
  "session_policy",
]);


function isSessionUnavailable(error: unknown): boolean {
  return error instanceof RuntimeSidecarError && error.code === SESSION_UNAVAILABLE;
}


function isProjectionMissing(error: unknown): boolean {
  return error instanceof RuntimeSidecarError && error.code === PROJECTION_MISSING;
}














function emptyControlState(): Record<string, unknown> {
  return { permissions: [], runtimeControl: null, executionLease: null, processLeases: [] };
}

function streamMode(): RuntimeSidecarStreamMode {
  return "authoritative";
}
let historyReadSequence = 0;
const historyReadRequest = (operation: string, sessionId: string) =>
  `history-read:${operation}:${sessionId}:${++historyReadSequence}`;
export interface RuntimeAdmissionInput {
  sessionId: string;
  run: AgentRun;
  runtime: AcceptedRuntimeInput;
}
export interface RuntimeStreamInput {
  sessionId: string;
  runId: string;
  producerId: string;
  producerSequence: number;
  epoch: number;
  revision: number;
  chunks: unknown[];
  state: RuntimeRecordState;
}






export const SESSION_PROTOCOL_VERSION = 1;

export type SessionSubmitMode = "new" | "resume" | "continue";

export interface SessionSubmitInput {
  references?: import("../turn-reference-state.js").TurnReference[];
  message: string;
  
  contentParts?: unknown[];
  
  messageSource?: "user" | "system_injection";
  model?: string;
  reasoningEffort?: string;
}





export interface SessionSubmitProvider {
  apiFormat: string;
  baseUrl?: string;
  model: string;
  apiKey?: string;
  imageInput?: { mediaTypes: string[]; maxFileBytes: number };
  [field: string]: unknown;
}

export interface SessionSubmitPolicy {
  workspaceRoot: string;
  
  access?: "readOnly" | "workspaceWrite";
  




  unrestricted?: boolean;
  
  approval?: "never" | "onRisk" | "always";
  




  unattended?: boolean;
  






  answerable?: boolean;
  



  rules?: SessionSubmitApprovalRule[];
}

export interface SessionSubmitApprovalRule {
  
  pattern: string;
  action: "allow" | "ask" | "deny";
}

export interface SessionSubmitContext {
  systemPrompt?: string;
  
  runtimeReminder?: string;
  beforeModelTools?: Array<{ id: string; name: string; input: unknown }>;
  retainedSkills?: Record<string, string>;
  prompt?: unknown[];
  skills?: unknown[];
  memory?: Record<string, unknown>;
  flow?: { snapshot?: string };
  references?: unknown[];
}

export interface SessionSubmitTool {
  name: string;
  route: "native" | "rpc";
  description?: string;
  inputSchema?: Record<string, unknown>;
  
  modelSchema?: Record<string, unknown>;
  
  category?: string;
  
  mutability?: "read" | "write" | "task";
  





  idleTimeoutMs?: number;
}

export interface SessionSubmitRequest {
  sessionId: string;
  runId: string;
  requestId: string;
  
  protocolVersion: number;
  mode: SessionSubmitMode;
  input: SessionSubmitInput;
  provider: SessionSubmitProvider;
  contextPolicy?: import("../rust-agent-loop-client.js").RustAgentLoopProviderRequest["contextPolicy"];
  policy: SessionSubmitPolicy;
  context: SessionSubmitContext;
  tools: SessionSubmitTool[];
  persist: boolean;
  




  runDocument?: Record<string, unknown>;
  
  epoch?: number;
  
  revision?: number;
}

export interface SessionControlReceipt {
  sessionId: string;
  runId: string;
  loopId: string;
  accepted: boolean;
}

export interface SessionStopPayload {
  loopId: string;
}

export interface SessionControlError {
  code: string;
  message: string;
}






export interface SessionStopResult {
  ok: boolean;
}

export type SessionPermissionReply = "once" | "always" | "reject";

export interface SessionAnswerPermissionRequest {
  permissionId: string;
  reply: SessionPermissionReply;
  message?: string;
}

export interface SessionAnswerInteractionRequest {
  interactionId: string;
  
  revision?: number;
  reply: Record<string, unknown>;
}






export interface SessionAnswerReceipt {
  sessionId: string;
  runId: string;
  loopId: string;
  resumed: boolean;
  replayed?: boolean;
}







export class ReplayWindowExpired extends Error {
  constructor(readonly retainedFrom: number) {
    super(`replay cursor predates the retained window (from ${retainedFrom})`);
    this.name = "ReplayWindowExpired";
  }
}


export type RuntimeSessionTailState = "queued" | "streaming_text" | "working" | "waiting" | "finished";


export interface RuntimeSessionTailEvent {
  seq: number;
  kind: string;
  payload?: unknown;
}


export interface RuntimeSessionTailText {
  from: number;
  to: number;
  delta: string;
}


export interface RuntimeSessionTailSnapshot {
  runId: string;
  state: RuntimeSessionTailState;
  events: RuntimeSessionTailEvent[];
  text?: RuntimeSessionTailText;
  reset?: boolean;
  resumeAfter?: number;
}

const RUNTIME_SESSION_TAIL_STATES: ReadonlySet<string> = new Set([
  "queued",
  "streaming_text",
  "working",
  "waiting",
  "finished",
]);


function parseSessionTailSnapshot(value: unknown): RuntimeSessionTailSnapshot {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new AgentValidationError("Session tail payload is not an object.");
  const record = value as Record<string, unknown>;
  if (typeof record.runId !== "string" || !record.runId)
    throw new AgentValidationError("Session tail payload has no run id.");
  if (typeof record.state !== "string" || !RUNTIME_SESSION_TAIL_STATES.has(record.state))
    throw new AgentValidationError(`Session tail payload has an invalid state: ${String(record.state)}.`);
  if (!Array.isArray(record.events))
    throw new AgentValidationError("Session tail payload has no events array.");
  const events = record.events.map((item): RuntimeSessionTailEvent => {
    if (!item || typeof item !== "object" || Array.isArray(item))
      throw new AgentValidationError("Session tail event is not an object.");
    const { seq, kind, payload } = item as Record<string, unknown>;
    if (!Number.isSafeInteger(seq) || (seq as number) < 0)
      throw new AgentValidationError("Session tail event has an invalid seq.");
    if (typeof kind !== "string" || !kind)
      throw new AgentValidationError("Session tail event has an invalid kind.");
    return payload === undefined ? { seq: seq as number, kind } : { seq: seq as number, kind, payload };
  });
  let text: RuntimeSessionTailText | undefined;
  if (record.text !== undefined) {
    const candidate = record.text;
    if (!candidate || typeof candidate !== "object" || Array.isArray(candidate))
      throw new AgentValidationError("Session tail text is not an object.");
    const { from, to, delta } = candidate as Record<string, unknown>;
    if (!Number.isSafeInteger(from) || (from as number) < 0 || !Number.isSafeInteger(to) || (to as number) < (from as number))
      throw new AgentValidationError("Session tail text has an invalid range.");
    if (typeof delta !== "string")
      throw new AgentValidationError("Session tail text has no delta.");
    text = { from: from as number, to: to as number, delta };
  }
  if (record.reset !== undefined && typeof record.reset !== "boolean")
    throw new AgentValidationError("Session tail reset flag is not a boolean.");
  const { resumeAfter } = record;
  if (resumeAfter !== undefined &&
      (typeof resumeAfter !== "number" || !Number.isSafeInteger(resumeAfter) || resumeAfter < 0))
    throw new AgentValidationError("Session tail has an invalid resume cursor.");
  return {
    runId: record.runId,
    state: record.state as RuntimeSessionTailState,
    events,
    ...(text ? { text } : {}),
    ...(record.reset === true ? { reset: true } : {}),
    ...(resumeAfter === undefined ? {} : { resumeAfter }),
  };
}


type UiSnapshotPayload = {
  session: AgentSession;
  run: AgentRun | null;
  cursor: number;
  liveChunks: AgentRunStreamChunk[];
  completedStepIds: string[];
  queuedInputs?: unknown[];
  forceInjectItemId?: string | null;
};

export class RuntimeFacade {
  private requireClient(): RuntimeSidecarClient {
    const client = this.clientFactory();
    if (!client) throw new Error("Runtime sidecar client is not configured.");
    return client;
  }

  private readonly pendingHistoryWrites = new Map<string, Set<Promise<void>>>();
  private readonly inFlightHistoryReads = new Map<string, Promise<unknown[]>>();
  private readonly inFlightReads = new Map<string, Promise<unknown>>();
  private readonly historyCommits: HistoryCommitBatcher;
  private readonly assets: RuntimeAssetRepository;
  






  private startupState: 'pending' | 'ready' | 'failed' = 'pending';
  private readonly startupRetry: {
    delaysMs: readonly number[];
    budgetMs: number;
    now: () => number;
    sleep: (milliseconds: number) => Promise<void>;
  };
  constructor(
    private readonly clientFactory: () => RuntimeSidecarClient | null = runtimeDataClient,
    historyBatching: HistoryCommitBatcherOptions = {},
    startupRetry: RuntimeFacadeStartupRetryOptions = {},
  ) {
    this.assets = new RuntimeAssetRepository(clientFactory);
    this.startupRetry = {
      delaysMs: startupRetry.delaysMs ?? STARTUP_RETRY_DELAYS_MS,
      budgetMs: startupRetry.budgetMs ?? STARTUP_RETRY_BUDGET_MS,
      now: startupRetry.now ?? Date.now,
      sleep: startupRetry.sleep ?? ((milliseconds) => new Promise(resolve => setTimeout(resolve, milliseconds))),
    };
    this.historyCommits = new HistoryCommitBatcher(
      
      (sessionId, entities, ifAbsent) =>
        this.appendHistoryEntities(sessionId, entities, ifAbsent, false),
      {
        ...historyBatching,
        onError:
          historyBatching.onError ??
          ((sessionId, error) =>
            logger.warn(
              {
                sessionId,
                error: error instanceof Error ? error.message : String(error),
              },
              "[runtime-sidecar] deferred history commit failed",
            )),
        onAbandon: (degradation) => {
          logger.error(
            {
              sessionId: degradation.sessionId,
              lostEntities: degradation.lostEntities,
              entityIds: degradation.entityIds,
              error: degradation.lastError,
            },
            "[runtime-sidecar] deferred history commit abandoned; persisted history has a gap",
          );
          historyBatching.onAbandon?.(degradation);
        },
      },
    );
  }
  private async readOnce<T>(key: string, read: () => Promise<T>): Promise<T> {
    const existing = this.inFlightReads.get(key);
    if (existing) return existing as Promise<T>;
    const pending = read();
    this.inFlightReads.set(key, pending);
    try { return await pending; }
    finally { if (this.inFlightReads.get(key) === pending) this.inFlightReads.delete(key); }
  }
  












  private async startupRead<T>(read: () => Promise<T>): Promise<T> {
    const { delaysMs, budgetMs, now, sleep } = this.startupRetry;
    const startedAt = now();
    for (let attempt = 0; ; attempt++) {
      try {
        const value = await read();
        if (this.startupState === 'failed') {
          logger.info('[runtime-sidecar] runtime storage recovered; leaving startup retry');
        }
        this.startupState = 'ready';
        return value;
      } catch (error) {
        if (!isSidecarNotReady(error) || this.startupState !== 'pending') throw error;
        const elapsedMs = now() - startedAt;
        const delay = delaysMs[Math.min(attempt, delaysMs.length - 1)];
        if (attempt >= delaysMs.length || elapsedMs + delay > budgetMs) {
          this.startupState = 'failed';
          const detail = error instanceof Error ? error.message : String(error);
          logger.warn(
            {
              attempts: attempt + 1,
              elapsedMs,
              code: error instanceof RuntimeSidecarError ? error.code : undefined,
            },
            '[runtime-sidecar] runtime storage did not become available; startup will surface the failure',
          );
          throw new RuntimeSidecarError({
            type: 'error',
            code: 'STORAGE_UNAVAILABLE',
            message: `Runtime storage did not become available after ${attempt + 1} attempts over ${elapsedMs}ms: ${detail}`,
          });
        }
        logger.debug(
          {
            attempt: attempt + 1,
            delayMs: delay,
            code: error instanceof RuntimeSidecarError ? error.code : undefined,
          },
          '[runtime-sidecar] runtime storage not ready yet; retrying',
        );
        await sleep(delay);
      }
    }
  }
  streamMode(): RuntimeSidecarStreamMode {
    return streamMode();
  }
  enabled(): boolean {
    return this.clientFactory() !== null;
  }

  







  async sessionEngineAvailable(): Promise<boolean> {
    const client = this.clientFactory();
    if (!client) return false;
    try {
      const ready = await client.connect();
      return ready.capabilities.includes("session_engine")
        || ready.capabilities.includes("session_submit");
    } catch {
      
      return false;
    }
  }

  





  sessionExists(sessionId: string): Promise<boolean> {
    return Promise.resolve(Boolean(agentRuntimeStore.tryGetSession(sessionId)));
  }

  






  async sessionExistence(
    sessionId: string,
    options: { waitMs?: number } = {},
  ): Promise<SessionExistence> {
    const waitMs = options.waitMs ?? SESSION_EXISTENCE_WAIT_MS;
    const deadline = Date.now() + Math.max(0, waitMs);
    for (;;) {
      const existence = await this.readSessionExistence(sessionId);
      if (existence !== "pending" || Date.now() >= deadline) return existence;
      await new Promise((resolve) => setTimeout(resolve, SESSION_EXISTENCE_STEP_MS));
    }
  }

  private async readSessionExistence(sessionId: string): Promise<SessionExistence> {
    if (agentRuntimeStore.tryGetSession(sessionId)) return "present";
    const client = this.clientFactory();
    
    if (!client) return "pending";
    let page: { single?: boolean; exists?: boolean; items: AgentSession[] };
    try {
      page = JSON.parse(
        Buffer.from(await client.sessionSummary(sessionId)).toString("utf8"),
      ) as typeof page;
    } catch (error) {
      
      if (error instanceof RuntimeSidecarError && error.code === "NOT_FOUND")
        return "deleted";
      return "pending";
    }
    if (!page.items.some((item) => item.id === sessionId)) {
      return page.single && page.exists === false ? "deleted" : "pending";
    }
    
    await agentRuntimeStore.hydrateSessionSummary(sessionId).catch(() => {});
    return "present";
  }

  
  async admitExecution(
    input: RuntimeAdmissionInput,
    activate = true,
  ): Promise<{
    runId: string;
    reused: boolean;
    epoch: number;
    revision: number;
  }> {
    const client = this.clientFactory();
    if (!client) {
      throw new Error("Runtime sidecar client is not configured.");
    }
    {
      await this.ensureUiProjection(input.sessionId);
      const admission = await withSessionRevision(client, input.sessionId, 'admit_run', state =>
        client.admitRun({
          sessionId: input.sessionId, requestId: input.runtime.requestId,
          bodyHash: input.runtime.inputHash, runId: input.run.id, run: input.run,
          epoch: state.epoch, revision: state.revision, queueItem: input.runtime.queueItem,
        }));
      
      if (activate && admission.runId !== input.run.id)
        throw new Error("Runtime activation attempted for a different accepted run.");
      if (activate && input.run.status === "queued") {
        await withSessionRevision(client, input.sessionId, 'activate_run', async fence => {
          if (fence.activeRunId !== input.run.id || fence.epoch !== admission.epoch)
            throw new Error('Runtime activation fence changed.');
          const activated = await client.activateRun({
            requestId: `${input.runtime.requestId}:activate`, sessionId: input.sessionId,
            epoch: fence.epoch, revision: fence.revision, run: input.run,
          });
          if (activated.activeRunId !== input.run.id || activated.epoch !== admission.epoch)
            throw new Error('Runtime activation returned an invalid run fence.');
        });
      }
      const current = await client.snapshot(input.sessionId);
      if (
        (activate || !admission.reused) &&
        (current.activeRunId !== admission.runId || current.epoch !== admission.epoch)
      )
        throw new Error("Cannot relaunch a completed or superseded run.");
      return {
        runId: admission.runId,
        reused: admission.reused,
        epoch: current.epoch,
        revision: current.revision,
      };
    }
  }
  async finishExecution(sessionId: string, run: AgentRun): Promise<void> {
    const status = run.status;
    if (
      status !== "completed" &&
      status !== "failed" &&
      status !== "cancelled" &&
      status !== "interrupted" &&
      status !== "blocked"
    )
      return;
    const client = this.clientFactory();
    if (!client) {
      throw new Error("Runtime sidecar client is not configured.");
    }
    {
      await this.flushHistoryWrites(sessionId);
      
      const degradation = this.historyCommits.degradation(sessionId);
      if (degradation)
        run = {
          ...run,
          metadata: {
            ...run.metadata,
            historyPersistence: {
              degraded: true,
              lostEntities: degradation.lostEntities,
              entityIds: degradation.entityIds,
              lastError: degradation.lastError,
              since: degradation.since,
            },
          },
        };
      if (["interrupted", "cancelled", "failed"].includes(status)) {
        const ui = decodeUiSnapshot(await client.uiSnapshot(sessionId), sessionId);
        let partial = ui.pendingPartialMessage as AgentRuntimeMessage | undefined;
        if (!partial) {
          const stepId = ui.liveChunks.find((chunk: AgentRunStreamChunk) => chunk.type === "step_started")?.step?.id as string | undefined;
          if (stepId) {
            const content = ui.liveChunks.filter((chunk: { type: string; stepId?: string }) => chunk.type === "message_delta" && chunk.stepId === stepId).map((chunk: { delta: string }) => chunk.delta).join("");
            const thought = ui.liveChunks.filter((chunk: { type: string; stepId?: string }) => chunk.type === "thought_delta" && chunk.stepId === stepId).map((chunk: { delta: string }) => chunk.delta).join("");
            if (content || thought) partial = { id: `msg_partial_${run.id}_${stepId}`, sessionId, runId: run.id, stepId,
              role: "assistant", content, createdAt: run.completedAt ?? new Date().toISOString(),
              metadata: { source: "runtime_partial", partial: true, thought } };
          }
        }
        if (partial?.runId === run.id) {
          const messages = await this.listMessageHistory(sessionId) as AgentRuntimeMessage[];
          if (!messages.some(message => message.role === "assistant" && message.stepId === partial!.stepId)) {
            if (agentRuntimeStore.tryGetSession(sessionId)) {
              agentRuntimeStore.appendMessage(partial);
              await agentRuntimeStore.flushSession(sessionId);
            } else await this.persistHistoryObject(sessionId, "runtime.message", partial);
          }
        }
      }
      await withSessionRevision(client, sessionId, 'finish_run', state => client.finishRun({
        sessionId, runId: run.id, requestId: `finish:${run.id}`, status,
        epoch: state.epoch, revision: state.revision, run,
      }));
      try {
        await this.persistRunHistory(run);
        if (degradation) this.historyCommits.acknowledgeDegradation(sessionId);
      } catch (error) {
        logger.warn(
          {
            sessionId,
            runId: run.id,
            error: error instanceof Error ? error.message : String(error),
          },
          "[runtime-sidecar] terminal run history persistence failed",
        );
        throw error;
      }
    }
  }
  async ensureUiProjection(sessionId: string): Promise<void> {
    await agentRuntimeStore.flushSession(sessionId);
    
    await this.authoritativeRecordState(sessionId);
  }
  async queueMutation(input: {
    sessionId: string;
    requestId: string;
    operation:
      | "enqueue"
      | "remove"
      | "move"
      | "force"
      | "clear_force"
      | "consume"
      | "ack_consume";
    payload?: unknown;
  }): Promise<Uint8Array | null> {
    await this.ensureUiProjection(input.sessionId);
    const client = this.requireClient();
    return withSessionRevision(client, input.sessionId, 'queue_mutation', fence => client.queueMutation({
      ...input, epoch: fence.epoch, revision: fence.revision, payload: input.payload ?? null,
    }));
  }
  async queueSnapshot(sessionId: string): Promise<unknown> {
    await agentRuntimeStore.flushSession(sessionId);
    const client = this.requireClient();
    return JSON.parse(Buffer.from(await client.queueRead(sessionId)).toString('utf8'));
  }
  async controlState(sessionId: string): Promise<unknown> {
    const client = this.requireClient();
    
    if (
      client.isSessionUnavailable?.(sessionId) === true ||
      client.isProjectionMissing?.(sessionId) === true
    ) {
      logger.debug({ sessionId }, "[runtime-sidecar] control state skipped for an unavailable session");
      return emptyControlState();
    }
    
    await agentRuntimeStore.flushSession(sessionId);
    try {
      return await this.readOnce(`control:${sessionId}`, async () => {
        const result = await executeControlCommand(client, {
          sessionId, requestId: randomUUID(), operation: 'read',
        });
        return JSON.parse(Buffer.from(result.stateJson).toString('utf8'));
      });
    } catch (error) {
      if (isSessionUnavailable(error) || isProjectionMissing(error)) {
        logger.debug(
          { sessionId, kind: error instanceof RuntimeSidecarError ? error.kind : undefined },
          "[runtime-sidecar] control state unavailable; degrading to an empty state",
        );
        return emptyControlState();
      }
      throw error;
    }
  }
  
  private controlClient(): RuntimeSidecarClient {
    const client =
      this.clientFactory === runtimeDataClient ? runtimeControlClient() : this.clientFactory();
    if (!client) throw new Error("Runtime sidecar client is not configured.");
    return client;
  }
  async controlCommand(input: {
    sessionId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<unknown> {
    const client = this.controlClient();
    
    const management = isSessionManagementOperation("control_command", input.operation)
      && client.isSessionUnavailable?.(input.sessionId) === true;
    if (!management && !PROJECTION_FREE_CONTROL_OPERATIONS.has(input.operation)) await this.ensureUiProjection(input.sessionId);
    const result = await executeControlCommand(client, input);
    const state = JSON.parse(Buffer.from(result.stateJson).toString('utf8'));
    if (state.entity && typeof state.entityKind === 'string') {
      await this.appendHistoryEntities(input.sessionId, [{ kind: `runtime.${state.entityKind}`, value: state.entity }]);
    }
    return state;
  }
  





  private async sessionCommand<T>(
    { sessionId, requestId }: Pick<SessionSubmitRequest, "sessionId" | "requestId">,
    operation: "session_submit" | "session_run_input" | "session_stop" | "session_answer_permission" | "session_answer_interaction",
    payload: unknown,
  ): Promise<T> {
    const result = await this.controlClient().controlCommand({
      sessionId, requestId, epoch: 0, revision: 0, operation, payload,
    });
    return decodeSidecarJson<T>(result.stateJson);
  }

  async sessionSubmit(request: SessionSubmitRequest): Promise<SessionControlReceipt> {
    return this.sessionCommand<SessionControlReceipt>(request, "session_submit", { ...request, protocolVersion: SESSION_PROTOCOL_VERSION });
  }
  
  async deliverRunInput(input: {
    sessionId: string;
    requestId: string;
    runId?: string;
    message: string;
    replaceKey?: string;
    wakeOnFinish?: boolean;
    userInput?: SessionSubmitInput;
  }): Promise<boolean> {
    const { sessionId, requestId, ...payload } = input;
    const result = await this.sessionCommand<{ accepted: boolean }>({ sessionId, requestId }, "session_run_input", payload);
    return result.accepted;
  }
  
  async sessionStop(input: {
    sessionId: string;
    requestId: string;
    loopId: string;
  }): Promise<SessionStopResult> {
    const payload: SessionStopPayload = { loopId: input.loopId };
    return this.sessionCommand<SessionStopResult>(input, "session_stop", payload);
  }
  







  async sessionAnswerPermission(input: {
    sessionId: string;
    requestId: string;
    permissionId: string;
    reply: SessionPermissionReply;
    message?: string;
  }): Promise<SessionAnswerReceipt> {
    const payload: SessionAnswerPermissionRequest = {
      permissionId: input.permissionId,
      reply: input.reply,
      ...(input.message ? { message: input.message } : {}),
    };
    return this.sessionCommand<SessionAnswerReceipt>(input, "session_answer_permission", payload);
  }
  
  async sessionAnswerInteraction(input: {
    sessionId: string;
    requestId: string;
    interactionId: string;
    revision?: number;
    reply: Record<string, unknown>;
  }): Promise<SessionAnswerReceipt> {
    const payload: SessionAnswerInteractionRequest = {
      interactionId: input.interactionId,
      ...(input.revision !== undefined ? { revision: input.revision } : {}),
      reply: input.reply,
    };
    return this.sessionCommand<SessionAnswerReceipt>(input, "session_answer_interaction", payload);
  }
  async sessionPatch(
    sessionId: string,
    requestId: string,
    patch: Record<string, unknown>,
    expectedMetadata?: { key: string; value: unknown },
    expectedRunId?: string | null,
  ): Promise<unknown> {
    await this.controlCommand({
      sessionId,
      requestId,
      operation: "session_patch",
      payload: { patch, ...(expectedMetadata ? { expectedMetadata } : {}), ...(expectedRunId !== undefined ? { expectedRunId } : {}) },
    });
    try {
      return (await this.uiSnapshotAuthoritative(sessionId)).session;
    } catch (error) {
      
      if (isSessionUnavailable(error)) return null;
      throw error;
    }
  }
  async runPatch(
    sessionId: string,
    runId: string,
    requestId: string,
    patch: Record<string, unknown>,
  ): Promise<unknown> {
    await this.controlCommand({
      sessionId,
      requestId,
      operation: "run_patch",
      payload: { runId, patch },
    });
    return (await this.uiSnapshotAuthoritative(sessionId)).run;
  }
  async stopSessionAuthoritative(
    sessionId: string,
    status: "interrupted" | "cancelled",
    reason: string,
    expectedRunId?: string | null,
  ): Promise<void> {
    const now = new Date().toISOString();
    let run: AgentRun | null = null;
    try {
      const snapshot = await this.uiSnapshotAuthoritative(sessionId);
      const fence = await this.snapshotAuthoritative(sessionId);
      const current = snapshot.run as AgentRun | null;
      if (expectedRunId !== undefined && (current?.id ?? null) !== expectedRunId) return;
      expectedRunId = current?.id ?? null;
      if (current && fence.activeRunId === current.id) run = current;
    } catch (error) {
      
      if (!isSessionUnavailable(error)) throw error;
    }
    if (run) {
      await this.finishExecution(sessionId, {
        ...run,
        status: "interrupted",
        completedAt: now,
        stopReason: reason,
        metadata: {
          ...run.metadata,
          executionLease: {
            ...((run.metadata?.executionLease as
              | Record<string, unknown>
              | undefined) ?? {}),
            closed: true,
          },
        },
      });
    }
    const stopped = agentRuntimeStore.tryGetSession(sessionId);
    const stoppedGoal = stopped ? goalStopPatch(stopped) : {};
    try {
      await this.sessionPatch(
        sessionId,
        `stop-session:${sessionId}:${status}:${now}`,
        {
          status,
          activeRunId: null,
          pendingResumeToken: null,
          blockedReason: null,
          resultSummary: reason,
          completedAt: status === "interrupted" ? now : null,
          updatedAt: now,
          sessionMetadata: {
            manualStop: { at: now, reason },
            runtimeControl: null,

            ...stoppedGoal,
          },
        },
        undefined,
        expectedRunId,
      );
    } catch (error) {
      if (!(error instanceof Error) || !error.message.includes("RUN_CHANGED:")) throw error;
    }
    await agentRuntimeStore.hydrateSession(sessionId, true);
  }
  async historyCommand(input: {
    sessionId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<unknown> {
    const client = this.requireClient();
    
    if (
      !HISTORY_PUBLISH_OPERATIONS.has(input.operation) &&
      this.historyCommits.hasPending(input.sessionId)
    )
      await this.historyCommits.flush(input.sessionId);
    const bytes = await client.historyCommand(input);
    return decodeSidecarJson(bytes);
  }
  async historyCommandGlobal(input: {
    scopeId: string;
    requestId: string;
    operation: string;
    payload?: unknown;
  }): Promise<unknown> {
    const client = this.requireClient();
    const bytes = await client.historyCommandGlobal({
      sessionId: input.scopeId,
      requestId: input.requestId,
      operation: input.operation,
      payload: input.payload,
    });
    return decodeSidecarJson(bytes);
  }
  async historyOutboxStatus(
    sessionId: string,
    limit = 4096,
  ): Promise<{
    pending: number;
    firstSequence?: number;
    lastSequence?: number;
    truncated: boolean;
  }> {
    return (await this.historyCommand({
      sessionId,
      requestId: `history-outbox-status:${sessionId}:${limit}`,
      operation: "history_outbox_status",
      payload: { limit },
    })) as {
      pending: number;
      firstSequence?: number;
      lastSequence?: number;
      truncated: boolean;
    };
  }
  async maintainHistoryOutbox(
    sessionId: string,
    maxEntries = 256,
  ): Promise<{
    ackedThrough: number;
    removed: number;
    hasMoreAcked: boolean;
  }> {
    return (await this.historyCommand({
      sessionId,
      requestId: `history-outbox-maintain:${sessionId}:${maxEntries}`,
      operation: "maintain_history_outbox",
      payload: { maxEntries },
    })) as {
      ackedThrough: number;
      removed: number;
      hasMoreAcked: boolean;
    };
  }
  async persistRunHistory(
    run: unknown & {
      id?: string;
      sessionId?: string;
    },
  ): Promise<void> {
    const client = this.clientFactory() as
      | (RuntimeSidecarClient & {
          historyCommand?: unknown;
        })
      | null;
    if (!client || typeof client.historyCommand !== "function") return;
    const sessionId =
      typeof run.sessionId === "string" ? run.sessionId : undefined;
    const runId = typeof run.id === "string" ? run.id : undefined;
    if (!sessionId || !runId) return;
    await this.appendHistoryEntities(sessionId, [
      { kind: "runtime.run", value: run },
    ]);
  }
  





  private async boundHistoryObjects(
    sessionId: string,
    objects: Array<{ kind: string; value: unknown }>,
  ): Promise<Array<{ kind: string; value: unknown }>> {
    let context: ReturnType<typeof sessionEntityBudget> | undefined;
    const bounded: Array<{ kind: string; value: unknown }> = [];
    for (const object of objects) {
      const size = Buffer.byteLength(JSON.stringify(object)) + 1;
      if (size <= HISTORY_ENTITY_BUDGET) {
        bounded.push(object);
        continue;
      }
      context ??= sessionEntityBudget(sessionId, agentRuntimeStore.tryGetSession(sessionId)?.projectId);
      bounded.push({ kind: object.kind, value: await boundHistoryEntity(context, object.kind, object.value) });
    }
    return bounded;
  }
  
  private async appendHistoryEntities(
    sessionId: string,
    objects: Array<{
      kind: string;
      value: unknown;
    }>,
    ifAbsent = false,
    drainPending = true,
  ): Promise<void> {
    
    if (drainPending) await this.historyCommits.flush(sessionId);
    const bounded = await this.boundHistoryObjects(sessionId, objects);
    
    const budget = 768 * 1024;
    let batch: typeof objects = [];
    let bytes = 16;
    const flush = async () => {
      if (!batch.length) return;
      const payload = { objects: batch, ...(ifAbsent ? { ifAbsent: true } : {}) };
      await this.historyCommand({
        sessionId,
        requestId: `history-append:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`,
        operation: "append_entities",
        payload,
      });
      batch = [];
      bytes = 16;
    };
    for (const object of bounded) {
      const size = Buffer.byteLength(JSON.stringify(object)) + 1;
      if (size > budget) {
        await flush();
        const client = this.requireClient();
        const payload = { objects: [object], ...(ifAbsent ? { ifAbsent: true } : {}) };
        await appendHistoryPayload(client, sessionId, `history-append:${createHash("sha256").update(JSON.stringify(payload)).digest("hex")}`, payload);
        continue;
      }
      if (batch.length >= 256 || bytes + size > budget) await flush();
      batch.push(object);
      bytes += size;
    }
    await flush();
  }
  async persistStreamHistory(
    sessionId: string,
    chunks: AgentRunStreamChunk[],
    outboxThrough?: number,
    options: { defer?: boolean } = {},
  ): Promise<void> {
    const objects: Array<{
      kind: string;
      value: unknown;
    }> = [];
    const add = (kind: string, value: unknown) => {
      if (!value || typeof value !== "object") return;
      const record = value as {
        id?: unknown;
        sessionId?: unknown;
      };
      if (
        typeof record.id !== "string" ||
        (record.sessionId !== undefined && record.sessionId !== sessionId)
      )
        return;
      objects.push({ kind, value });
    };
    for (const chunk of chunks) {
      switch (chunk.type) {
        case "run_started":
        case "run_activated":
        case "run_finished":
        case "run_completed":
        case "run_failed":
        case "run_resumed":
          add("runtime.run", chunk.run);
          if ("message" in chunk) add("runtime.message", chunk.message);
          break;
        case "step_started":
          add("runtime.step", chunk.step);
          break;
        case "message":
        case "input_injected":
          add("runtime.message", chunk.message);
          break;
        case "tool_call":
        case "tool_result":
        case "permission_requested":
          add("runtime.tool_call", chunk.toolCall);
          break;
        case "event":
          add("runtime.event", chunk.event);
          break;
        default:
          break;
      }
    }
    
    if (options.defer === true && objects.every(canDeferCommit)) {
      this.enqueueHistoryEntities(sessionId, objects, true);
      return;
    }
    await this.appendHistoryEntities(sessionId, objects, true);
  }
  







  private enqueueHistoryEntities(
    sessionId: string,
    objects: HistoryEntity[],
    ifAbsent = false,
  ): void {
    if (!objects.length) return;
    
    void this.historyCommits
      .enqueue(sessionId, objects, ifAbsent)
      .catch(() => undefined);
  }
  async persistHistoryObject(
    sessionId: string,
    kind: string,
    value: unknown,
  ): Promise<void> {
    if (!value || typeof value !== "object") return;
    if (
      typeof (
        value as {
          id?: unknown;
        }
      ).id !== "string"
    )
      return;
    const write = this.appendHistoryEntities(sessionId, [{ kind, value }]);
    let pending = this.pendingHistoryWrites.get(sessionId);
    if (!pending) {
      pending = new Set();
      this.pendingHistoryWrites.set(sessionId, pending);
    }
    pending.add(write);
    try {
      await write;
    } finally {
      pending.delete(write);
      if (!pending.size) this.pendingHistoryWrites.delete(sessionId);
    }
  }
  async flushHistoryWrites(sessionId: string): Promise<void> {
    await this.historyCommits.flush(sessionId);
    await agentRuntimeStore.flushSession(sessionId);
    const pending = this.pendingHistoryWrites.get(sessionId);
    if (!pending?.size) return;
    await Promise.all([...pending]);
  }
  




  async flushHistoryEntities(sessionId: string): Promise<void> {
    await this.historyCommits.flush(sessionId);
    const degradation = this.historyCommits.degradation(sessionId);
    if (degradation) throw new HistoryCommitAbandonedError(degradation);
  }
  
  historyPersistenceDegradation(sessionId: string): HistoryCommitDegradation | undefined {
    return this.historyCommits.degradation(sessionId);
  }
  async listRunHistory(sessionId: string): Promise<unknown[]> {
    return this.listHistoryObjects(sessionId, 'list_runs');
  }
  async listMessageHistory(sessionId: string): Promise<unknown[]> {
    return this.listHistoryObjects(sessionId, 'list_messages');
  }
  




  async listRecentMessages(sessionId: string, limit: number): Promise<AgentRuntimeMessage[]> {
    const client = this.requireClient();
    await this.historyCommits.flush(sessionId);
    const wanted = Math.max(1, Math.trunc(limit));
    const items: AgentRuntimeMessage[] = [];
    const seen = new Set<string>();
    for await (const page of historyPages<AgentRuntimeMessage>(client, sessionId, 'list_messages', {
      reverse: true,
      limit: Math.min(64, wanted),
    })) {
      for (const message of page) {
        if (seen.has(message.id)) continue;
        seen.add(message.id);
        items.push(message);
        if (items.length >= wanted) return items;
      }
    }
    return items;
  }
  async messageHistoryBoundsAuthoritative(sessionId: string): Promise<{
    firstMessageId?: string;
    lastMessageId?: string;
  }> {
    const client = this.requireClient();
    await this.historyCommits.flush(sessionId);
    
    const readBoundary = async (reverse: boolean) => {
      for await (const page of historyPages<Pick<AgentRuntimeMessage, 'id'>>(
        client, sessionId, 'list_messages', { reverse, limit: 1 },
      )) {
        return page[0]?.id;
      }
      return undefined;
    };
    const [firstMessageId, lastMessageId] = await Promise.all([
      readBoundary(false), readBoundary(true),
    ]);
    return { firstMessageId, lastMessageId };
  }
  




  async storageUpgradeStatus(): Promise<StorageUpgradeStatus> {
    const client = this.requireClient();
    return readStorageUpgradeStatus(client);
  }

  



  async sessionRepair(sessionId: string, dryRun = true): Promise<SessionRepairResult> {
    const client = this.requireClient();
    return client.sessionRepair(sessionId, dryRun);
  }
  async listSessionProjection(): Promise<unknown[]> {
    const client = this.requireClient();
    
    
    
    
    
    
    return this.readOnce('session-list', () =>
      this.startupRead(async () =>
        (await readSessionList<{ id?: unknown }>(client)).filter((row) =>
          isChatSessionId(row.id),
        ),
      ),
    );
  }

  async sessionBackgroundActivity(): Promise<SessionBackgroundActivity> {
    const client = this.clientFactory();
    if (!client) return { sessionIds: [], superSessionIds: [] };
    return this.readOnce('session-background-activity', async () => {
      try {
        return await client.sessionBackgroundActivity();
      } catch (error) {
        
        
        if (error instanceof RuntimeSidecarError && error.code === 'INVALID_COMMAND'
          && error.message === 'Unknown session list view') {
          return { sessionIds: [], superSessionIds: [] };
        }
        throw error;
      }
    });
  }

  async sessionMaintenance(): Promise<SessionMaintenance> {
    const client = this.requireClient();
    return this.readOnce('session-maintenance', async () => {
      try {
        return await this.startupRead(() => client.sessionMaintenance());
      } catch (error) {
        if (!(error instanceof RuntimeSidecarError) || error.code !== 'INVALID_COMMAND'
          || error.message !== 'Unknown session list view') throw error;
        
        const rows = await this.listSessionProjection() as Array<AgentSession & { pendingPermissionCount?: number }>;
        return {
          revision: '',
          pendingApprovals: rows.filter(row => row.pendingPermissionCount !== 0).map(row => row.id),
          waitingInput: rows.filter(row => row.status === 'waiting_input')
            .map(row => ({ id: row.id, activeRunId: row.activeRunId ?? null })),
        };
      }
    });
  }

  
  async listSessionBadges(): Promise<SessionBadgeRow[]> {
    const client = this.requireClient();
    return this.readOnce('session-badges', () =>
      this.startupRead(async () =>
        (await readSessionList<SessionBadgeRow>(client, 'badges')).filter((row) =>
          isChatSessionId(row.id),
        ),
      ),
    );
  }
  async sessionSummaryAuthoritative(sessionId: string): Promise<AgentSession> {
    const client = this.requireClient();
    return this.readOnce(`session-summary:${sessionId}`, async () => {
      const page = JSON.parse(Buffer.from(await client.sessionSummary(sessionId)).toString("utf8")) as { single?: boolean; items: AgentSession[] };
      if (!page.single) throw new Error("Runtime sidecar must support session summary queries.");
      const session = page.items.find((item) => item.id === sessionId);
      if (!session) throw new RuntimeSidecarError({ type: "error", code: "PROJECTION_MISSING", message: "Session summary is not available." });
      return session;
    });
  }
  async importUiProjection(
    sessionId: string,
    snapshot: unknown,
  ): Promise<unknown> {
    const client = this.requireClient();
    const bytes = await client.importProjection(
      sessionId,
      new TextEncoder().encode(JSON.stringify(snapshot)),
    );
    return JSON.parse(new TextDecoder().decode(bytes));
  }
  async listHistoryObjects(
    sessionId: string,
    operation:
      | "list_runs"
      | "list_messages"
      | "list_steps"
      | "list_parts"
      | "list_tool_calls"
      | "list_events"
      | "list_artifacts"
      | "list_plans"
      | "list_work"
      | "list_contexts"
      | "list_aux_usage"
      | "list_permissions"
      | "list_interactions",
    view?: 'stats',
  ): Promise<unknown[]> {
    const client = this.requireClient();
    
    await this.historyCommits.flush(sessionId);
    const key = `${sessionId}:${operation}:${view ?? ''}`;
    const existing = this.inFlightHistoryReads.get(key);
    if (existing) return existing;
    const read = readHistoryList(client, sessionId, operation, { view }).finally(() => {
      if (this.inFlightHistoryReads.get(key) === read) {
        this.inFlightHistoryReads.delete(key);
      }
    });
    this.inFlightHistoryReads.set(key, read);
    return read;
  }
  







  async auditSessionHistory(sessionId: string): Promise<{
    sessionId: string;
    ok: boolean;
    scanned: number;
    overBudget: Array<{ kind: string; id?: string; bytes: number }>;
    largest: Array<{ kind: string; id?: string; bytes: number }>;
    advice: string;
  }> {
    const collections: Array<[string, Parameters<RuntimeFacade["listHistoryObjects"]>[1]]> = [
      ["runtime.run", "list_runs"],
      ["runtime.message", "list_messages"],
      ["runtime.step", "list_steps"],
      ["runtime.part", "list_parts"],
      ["runtime.tool_call", "list_tool_calls"],
      ["runtime.event", "list_events"],
      ["runtime.artifact", "list_artifacts"],
      ["runtime.plan", "list_plans"],
      ["runtime.work", "list_work"],
      ["runtime.context", "list_contexts"],
    ];
    const measured: Array<{ kind: string; id?: string; bytes: number }> = [];
    let scanned = 0;
    for (const [kind, operation] of collections) {
      const records = await this.listHistoryObjects(sessionId, operation).catch(() => []);
      for (const record of records) {
        if (!record || typeof record !== "object") continue;
        scanned++;
        const id = (record as { id?: unknown }).id;
        measured.push({ kind, id: typeof id === "string" ? id : undefined, bytes: measureEntity(kind, record) });
      }
    }
    measured.sort((left, right) => right.bytes - left.bytes);
    const overBudget = measured.filter((item) => item.bytes > HISTORY_ENTITY_BUDGET);
    return {
      sessionId,
      ok: overBudget.length === 0,
      scanned,
      overBudget,
      largest: measured.slice(0, 10),
      advice: overBudget.length
        ? "Some entities are above the write budget. New writes are downgraded automatically; this session's existing record cannot be rewritten in place, so continue in a forked session."
        : "No stored entity is above the write budget.",
    };
  }
  async persistTerminalInfo(
    projectId: string,
    terminal: Record<string, unknown>,
    outputTail = "",
    outputSequence = 0,
  ): Promise<void> {
    const scopeId = `terminals:${projectId}`;
    const terminalId = String(terminal.id ?? "");
    const writeKey = terminalWriteKey(terminal, outputSequence);
    
    if (terminalId && terminalWriteMemo.repeated(projectId, terminalId, writeKey)) return;
    await this.historyCommandGlobal({
      scopeId,
      requestId: `terminal:${terminalId}:${writeKey}`,
      operation: "append_entities",
      payload: {
        objects: [
          {
            kind: "runtime.terminal",
            value: {
              ...terminal,
              outputTail: capTerminalOutputTail(outputTail),
              outputSequence,
              sessionId: scopeId,
            },
          },
        ],
      },
    });
    if (terminalId) terminalWriteMemo.remember(projectId, terminalId, writeKey);
  }
  async listTerminalHistory(projectId: string): Promise<unknown[]> {
    const scopeId = `terminals:${projectId}`;
    const client = this.requireClient();
    const rows = await readHistoryList(client, scopeId, 'list_terminals', { global: true });
    return rows.slice(-TERMINAL_HISTORY_ROWS);
  }
  






  async sessionChildren(
    sessionId: string,
  ): Promise<{ session: AgentSession; children: AgentSession[] }> {
    const session = (await this.uiSnapshotAuthoritative(sessionId))
      .session as AgentSession;
    const ids = (session.childSessionIds ?? []).filter(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    const summaries = await this.childSummaries(ids);
    return {
      session,
      children: summaries.filter(
        (child): child is AgentSession =>
          child !== null && child.parentSessionId === sessionId,
      ),
    };
  }

  
  private async childSummaries(
    ids: readonly string[],
  ): Promise<Array<AgentSession | null>> {
    return Promise.all(
      ids.map(async (id) => {
        try {
          return await this.sessionSummaryAuthoritative(id);
        } catch {
          return null;
        }
      }),
    );
  }

  









  private async sessionTree(
    root: AgentSession,
  ): Promise<{ ids: string[]; children: AgentSession[] }> {
    const ids = [root.id];
    const children: AgentSession[] = [];
    const seen = new Set(ids);
    let frontier = (root.childSessionIds ?? [])
      .filter(
        (id): id is string =>
          typeof id === "string" && id.length > 0 && !seen.has(id),
      )
      .map((childId) => ({ parentId: root.id, childId }));
    while (frontier.length > 0) {
      const summaries = await this.childSummaries(
        frontier.map(({ childId }) => childId),
      );
      const next: Array<{ parentId: string; childId: string }> = [];
      frontier.forEach(({ parentId }, index) => {
        const child = summaries[index];
        if (!child || !child.id || seen.has(child.id)) return;
        if (child.parentSessionId !== parentId) return;
        if (child.sessionMetadata?.subagentKind === "side-chat") return;
        seen.add(child.id);
        ids.push(child.id);
        if (parentId === root.id) children.push(child);
        for (const grandchild of child.childSessionIds ?? [])
          if (
            typeof grandchild === "string" &&
            grandchild.length > 0 &&
            !seen.has(grandchild)
          )
            next.push({ parentId: child.id, childId: grandchild });
      });
      frontier = next;
    }
    return { ids, children };
  }

  












  async sessionStatsAuthoritative(
    sessionId: string,
    configuredContextLimit?: number | null,
    options: { tree?: boolean } = {},
  ): Promise<Record<string, unknown>> {
    const snapshot = await this.uiSnapshotAuthoritative(sessionId);
    const session = snapshot.session as AgentSession;
    const { ids, children } =
      options.tree === false
        ? { ids: [session.id], children: [] as AgentSession[] }
        : await this.sessionTree(session);
    const records = await Promise.all(
      ids.map(async (id) => {
        const [runs, steps, tools, work, auxiliary, messages] = await Promise.all([
          this.listHistoryObjects(id, "list_runs"),
          this.listHistoryObjects(id, "list_steps"),
          this.listHistoryObjects(id, "list_tool_calls", "stats"),
          this.listHistoryObjects(id, "list_work"),
          this.listHistoryObjects(id, "list_aux_usage"),
          this.listHistoryObjects(id, "list_messages", "stats"),
        ]);
        return {
          id,
          runs: runs as AgentRun[],
          steps: steps as AgentRunStep[],
          tools: tools as ToolCallRecord[],
          work,
          auxiliary,
          messages: messages as AgentRuntimeMessage[],
        };
      }),
    );
    const root = records.find((item) => item.id === sessionId) ?? {
      id: sessionId,
      runs: [],
      steps: [],
      tools: [],
      work: [],
      auxiliary: [],
      messages: [],
    };
    
    const [interactions, permissions] = await Promise.all([
      this.listHistoryObjects(sessionId, "list_interactions"),
      this.listHistoryObjects(sessionId, "list_permissions"),
    ]);
    const durationWaits = new Map<string, TimeSpan[]>();
    const rememberWait = (stepId: unknown, startedAt: unknown, endedAt: unknown) => {
      if (typeof stepId !== "string" || !stepId) return;
      const span = openSpan(startedAt, endedAt);
      if (!span) return;
      const waits = durationWaits.get(stepId) ?? [];
      waits.push(span);
      durationWaits.set(stepId, waits);
    };
    for (const item of [...interactions, ...permissions] as Array<
      Record<string, unknown>
    >)
      rememberWait(item.stepId, item.createdAt, item.resolvedAt);
    const lastActivityByStep = new Map<string, number>();
    const rememberActivity = (stepId: unknown, at: unknown) => {
      if (typeof stepId !== "string" || typeof at !== "string") return;
      const measured = Date.parse(at);
      if (!Number.isFinite(measured)) return;
      lastActivityByStep.set(
        stepId,
        Math.max(lastActivityByStep.get(stepId) ?? 0, measured),
      );
    };
    for (const tool of root.tools)
      rememberActivity(tool.stepId, tool.endedAt ?? tool.startedAt);
    for (const message of root.messages)
      rememberActivity(message.stepId, message.createdAt);
    const accounting = new SessionUsageAccumulator();
    const { usage, coverage } = accounting;
    let contextInput: number | null = null;
    let contextMeasuredAt: string | null = null;
    let contextRequestId: string | null = null;
    let contextModelId: string | undefined;
    let reportedWindow: number | null = null;
    
    const executionSpans: TimeSpan[] = [];
    let contextComposition: ContextComposition | null = null;
    const modelBreakdown: Record<string, AnalyticsModelUsage> = Object.create(null);
    const addModelUsage = (
      model: unknown,
      requests: ReturnType<typeof recordedUsageRequests>,
      steps: number,
    ) => {
      const total = requests.reduce((sum, request) => sum + measuredTokenTotal(request), 0);
      if (steps === 0 && total === 0) return;
      const key = recordedUsageModel(model, requests.find((request) => typeof request?.modelId === "string"));
      const entry = (modelBreakdown[key] ??= { steps: 0, input: 0, output: 0, total: 0 });
      entry.steps += steps;
      for (const request of requests) {
        entry.input += request?.normalization.input.value ?? 0;
        entry.output += request?.normalization.output.value ?? 0;
      }
      entry.total += total;
    };
    const addStep = (step: AgentRunStep, isSelf: boolean) => {
      const metadata =
        step.metadata && typeof step.metadata === "object"
          ? (step.metadata as Record<string, unknown>)
          : {};
      const receipts = stepReceipts(metadata);
      const { requests, contextUsage } = receipts;
      accounting.add(isSelf, "steps", requests);
      if (isSelf) addModelUsage(step.model, requests, 1);
      const measuredInput = contextUsage?.normalization.input.value ?? 0;
      if (
        isSelf &&
        contextUsage &&
        measuredInput > 0 &&
        !isMultiRequestUsage(contextUsage)
      ) {
        contextInput = measuredInput;
        contextModelId = step.model ?? (typeof contextUsage.modelId === "string" ? contextUsage.modelId : undefined);
        contextRequestId =
          typeof contextUsage.requestId === "string"
            ? contextUsage.requestId
            : step.id;
        contextMeasuredAt =
          typeof contextUsage.measuredAt === "string"
            ? contextUsage.measuredAt
            : (step.completedAt ?? step.startedAt);
      }
      if (isSelf) {
        const composition = metadata.contextComposition;
        if (composition && typeof composition === "object")
          contextComposition = composition as ContextComposition;
        accounting.sample(step, receipts, contextUsage?.normalization.input.status !== "known");
        executionSpans.push(
          ...stepExecutionSpans(step, {
            waitSpans: durationWaits.get(step.id),
            lastActivityMs: lastActivityByStep.get(step.id) ?? null,
          }),
        );
      }
      const candidateWindow = metadata.contextLimit;
      if (
        typeof candidateWindow === "number" &&
        Number.isFinite(candidateWindow)
      )
        reportedWindow = candidateWindow;
    };
    for (const record of records)
      for (const step of [...record.steps].sort((a, b) =>
        a.startedAt.localeCompare(b.startedAt),
      ))
        addStep(step, record.id === sessionId);
    for (const record of records) {
      for (const item of record.auxiliary as Array<{
        model?: unknown;
        usage?: unknown;
      }>) {
        const requests = recordedUsageRequests(item.usage);
        const isSelf = record.id === sessionId;
        if (isSelf) addModelUsage(item.model, requests, 0);
        accounting.add(isSelf, "auxiliary", requests);
      }
    }
    const currentWork = (
      root.work as Array<{
        id?: unknown;
        sessionId?: unknown;
        updatedAt?: unknown;
        status?: unknown;
        remaining?: unknown;
        reason?: unknown;
      }>
    )
      .filter(
        (item) =>
          item.sessionId === sessionId &&
          (!session.sessionMetadata?.activeWorkId ||
            item.id === session.sessionMetadata.activeWorkId),
      )
      .sort((a, b) =>
        String(b.updatedAt ?? "").localeCompare(String(a.updatedAt ?? "")),
      )[0];
    const completedRuns = root.runs.filter((run) => run.status === "completed");
    const lastTerminalStep = [...root.steps]
      .filter((step) =>
        ["completed", "failed", "cancelled", "interrupted"].includes(
          step.status,
        ),
      )
      .sort((a, b) => a.startedAt.localeCompare(b.startedAt))
      .at(-1);
    const lastCompletedRun = [...completedRuns]
      .sort((a, b) =>
        String(a.completedAt ?? "").localeCompare(String(b.completedAt ?? "")),
      )
      .at(-1);
    const completedRunSteps = completedRuns.reduce(
      (sum, run) => sum + root.steps.filter((step) => step.runId === run.id).length,
      0,
    );
    const averageSteps = completedRuns.length ? completedRunSteps / completedRuns.length : null;
    const toolBreakdown: Record<string, number> = {};
    for (const tool of root.tools)
      if (typeof tool.toolId === "string" && tool.toolId.trim())
        toolBreakdown[tool.toolId] =
          (toolBreakdown[tool.toolId] ?? 0) + 1;
    const input = contextInput ?? 0;
    const sessionWindow = session.sessionMetadata?.contextLimit;
    
    
    const recordedContextLimit =
      typeof sessionWindow === "number" && sessionWindow > 0
        ? sessionWindow
        : null;
    const contextLimit =
      typeof configuredContextLimit === "number" && configuredContextLimit > 0
        ? configuredContextLimit
        : (recordedContextLimit ?? reportedWindow ?? 200000);
    return {
      work:
        currentWork && typeof currentWork.id === "string"
          ? {
              id: currentWork.id,
              status: String(currentWork.status ?? "active"),
              remaining: Array.isArray(currentWork.remaining)
                ? currentWork.remaining
                : [],
              reason:
                typeof currentWork.reason === "string"
                  ? currentWork.reason
                  : null,
            }
          : null,
      roundCount: root.steps.length,
      completedRunCount: completedRuns.length,
      completedRunSteps,
      lastStepId: lastTerminalStep?.id ?? null,
      lastCompletedRunId: lastCompletedRun?.id ?? null,
      averageStepsPerCompletedRun: averageSteps,
      contextComposition,
      modelBreakdown,
      toolBreakdown,
      context: {
        inputTokens: contextInput,
        source: contextInput === null ? null : "provider",
        stale: false,
        requestId: contextRequestId,
        ...(contextModelId ? { modelId: contextModelId } : {}),
        measuredAt: contextMeasuredAt,
        latestRequestUsageAvailable: contextInput !== null,
      },
      cache: accounting.cache(),
      usage,
      coverage,
      tokenUsage: { input, output: usage.self.output, total: input },
      contextLimit,
      contextLimitKnown:
        contextInput !== null ||
        reportedWindow !== null ||
        recordedContextLimit !== null ||
        configuredContextLimit != null,
      contextUsedPercent: Math.min(
        Math.round((input / contextLimit) * 100),
        100,
      ),
      toolCallCount: root.tools.length,
      userInputCount: countUserInputs(root.messages),
      runningDuration: coveredDurationMs(executionSpans),
      status: session.status,
      activeSubAgentCount: children.filter(
        (item) => item.status === "running",
      ).length,
    };
  }
  async listHistoryCheckpoints(sessionId: string, messageIds?: readonly string[]): Promise<
    Array<{
      id: string;
      objectId: string;
      metadata: Record<string, unknown>;
    }>
  > {
    const client=this.clientFactory();if(!client)throw new Error('Runtime sidecar is not configured.');
    let items: Array<{id?:unknown;objectId?:unknown;metadata?:unknown}> = [];
    if (messageIds?.length) {
      for (let offset = 0; offset < messageIds.length; offset += 128) {
        const page = await this.historyCommand({ sessionId, requestId: historyReadRequest("lookup-pins", sessionId),
          operation: "lookup_checkpoints", payload: { ids: messageIds.slice(offset, offset + 128), byMessage: true } }) as { items: typeof items };
        items.push(...page.items);
      }
    } else items = await readHistoryList(client,sessionId,'list_checkpoints');
    return items.flatMap((item) => {
      if (typeof item.id !== "string" || typeof item.objectId !== "string")
        return [];
      return [
        {
          id: item.id,
          objectId: item.objectId,
          metadata:
            item.metadata && typeof item.metadata === "object"
              ? (item.metadata as Record<string, unknown>)
              : {},
        },
      ];
    });
  }
  async historyCheckpointById(sessionId: string, id: string) {
    const result = await this.historyCommand({ sessionId, requestId: historyReadRequest("lookup-pin", sessionId),
      operation: "lookup_checkpoints", payload: { ids: [id] } }) as { items: Array<{ id: string; objectId: string; metadata: Record<string, unknown> }> };
    const checkpoint = result.items[0];
    if (!checkpoint) throw new AgentRuntimeError("History checkpoint was not found.", "CHECKPOINT_NOT_FOUND", 404);
    if (checkpoint.metadata.readOnly === true) throw new AgentRuntimeError("This history was sealed by context compaction.", "READ_ONLY_HISTORY", 409);
    return checkpoint;
  }
  async previewForkAuthoritative(sessionId: string, checkpointId: string) {
    await this.historyCheckpointById(sessionId, checkpointId);
    const head = await this.historyHeadAuthoritative(sessionId);
    return { checkpointId, revision: head.revision, removedMessages: 0, files: [], conflicts: [], preservedFiles: [],
      canApply: true, exclusions: FILE_EXCLUSIONS };
  }
  async readOnlyMessageIds(sessionId: string, messageIds: readonly string[]): Promise<string[]> {
    const sealed: string[] = [];
    for (let offset = 0; offset < messageIds.length; offset += 256) {
      const result = await this.historyCommand({ sessionId, requestId: historyReadRequest("context-permissions", sessionId),
        operation: "context_permissions", payload: { messageIds: messageIds.slice(offset, offset + 256) } }) as { readOnlyMessageIds: string[] };
      sealed.push(...result.readOnlyMessageIds);
    }
    return sealed;
  }
  async previewHistoryAuthoritative(sessionId: string, checkpointId: string, includeFiles = true) {
    const [head, checkpoints, messages] = await Promise.all([
      this.historyHeadAuthoritative(sessionId), this.listHistoryCheckpoints(sessionId),
      this.listMessageHistory(sessionId) as Promise<AgentRuntimeMessage[]>,
    ]);
    const checkpoint=checkpoints.find(item=>item.id===checkpointId);
    if(!checkpoint) throw new AgentRuntimeError('History checkpoint was not found.','CHECKPOINT_NOT_FOUND',404);
    if(checkpoint.metadata.readOnly === true) throw new AgentRuntimeError('This history was sealed by context compaction.','READ_ONLY_HISTORY',409);
    const index=messages.findIndex(item=>item.id===checkpoint.metadata.messageId);
    if(index<0)throw new AgentRuntimeError('History checkpoint message was not found.','CHECKPOINT_NOT_FOUND',404);
    if (index === messages.length - 1)
      throw new AgentRuntimeError('The latest history node cannot be rolled back.','HISTORY_LATEST_NODE',409);
    const files=includeFiles
      ? {
          ...(await fileCommand<{files: RuntimeFileChange[]; warnings: string[]}>(sessionId, 'file_preview', { checkpointId })),
          conflicts: [] as RuntimeFileConflict[],
          preservedFiles: [] as RuntimeFileConflict[],
        }
      : {files:[] as RuntimeFileChange[],conflicts:[] as RuntimeFileConflict[],preservedFiles:[] as RuntimeFileConflict[],warnings:[] as string[]};
    return {checkpointId,revision:head.revision,removedMessages:Math.max(0,messages.length-index-1),...files,
      canApply:true,exclusions:FILE_EXCLUSIONS};
  }
  private async completeHistoryRestore(sessionId: string, restored: {requestId:string;metadata:Record<string,unknown>}): Promise<number> {
    const client=this.clientFactory();if(!client)throw new Error('Runtime sidecar is not configured.');
    const snapshot=await this.uiSnapshotAuthoritative(sessionId);
    if(snapshot.session.sessionMetadata?.lastHistoryRestore===restored.requestId) {
      await fileCommand(sessionId,'file_restore_ack',{requestId:restored.requestId},`history-ack:${restored.requestId}`);
      return (await this.historyHeadAuthoritative(sessionId)).revision;
    }
    
    await this.historyCommits.flush(sessionId);
    const changes:Array<{kind:string;value:Record<string,unknown>}>=[];
    const rules=[['list_runs','run'],['list_steps','step'],['list_parts','part'],['list_events','event'],['list_artifacts','artifact'],['list_tool_calls','tool_call'],['list_permissions','permission'],['list_interactions','interaction']] as const;
    const now=new Date().toISOString();
    for (const [operation, kind] of rules) {
      const records = await readHistoryList<Record<string, unknown>>(client, sessionId, operation);
      for (const record of records) {
        if(restored.metadata.omitRunId && ((kind==='run'&&record.id===restored.metadata.omitRunId)||record.runId===restored.metadata.omitRunId)) {
          changes.push({kind:'runtime.tombstone',value:{id:record.id,sessionId,entityKind:`runtime.${kind}`}});continue;
        }
        const value={...record};let changed=false;
        if(kind==='run' && ['running','queued','stopping','waiting_permission','waiting_input'].includes(String(value.status))) {
          value.status='interrupted';value.stopReason='History restored';value.completedAt=now;
          const metadata={...value.metadata as Record<string,unknown>};delete metadata.executionLease;delete metadata.recovery;value.metadata=metadata;changed=true;
        } else if(kind==='step' && ['running','queued','waiting_permission','waiting_input'].includes(String(value.status))) {
          value.status='interrupted';value.finishReason='history_restored';value.completedAt=now;changed=true;
        } else if(kind==='tool_call' && ['pending','running'].includes(String(value.status))) {
          value.status='failed';value.error='Execution ended when history was restored.';value.endedAt=now;changed=true;
        } else if(kind==='permission' && value.action==='ask' && !value.resolvedAt) {
          Object.assign(value,{action:'deny',userReply:'reject',resolvedAt:now,resumeToken:null});changed=true;
        } else if(kind==='interaction' && !value.consumedAt) {
          Object.assign(value,{status:'cancelled',resolvedAt:now,consumedAt:now});changed=true;
        }
        if(changed)changes.push({kind:`runtime.${kind}`,value});
      }
    }
    await this.appendHistoryEntities(sessionId,changes);
    await this.controlCommand({sessionId,requestId:`history-end:${restored.requestId}`,operation:'history_end',
      payload:{historyRequestId:restored.requestId,historyFields:restored.metadata.historyFields??{}}});
    await fileCommand(sessionId,'file_restore_ack',{requestId:restored.requestId},`history-ack:${restored.requestId}`);
    await agentRuntimeStore.hydrateSession(sessionId,true);
    return (await this.historyHeadAuthoritative(sessionId)).revision;
  }
  async editMessageAuthoritative(input: { sessionId: string; messageId: string; message: string; requestId: string }) {
    const session = await this.sessionSummaryAuthoritative(input.sessionId);
    if (session.sessionMetadata?.archivedAt || session.sessionMetadata?.deletedAt)
      throw new AgentRuntimeError('Session was not found.', 'NOT_FOUND', 404);
    if (session.sessionMetadata?.historyRollbackEnabled === false)
      throw new AgentRuntimeError('This conversation is append-only.', 'HISTORY_DISABLED', 409);
    if (!input.message.trim())
      throw new AgentRuntimeError('The edited message is empty.', 'VALIDATION_ERROR', 400);
    const previous = session.sessionMetadata?.lastHistoryEdit as {
      requestId: string; messageId: string; input: StreamTurnRequest;
    } | undefined;
    if (previous?.requestId === input.requestId) {
      if (previous.messageId !== input.messageId || previous.input.message !== input.message)
        throw new AgentRuntimeError('The edit request has different content.', 'REQUEST_CONFLICT', 409);
      return { sessionId: input.sessionId, revision: (await this.historyHeadAuthoritative(input.sessionId)).revision, input: previous.input };
    }
    await this.assertHistoryIdle(input.sessionId);
    await this.historyCommand({ sessionId: input.sessionId, requestId: historyReadRequest('reconcile', input.sessionId), operation: 'reconcile_stream', payload: {} });
    const head = await this.historyHeadAuthoritative(input.sessionId);
    const messages = await this.listMessageHistory(input.sessionId) as AgentRuntimeMessage[];
    const initial = input.messageId === `user-input-${input.sessionId}`;
    const original = initial
      ? messages.find(item => item.role === 'user' && item.metadata?.source === 'session_prompt') ?? messages.find(item => item.role === 'user')
      : messages.find(item => item.id === input.messageId);
    if (!original)
      throw new AgentRuntimeError('The message is no longer in this conversation. Refresh and retry.', 'MESSAGE_NOT_FOUND', 404);
    if (original.role !== 'user')
      throw new AgentRuntimeError('Only user messages can be edited.', 'VALIDATION_ERROR', 400);
    const attachments = original.contentParts?.filter(part => part.type !== 'text' || part.attachmentName);
    
    
    
    const references = storedTurnReferences(original.metadata?.references);
    const replacement: StreamTurnRequest = {
      message: input.message,
      ...(attachments?.length ? { contentParts: [{ type: 'text' as const, text: input.message }, ...attachments] } : {}),
      ...(references.length ? { references } : {}),
    };
    const replacesPrompt = initial || original.metadata?.source === 'session_prompt' || session.prompt === original.content;
    const historyFields = {
      ...(replacesPrompt ? { prompt: input.message } : {}),
      contextSnapshotId: null,
      sessionMetadata: {
        nativeBackend: null, latestSystemPrompt: null, turnReferences: null,
        ...(replacesPrompt ? { userPrompt: input.message, goalContent: input.message } : {}),
        lastHistoryEdit: { requestId: input.requestId, messageId: input.messageId, input: replacement },
      },
    };
    const requestId = `history-edit:${input.requestId}`;
    await this.controlCommand({ sessionId: input.sessionId, requestId: `history-begin:${requestId}`, operation: 'history_begin', payload: { historyRequestId: requestId } });
    try {
      const restored = await this.historyCommand({
        sessionId: input.sessionId, requestId, operation: 'truncate_message',
        payload: { messageId: original.id, expectedRevision: head.revision, metadata: { historyFields } },
      }) as { requestId: string; metadata: Record<string, unknown> };
      const revision = await this.completeHistoryRestore(input.sessionId, restored);
      return { sessionId: input.sessionId, revision, input: replacement };
    } catch (error) {
      await this.cancelUncommittedHistoryRestore(input.sessionId, requestId);
      throw error;
    }
  }
  private async assertHistoryIdle(sessionId: string) {
    await agentRuntimeStore.hydrateSessions();
    const members=agentRuntimeStore.listSessionTree(sessionId);
    for(const member of members) {
      
      const hot=await this.uiSnapshotAuthoritative(member.id);
      const control=await this.controlState(member.id) as {processLeases?:Array<{state:string;workerOwned?:boolean}>};
      const activeStatuses = ['running','queued','stopping','waiting_permission','waiting_input'];
      const activeRun = hot.run;
      const runBusy = Boolean(activeRun && activeStatuses.includes(activeRun.status));
      if(activeStatuses.includes(hot.session.status) || runBusy
        || control.processLeases?.some(lease=>lease.state!=='closed'&&!lease.workerOwned))
        throw new AgentRuntimeError('Stop the session and its agents before restoring history.','HISTORY_SESSION_BUSY',409);
    }
  }
  private async cancelUncommittedHistoryRestore(sessionId: string, requestId: string) {
    const pending = await pendingRuntimeFiles();
    const control = await this.controlState(sessionId) as { runtimeControl?: { historyRequestId?: string } };
    if (!pending.restores.some(item => item.sessionId === sessionId) && control.runtimeControl?.historyRequestId === requestId)
      await this.controlCommand({ sessionId, requestId: `history-cancel:${requestId}`, operation: 'history_cancel', payload: { historyRequestId: requestId } });
  }
  async applyHistoryAuthoritative(input: {sessionId:string;checkpointId:string;revision:number;requestId:string;action:'rollback'|'edit';message?:string;includeFiles?:boolean}) {
    await this.assertHistoryIdle(input.sessionId);
    await this.historyCommand({sessionId:input.sessionId,requestId:historyReadRequest('reconcile',input.sessionId),operation:'reconcile_stream',payload:{}});
    const preview=await this.previewHistoryAuthoritative(input.sessionId,input.checkpointId,input.includeFiles??true);
    if(preview.revision!==input.revision)throw new AgentRuntimeError('Conversation changed. Refresh history.','HISTORY_STALE',409);
    if(!preview.canApply)throw new AgentRuntimeError('Resolve independent file changes before restoring history.','FILE_CHANGED',409);
    const requestId=`history-restore:${input.requestId}`;
    await this.controlCommand({sessionId:input.sessionId,requestId:`history-begin:${requestId}`,operation:'history_begin',payload:{historyRequestId:requestId}});
    try {
      const restored=await fileCommand<{requestId:string;metadata:Record<string,unknown>}>(input.sessionId,'restore_checkpoint',{
        checkpointId:input.checkpointId,expectedRevision:input.revision,includeFiles:input.includeFiles??true,
        preservePaths:preview.preservedFiles.map(file=>JSON.stringify([file.root,file.path])),
      },requestId);
      const revision=await this.completeHistoryRestore(input.sessionId,restored);
      return {sessionId:input.sessionId,revision,...(input.action==='edit'&&input.message?{input:{message:input.message}}:{})};
    } catch(error) {
      await this.cancelUncommittedHistoryRestore(input.sessionId, requestId);
      throw error;
    }
  }
  async truncateHistoryAuthoritative(input: {sessionId:string;checkpointId:string;revision:number;requestId:string;mode:'session'|'session_and_workspace'}) {
    await this.assertHistoryIdle(input.sessionId);
    const checkpoint = await this.historyCheckpointById(input.sessionId, input.checkpointId);
    const messages = await this.listMessageHistory(input.sessionId) as AgentRuntimeMessage[];
    const index = messages.findIndex(item => item.id === checkpoint.metadata.messageId);
    if (index < 0) throw new AgentRuntimeError('History checkpoint message was not found.', 'CHECKPOINT_NOT_FOUND', 404);
    if (index === messages.length - 1) throw new AgentRuntimeError('The latest history node cannot be rolled back.', 'HISTORY_LATEST_NODE', 409);
    const head = await this.historyHeadAuthoritative(input.sessionId);
    if (head.revision !== input.revision) throw new AgentRuntimeError('Conversation changed. Refresh history.', 'HISTORY_STALE', 409);
    const requestId = `history-truncate:${input.requestId}`;
    if (input.mode === 'session_and_workspace') {
      
      const restored = await fileCommand<{ revision: number }>(input.sessionId, 'restore_checkpoint', {
        checkpointId: input.checkpointId, expectedRevision: input.revision,
        includeFiles: true, force: true, preservePaths: [],
      }, requestId);
      await fileCommand(input.sessionId, 'file_restore_ack', { requestId }, `history-ack:${requestId}`);
      await agentRuntimeStore.hydrateSession(input.sessionId, true);
      return { sessionId: input.sessionId, revision: restored.revision };
    }
    const restored = await this.historyCommand({
      sessionId: input.sessionId, requestId, operation: 'truncate_history',
      payload: { messageId: checkpoint.metadata.messageId, expectedRevision: input.revision,
        metadata: { ...checkpoint.metadata, historyFields: checkpoint.metadata.historyFields ?? {} } },
    }) as { revision: number };
    await agentRuntimeStore.hydrateSession(input.sessionId, true);
    return { sessionId: input.sessionId, revision: restored.revision };
  }
  async recoverHistoryAuthoritative(sessionId: string): Promise<void> {
    const control=await this.controlState(sessionId) as {runtimeControl?:{historyRequestId?:string}};
    const pending=(await pendingRuntimeFiles()).restores.find(item=>item.sessionId===sessionId);
    const snapshot=await this.uiSnapshotAuthoritative(sessionId);
    if(pending && snapshot.session.sessionMetadata?.lastHistoryRestore!==pending.requestId && !control.runtimeControl?.historyRequestId)
      await this.controlCommand({sessionId,requestId:historyReadRequest('recover-begin',sessionId),operation:'history_begin',payload:{historyRequestId:pending.requestId}});
    const result=await fileCommand<{recovered:boolean;requestId:string;metadata:Record<string,unknown>}>(sessionId,'file_recover',{});
    if(result.recovered) {
      await this.completeHistoryRestore(sessionId,result);
    } else if(control.runtimeControl?.historyRequestId) {
      const requestId=control.runtimeControl.historyRequestId;
      await this.controlCommand({sessionId,requestId:`history-cancel:${requestId}`,operation:'history_cancel',payload:{historyRequestId:requestId}});
    }
  }
  async cloneHistoryAuthoritative(input: {
    sourceSessionId: string;
    targetSessionId: string;
    checkpointId?: string;
    fullHistory?: boolean;
    revision: number;
    requestId: string;
    allowSourceChanges?: boolean;
    sessionMetadata?: Record<string, unknown>;
  }): Promise<{ revision: number; sourceRevision?: number; objectCount: number; sessionMetadata?: Record<string, unknown> }> {
    
    await this.assets.copySessionBindings(input.sourceSessionId, input.targetSessionId);
    
    try {
    const result = await this.historyCommand({
      sessionId: input.targetSessionId,
      requestId: `history-fork-copy:${input.requestId}`,
      operation: "fork_copy",
      payload: { sourceSessionId: input.sourceSessionId, checkpointId: input.checkpointId,
        fullHistory: input.fullHistory ?? false,
        expectedRevision: input.revision, allowSourceChanges: input.allowSourceChanges ?? false,
        sessionMetadata: input.sessionMetadata ?? {} },
    }) as { revision: number; sourceRevision?: number; objectCount: number; sessionMetadata?: Record<string, unknown> };
    return result;
    } catch (error) {
      
      if (error instanceof RuntimeSidecarError && error.code === "REQUEST_CONFLICT") throw error;
      
      const committed = await this.forkCopyResult(input.targetSessionId, input.requestId);
      if (committed) return committed;
      await this.assets.releaseForkAssets(input.targetSessionId);
      throw error;
    }
  }
  async forkCopyResult(sessionId: string, requestId: string) {
    const status = await this.historyCommand({ sessionId, requestId: historyReadRequest("fork-status", sessionId),
      operation: "fork_status", payload: { requestId: `history-fork-copy:${requestId}` } }) as {
        result: { revision: number; sourceRevision?: number; objectCount: number; sessionMetadata?: Record<string, unknown> } | null };
    return status.result;
  }
  
  async forkProgress(targetSessionId: string): Promise<{
    stage: "idle" | "scan" | "copy" | "publish";
    percent: number;
    bytes?: number;
    total?: number;
    records?: number;
    elapsedMs?: number;
  }> {
    return await this.historyCommandGlobal({
      scopeId: "fork-progress",
      requestId: historyReadRequest("fork-progress", targetSessionId),
      operation: "fork_progress",
      payload: {},
    }) as { stage: "idle" | "scan" | "copy" | "publish"; percent: number };
  }
  async purgeSessionAuthoritative(sessionId: string): Promise<void> {
    await this.historyCommandGlobal({ scopeId: sessionId, requestId: `purge:${sessionId}`,
      operation: "session_purge", payload: {} });
    const deletedAssetIds = await this.assets.purgeSessionBindings(sessionId);
    const { forgetDeletedSessionAssets } = await import("../media-assets.js");
    forgetDeletedSessionAssets(sessionId, deletedAssetIds);
  }
  async historyHeadAuthoritative(sessionId: string): Promise<{
    revision: number;
    objectId?: string;
  }> {
    return (await this.historyCommand({
      sessionId,
      requestId: historyReadRequest("head", sessionId),
      operation: "head_read",
      payload: {},
    })) as {
      revision: number;
      objectId?: string;
    };
  }
  private orderedHistory<T>(items: T[]): T[] {
    return [...items].sort((left, right) => {
      const leftRecord = left as Record<string, unknown>;
      const rightRecord = right as Record<string, unknown>;
      const leftSequence = Number(
        leftRecord.sequence ?? leftRecord.index ?? Number.NaN,
      );
      const rightSequence = Number(
        rightRecord.sequence ?? rightRecord.index ?? Number.NaN,
      );
      if (
        Number.isSafeInteger(leftSequence) &&
        Number.isSafeInteger(rightSequence) &&
        leftSequence !== rightSequence
      )
        return leftSequence - rightSequence;
      const leftTime = String(
        leftRecord.createdAt ??
          leftRecord.startedAt ??
          leftRecord.timestamp ??
          "",
      );
      const rightTime = String(
        rightRecord.createdAt ??
          rightRecord.startedAt ??
          rightRecord.timestamp ??
          "",
      );
      return (
        leftTime.localeCompare(rightTime) ||
        String(leftRecord.id ?? "").localeCompare(String(rightRecord.id ?? ""))
      );
    });
  }
  private encodeGraphCursor(
    sessionId: string,
    revision: number,
    cursor: unknown,
  ): string {
    return Buffer.from(
      JSON.stringify({ sessionId, revision, cursor }),
    ).toString("base64url");
  }
  private decodeGraphCursor(
    sessionId: string,
    revision: number,
    cursor?: string,
  ): unknown | undefined {
    if (!cursor) return undefined;
    try {
      const value = JSON.parse(
        Buffer.from(cursor, "base64url").toString("utf8"),
      ) as {
        sessionId?: unknown;
        revision?: unknown;
        cursor?: unknown;
      };
      if (
        value.sessionId !== sessionId ||
        value.revision !== revision ||
        !value.cursor
      )
        throw new Error("stale history cursor");
      return value.cursor;
    } catch {
      throw new AgentRuntimeError(
        "Conversation changed. Refresh history.",
        "HISTORY_STALE",
        409,
      );
    }
  }
  async historyEntityPageAuthoritative(
    sessionId: string,
    operation:
      | "list_messages"
      | "list_runs"
      | "list_steps"
      | "list_tool_calls"
      | "list_events"
      | "list_permissions",
    cursor?: string,
    limit = 256,
  ): Promise<{
    items: unknown[];
    cursor?: string;
    revision: number;
  }> {
    const head = await this.historyHeadAuthoritative(sessionId);
    const revision = Number.isSafeInteger(head.revision) ? head.revision : 0;
    if (!head.objectId) return { items: [], revision };
    const graphCursor = this.decodeGraphCursor(sessionId, revision, cursor);
    const page = (await this.historyCommand({
      sessionId,
      requestId: historyReadRequest(operation, sessionId),
      operation,
      payload: {
        cursor: graphCursor,
        limit,
        reverse: true,
        maxBytes: HISTORY_ENTITY_PAGE_BYTES,
        chunked: true,
      },
    })) as {
      items?: unknown[];
      cursor?: unknown;
      revision: number;
    };
    return {
      items: await hydrateHistoryValues(this.clientFactory()!, sessionId, page.items ?? []),
      revision: page.revision,
      ...(page.cursor
        ? { cursor: this.encodeGraphCursor(sessionId, page.revision, page.cursor) }
        : {}),
    };
  }
  async historyWindowAuthoritative(sessionId: string, cursor?: string, since?: string, preview = false, before?: string) {
    const key = JSON.stringify(['history-window', sessionId, cursor, since, preview, before]);
    return this.readOnce(key, () => this.readHistoryWindow(sessionId, cursor, since, preview, before));
  }
  private async readHistoryWindow(sessionId: string, cursor?: string, since?: string, preview = false, before?: string): Promise<{
    messages: AgentRuntimeMessage[];
    runs: AgentRun[];
    steps: AgentRunStep[];
    toolCalls: ToolCallRecord[];
    events: RuntimeEvent[];
    permissions: unknown[];
    removed: Array<{ collection: string; id: string }>;
    historyWindow: {
      revision: number; epoch: number; generation: number; messageLimit?: number;
      cursor?: string; olderCursor?: string; syncCursor?: string;
      hasEarlier: boolean; latest: boolean; detailsTruncated: boolean;
      incremental: boolean; hasMoreChanges?: boolean;
    };
  }> {
    const client = this.requireClient();
    const decode = (token?: string) => {
      if (!token) return undefined;
      if (token.length > 16_384) throw new AgentRuntimeError('Invalid history cursor.', 'INVALID_COMMAND', 400);
      try { return JSON.parse(Buffer.from(token, 'base64url').toString('utf8')); }
      catch { throw new AgentRuntimeError('Invalid history cursor.', 'INVALID_COMMAND', 400); }
    };
    
    const page = await this.historyCommand({ sessionId,
      requestId: historyReadRequest('history-sync', sessionId), operation: 'history_sync',
      payload: { cursor: decode(cursor), since: decode(since), transcript: true, limit: 100,
        ...(before ? { before: (() => {
          if (before.length > 16_384) throw new AgentRuntimeError('Invalid history boundary.', 'INVALID_COMMAND', 400);
          try { return JSON.parse(before); }
          catch { throw new AgentRuntimeError('Invalid history boundary.', 'INVALID_COMMAND', 400); }
        })() } : {}), ...(preview ? {preview: true} : {}) },
    }) as Awaited<ReturnType<RuntimeFacade['readHistoryWindow']>>;
    for (const field of ['messages', 'runs', 'steps', 'toolCalls', 'events', 'permissions'] as const) {
      const records = await hydrateHistoryValues(client, sessionId, page[field] as unknown[]);
      if (field === 'messages') for (const record of records as AgentRuntimeMessage[]) {
        
        if (record.metadata?.rustMessage) {
          const { rustMessage: _replay, ...metadata } = record.metadata;
          record.metadata = metadata;
        }
      }
      (page as unknown as Record<string, unknown>)[field] = page.historyWindow.incremental
        ? records : this.orderedHistory(records);
    }
    for (const field of ['olderCursor', 'syncCursor'] as const) {
      const token = page.historyWindow[field];
      page.historyWindow[field] = token ? Buffer.from(JSON.stringify(token)).toString('base64url') : undefined;
    }
    page.historyWindow.cursor = cursor;
    if (!page.historyWindow.incremental) page.historyWindow.messageLimit = 100;
    return page;
  }
  async historyTimelineAuthoritative(
    sessionId: string,
    before = Number.MAX_SAFE_INTEGER,
  ): Promise<{
    items: AgentRuntimeMessage[];
    next?: number;
    epoch: number;
  }> {
    const hot = await this.snapshotAuthoritative(sessionId);
    const messages: AgentRuntimeMessage[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 32 && messages.length < 256; page++) {
      const result = await this.historyEntityPageAuthoritative(
        sessionId,
        "list_messages",
        cursor,
        256,
      );
      messages.push(
        ...(result.items as AgentRuntimeMessage[]).filter(
          (message) =>
            (message.role === "user" || message.role === "assistant") &&
            Number(
              (
                message as {
                  sequence?: unknown;
                }
              ).sequence ?? Number.MAX_SAFE_INTEGER,
            ) < before,
        ),
      );
      if (!result.cursor) break;
      cursor = result.cursor;
    }
    const ordered = this.orderedHistory(messages);
    const page = ordered.slice(-256);
    const next =
      ordered.length > page.length
        ? Number(
            (
              page[0] as
                | {
                    sequence?: unknown;
                  }
                | undefined
            )?.sequence,
          )
        : undefined;
    return {
      items: page,
      next: Number.isSafeInteger(next) ? next : undefined,
      epoch: hot?.epoch ?? 0,
    };
  }
  async messageContentAuthoritative(
    sessionId: string,
    messageId: string,
    cursor = 0,
    expectedRevision?: number,
  ): Promise<{
    text: string;
    next?: number;
    revision: number;
  }> {
    if (!Number.isSafeInteger(cursor) || cursor < 0)
      throw new AgentRuntimeError("Invalid content cursor.", "INVALID_INPUT", 400);
    return this.historyCommand({ sessionId, requestId: historyReadRequest("message-content", sessionId),
      operation: "message_content", payload: { messageId, offset: cursor, revision: expectedRevision },
    }) as Promise<{ text: string; next?: number; revision: number }>;
  }

  async uiSnapshotAuthoritative(sessionId: string): Promise<UiSnapshotPayload> {
    const client = this.requireClient();
    
    
    
    if (!isChatSessionId(sessionId))
      throw new RuntimeSidecarError({
        type: "error",
        code: "PROJECTION_MISSING",
        message: "Session projection is not available.",
      });
    
    return decodeUiSnapshot(await client.uiSnapshot(sessionId), sessionId);
  }

  







  async uiSnapshotIfPresent(sessionId: string): Promise<UiSnapshotPayload | null> {
    const client = this.requireClient();
    if (!isChatSessionId(sessionId)) return null;
    const bytes = await client.uiSnapshotIfPresent(sessionId);
    return bytes === null ? null : decodeUiSnapshot(bytes, sessionId);
  }
  async uiTicket(sessionId: string, clientId: string) {
    const client = this.clientFactory();
    if (!client) throw new Error("Runtime sidecar discovery is not ready.");
    for (let attempt = 0; attempt < 2; attempt++) {
      const port = Number(process.env.SYNAX_RUNTIME_SIDECAR_PORT);
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw new Error("Runtime sidecar discovery is not ready.");
      const ticket = await client.issueTicket(sessionId, clientId);
      if (Number(process.env.SYNAX_RUNTIME_SIDECAR_PORT) !== port) continue;
      return {
        url: `ws://127.0.0.1:${port}/runtime`,
        token: ticket.token,
        expiresAtMs: ticket.expiresAtMs,
        clientId,
        sessionId,
        protocol: "synax.runtime.v2" as const,
      };
    }
    throw new Error("Runtime sidecar restarted during ticket issuance.");
  }
  async streamFence(
    sessionId: string,
    runId: string,
  ): Promise<{
    epoch: number;
    revision: number;
  }> {
    const client = this.requireClient();
    const snapshot = await client.snapshot(sessionId);
    if (snapshot.activeRunId !== runId)
      throw new Error("Runtime stream run is not active.");
    return { epoch: snapshot.epoch, revision: snapshot.revision };
  }
  async authoritativeRecordState(
    sessionId: string,
  ): Promise<RuntimeRecordState> {
    const client = this.requireClient();
    
    const ready = await client.connect();
    if (ready.capabilities.includes("record_state_v1")) {
      return decodeRuntimeRecordState(await client.recordState(sessionId));
    }
    const snapshot = decodeUiSnapshot(
      await client.uiSnapshot(sessionId),
      sessionId,
    );
    const session = snapshot.session;
    return {
      status: session.status,
      activeRunId: session.activeRunId ?? null,
      pendingResumeToken: session.pendingResumeToken ?? null,
      blockedReason: session.blockedReason ?? null,
      updatedAt: session.updatedAt,
    };
  }
  async appendStreamAuthoritative(input: RuntimeStreamInput): Promise<number> {
    const client = this.requireClient();
    const originals = input.chunks as AgentRunStreamChunk[];
    const chunks = originals.map(boundedStreamChunk);
    const externalized = originals.filter((chunk, index) => chunk !== chunks[index]);
    
    if (externalized.length)
      await this.persistStreamHistory(input.sessionId, externalized, undefined, {
        defer: false,
      });
    const ack = await client.appendStream({
      sessionId: input.sessionId,
      runId: input.runId,
      producerId: input.producerId,
      producerSequence: input.producerSequence,
      epoch: input.epoch,
      revision: input.revision,
      durability: "group_commit",
      events: chunks.map((chunk) => ({
        kind:
          typeof chunk === "object" && chunk && "type" in chunk
            ? String(
                (
                  chunk as {
                    type: unknown;
                  }
                ).type,
              )
            : "runtime_chunk",
        payload: Buffer.from(
          JSON.stringify({ schema: 1, chunk, state: input.state }),
        ),
      })),
    });
    const match = /^stream:\d+-(\d+)$/.exec(ack.request);
    if (!match)
      throw new Error(
        "Runtime stream acknowledgement did not include a valid sequence range.",
      );
    return Number(match[1]);
  }
  async replayAuthoritative(
    sessionId: string,
    after: number,
    runId?: string,
  ): Promise<
    Array<{
      sequence: number;
      runId: string;
      payload: Uint8Array;
    }>
  > {
    const client = this.requireClient();
    let events: Array<{ sequence: number; runId: string; payload: Uint8Array }>;
    try {
      events = (await client.replay(sessionId, after)).events;
    } catch (error) {
      if (!(error instanceof RuntimeSidecarError) || error.code !== "CURSOR_EXPIRED") throw error;
      const snapshot = await client.snapshot(sessionId);
      const retainedFrom = (snapshot as { retained_from?: number }).retained_from ?? 1;
      throw new ReplayWindowExpired(retainedFrom);
    }
    return events
      .filter((event) => !runId || event.runId === runId)
      .map((event) => ({
        sequence: event.sequence,
        runId: event.runId,
        payload: event.payload,
      }));
  }
  
  async sessionTail(input: SessionTailInput): Promise<RuntimeSessionTailSnapshot> {
    const { sessionId, runId, after, textAfter } = input;
    if (!sessionId?.trim() || !runId?.trim())
      throw new AgentValidationError("Session tail requires a session id and a run id.");
    if (!Number.isSafeInteger(after) || after < 0 || !Number.isSafeInteger(textAfter) || textAfter < 0)
      throw new AgentValidationError("Invalid session tail cursor.");
    const stateJson = await this.controlClient().sessionTail({ sessionId, runId, after, textAfter });
    let parsed: unknown;
    try { parsed = decodeSidecarJson<unknown>(stateJson); }
    catch (error) {
      throw new AgentValidationError(`Session tail payload is not JSON: ${error instanceof Error ? error.message : String(error)}`);
    }
    const snapshot = parseSessionTailSnapshot(parsed);
    if (snapshot.runId !== runId)
      throw new AgentValidationError("Session tail payload answered for another run.");
    return snapshot;
  }
  async snapshotAuthoritative(sessionId: string) {
    const client = this.requireClient();
    return await client.snapshot(sessionId);
  }
}
export const runtimeFacade = new RuntimeFacade();
