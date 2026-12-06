import { createHash, randomUUID } from "node:crypto";
import { buildContextCheckpoint, type CheckpointTextSlice } from "./checkpoint-builder.js";
import { CHECKPOINT_MAX_SUMMARY_TOKENS, type ContextBudget, type ContextCheckpoint } from "./context-checkpoint.js";
import { countTokens } from "./context-tokenizer.js";
import { CONTEXT_COMPACTION_MIN_TIMEOUT_MS, CONTEXT_COMPACTION_MAX_TIMEOUT_MS } from "./context-compaction-policy.js";
import { beginProgress, createProgressReporter, COMMITTING_PROGRESS, FINALIZING_PROGRESS } from "./context-compaction-progress.js";
import { runtimeClient, decode, markAuxiliaryUsageActivity } from "./sidecar/runtime-repository.js";
import { createGatewayStream } from "../../infrastructure/llm-runtime/gateway.js";
import { emitSessionLive } from "../../infrastructure/runtime/ipc/agent-session-protocol.js";
import type { ContextCompactionState } from "./context-compaction-types.js";
import type { AgentRuntimeMessage } from "./contracts.js";
import { currentExecutionContext } from "../../infrastructure/runtime/execution-context.js";
import { logger } from "../../infrastructure/runtime/logger.js";




const CHECKPOINT_PROVIDER_RETRIES = 3;

export interface CheckpointHead {
  checkpoint: ContextCheckpoint | null;
  checkpointObjectId?: string;
  active: {
    runId: string; stepId: string; status: string; startedAt: string;
    throughRevision: number; throughStepId: string; sourceFingerprint: string;
    indexGeneration: number;
    boundaryAt?: string;
  } | null;
  revision: number;
  generation: number;
  latestStepId: string | null;
  throughRevision?: number | null;
}

async function command<T>(sessionId: string, operation: string, payload: unknown, requestId: string = randomUUID()): Promise<T> {
  return decode<T>(await runtimeClient().historyCommand({ sessionId, operation, payload, requestId }));
}

function isTerminalCompactionError(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  if (code === "HISTORY_NOT_FOUND" || code === "READ_ONLY_HISTORY") return true;
  const text = error instanceof Error ? error.message : String(error);
  return /COMPACTION_(CONFIGURATION_CHANGED|SOURCE_CHANGED|OWNER_SUPERSEDED|SUPERSEDED|EXPIRED)|REVISION_CONFLICT/.test(text);
}



async function commandWithRetry<T>(
  sessionId: string,
  operation: string,
  payload: unknown,
  requestId: string,
  attempts = 3,
): Promise<T> {
  let last: unknown;
  for (let attempt = 0; attempt < attempts; attempt++) {
    try {
      return await command<T>(sessionId, operation, payload, requestId);
    } catch (error) {
      last = error;
      if (isTerminalCompactionError(error) || attempt === attempts - 1) throw error;
      await new Promise(resolve => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
  throw last instanceof Error ? last : new Error(String(last));
}

function safeRequestId(prefix: string, value: unknown): string {
  const digest = createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);
  return `${prefix}:${digest}`;
}

export function readCheckpointHead(sessionId: string): Promise<CheckpointHead> {
  return command(sessionId, "context_current", {});
}

export function recoverCheckpointHead(sessionId: string): Promise<CheckpointHead> {
  return command(sessionId, "context_recover", {});
}

function checkpointMessage(sessionId: string, state: ContextCompactionState): AgentRuntimeMessage {
  return {
    id: state.id, sessionId, runId: state.runId ?? null, stepId: state.stepId ?? null, role: "system",
    content: state.status === "running" ? "正在压缩上下文" : state.status === "failed" ? "上下文压缩失败" : state.compacted ? "上下文已压缩" : "上下文无需进一步压缩",
    createdAt: state.startedAt, metadata: { source: "context_compaction", contextCompaction: state },
  };
}

export function publishCheckpointState(sessionId: string, state: ContextCompactionState): void {
  try { emitSessionLive(sessionId, { type: "context_compaction_state", state, message: checkpointMessage(sessionId, state) }); }
  catch (error) { logger.warn({ sessionId, error: String(error) }, "Context checkpoint notification failed"); }
}

export async function persistCheckpointNotice(sessionId: string, state: ContextCompactionState): Promise<void> {
  await commandWithRetry(sessionId, "append_entities", {
    objects: [{ kind: "runtime.message", value: checkpointMessage(sessionId, state) }],
  }, `notice:${state.id}`);
}

export interface ManualCheckpointRun {
  runId: string;
  startedAt: string;
  onState(state: ContextCompactionState): void;
}

type CheckpointUsage = Pick<ContextCompactionState, "originalTokens" | "compressedTokens" | "messageCount">;

export async function runSessionCheckpoint(input: {
  sessionId: string;
  projectId: string;
  
  model?: string;
  
  modelRef?: string;
  budget: ContextBudget;
  summaryBudget: number;
  
  timeoutMs?: number;
  signal?: AbortSignal;
  ownerId?: string;
  manual?: ManualCheckpointRun;
  recompact?: boolean;
  head?: CheckpointHead;
  

  validate(checkpoint: ContextCheckpoint): Promise<boolean | CheckpointUsage> | boolean | CheckpointUsage;
}): Promise<ContextCheckpoint | null> {
  const timeoutMs = Math.min(input.timeoutMs ?? CONTEXT_COMPACTION_MIN_TIMEOUT_MS, CONTEXT_COMPACTION_MAX_TIMEOUT_MS);
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = input.signal ? AbortSignal.any([input.signal, timeout]) : timeout;
  signal.throwIfAborted();
  let head = input.head ?? await readCheckpointHead(input.sessionId);
  if (head.active?.status === "running") head = await recoverCheckpointHead(input.sessionId);
  if (!head.latestStepId || !input.recompact && head.checkpoint?.throughStepId === head.latestStepId) return null;
  const runId = input.manual?.runId ?? `run_cmp_${randomUUID()}`;
  const notify = (active: NonNullable<CheckpointHead["active"]>, status: ContextCompactionState["status"], extra: Partial<ContextCompactionState> = {}) => {
    const state: ContextCompactionState = {
      id: `context:${runId}`, runId, stepId: active.stepId,
      throughStepId: active.throughStepId, throughRevision: active.throughRevision, boundaryAt: active.boundaryAt,
      status, startedAt: input.manual?.startedAt ?? active.startedAt, requestId: null,
      ...(status === "running" ? {} : { completedAt: new Date().toISOString() }), ...extra,
    };
    if (input.manual) input.manual.onState(state);
    else publishCheckpointState(input.sessionId, state);
  };
  const authority = { ownerId: input.ownerId, executionContext: currentExecutionContext() };
  let active: NonNullable<CheckpointHead["active"]> | undefined;
  let committed = false;
  let reporting = true;
  let usage: CheckpointUsage | undefined;
  try {
    active = await commandWithRetry<NonNullable<CheckpointHead["active"]>>(input.sessionId, "context_begin", {
      runId, stepId: `stp_cmp_${randomUUID()}`, throughStepId: head.latestStepId,
      expectedRevision: head.revision, model: input.modelRef ?? input.model ?? null, timeoutMs,
      ...(input.manual ? { startedAt: input.manual.startedAt } : {}),
      ...authority,
    }, `begin:${runId}`);
    notify(active, "running", { progress: beginProgress() });
    const started = active;
    
    const reportProgress = createProgressReporter(percent => {
      if (reporting) notify(started, "running", { progress: percent });
    });
    async function* pages(): AsyncGenerator<CheckpointTextSlice[]> {
      let cursor: unknown = null;
      do {
        signal.throwIfAborted();
        const page = await commandWithRetry<{ items: CheckpointTextSlice[]; cursor: unknown }>(input.sessionId, "context_messages", {
          fromRevision: head.checkpoint?.throughRevision ?? 0,
          throughRevision: started.throughRevision, generation: started.indexGeneration, cursor,
        }, safeRequestId(`messages:${runId}`, cursor ?? "root"));
        signal.throwIfAborted();
        if (page.cursor && JSON.stringify(page.cursor) === JSON.stringify(cursor)) throw new Error("checkpoint_cursor_did_not_advance");
        yield page.items;
        cursor = page.cursor;
      } while (cursor);
    }
    let usageSequence = 0;
    const checkpoint = await buildContextCheckpoint({
      identity: { version: 1, id: `cmp_${randomUUID()}`, sessionId: input.sessionId,
        compactionRunId: runId, throughRevision: started.throughRevision, throughStepId: started.throughStepId,
        sourceFingerprint: started.sourceFingerprint, createdAt: new Date().toISOString() },
      previous: head.checkpoint, recompact: input.recompact, pages: pages(), budget: input.budget,
      summaryBudget: Math.min(input.summaryBudget, CHECKPOINT_MAX_SUMMARY_TOKENS),
      countTokens: text => countTokens(text, input.model), signal, onProgress: reportProgress,
      generate: async request => {
        request.signal.throwIfAborted();
        let onAbort!: () => void;
        const aborted = new Promise<never>((_, reject) => {
          onAbort = () => reject(request.signal.reason);
          request.signal.addEventListener("abort", onAbort, { once: true });
        });
        const streamed = (async () => {
          const stream = await createGatewayStream({
            projectId: input.projectId, model: input.modelRef ?? input.model, purpose: "context-compaction",
            messages: [{ role: "system", content: request.instructions }, { role: "user", content: request.data }],
            
            temperature: 0.2, maxTokens: request.maxOutputTokens,
            
            maxRetries: CHECKPOINT_PROVIDER_RETRIES, retryAfterContent: true,
            responseOptions: { store: false },
          }, request.signal);
          let outputTokens = 0;
          for await (const event of stream.fullStream) {
            if (event.type !== "text-delta") continue;
            
            outputTokens += countTokens(event.text, input.model);
            request.onOutputTokens?.(outputTokens);
          }
          return stream.result;
        })();
        const result = await Promise.race([aborted, streamed]).finally(() => request.signal.removeEventListener("abort", onAbort));
        request.signal.throwIfAborted();
        const usage = { id: `usage_${runId}_${usageSequence++}`, sessionId: input.sessionId, runId,
          purpose: "context-compaction", startedAt: started.startedAt,
          completedAt: new Date().toISOString(), usage: result.usage };
        try {
          await commandWithRetry(input.sessionId, "append_entities", { objects: [{ kind: "runtime.aux_usage", value: usage }] }, `usage:${usage.id}`);
          await markAuxiliaryUsageActivity(input.sessionId, usage.id);
        } catch (error) {
          
          logger.warn({ sessionId: input.sessionId, runId, error: String(error) }, "Context checkpoint usage write skipped");
        }
        return { text: result.text, finishReason: result.finishReason };
      },
    });
    signal.throwIfAborted();
    if (checkpoint) reportProgress(FINALIZING_PROGRESS);
    const validation = checkpoint && await input.validate(checkpoint);
    if (!checkpoint || !validation) {
      reporting = false;
      await commandWithRetry(input.sessionId, "context_finish", { runId, status: "completed" }, `finish:${runId}`);
      notify(active, "completed", { compacted: false });
      return null;
    }
    signal.throwIfAborted();
    usage = typeof validation === "object" ? validation : undefined;
    reportProgress(COMMITTING_PROGRESS);
    await commandWithRetry(input.sessionId, "context_commit", { checkpoint, usage, ...authority }, `commit:${runId}`);
    committed = true;
    reporting = false;
    notify(active, "completed", {
      compacted: true,
      checkpointId: checkpoint.id,
      progress: 100,
      ...usage,
    });
    return checkpoint;
  } catch (error) {
    reporting = false;
    const message = error instanceof Error ? error.message : String(error);
    
    let current: CheckpointHead | null = null;
    try {
      current = await readCheckpointHead(input.sessionId);
    } catch {
      
    }
    if (!active && current?.active?.runId === runId) active = current.active;
    if (committed || current?.checkpoint?.compactionRunId === runId) {
      if (active) notify(active, "completed", { compacted: true, checkpointId: current?.checkpoint?.id, progress: 100, ...usage });
      return current?.checkpoint ?? null;
    }
    if (active && current?.active?.runId === runId && current.active.status === "completed") {
      notify(active, "completed", { compacted: false });
      return null;
    }
    
    try {
      await commandWithRetry(input.sessionId, "context_finish", {
        runId,
        status: signal.aborted ? "interrupted" : "failed",
        error: message.slice(0, 1000),
      }, `fail:${runId}`);
    } catch (finishError) {
      const finishMessage = finishError instanceof Error ? finishError.message : String(finishError);
      if (!finishMessage.includes("COMPACTION_SUPERSEDED")) {
        
        logger.warn({ sessionId: input.sessionId, runId, error: finishMessage }, "Context checkpoint terminal write failed");
      }
      
      try {
        await commandWithRetry(input.sessionId, "context_recover", {}, `recover:${runId}`);
      } catch (recoveryError) {
        logger.warn({ sessionId: input.sessionId, runId, error: String(recoveryError) }, "Context checkpoint recovery failed");
      }
    }
    if (active) notify(active, "failed", { error: message });
    throw error;
  }
}
