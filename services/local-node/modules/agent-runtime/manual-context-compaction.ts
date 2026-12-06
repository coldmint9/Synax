import { randomUUID } from "node:crypto";
import { agentRuntimeStore as store } from "./session-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { resolveSessionBackend } from "./backends/backend-binding.js";
import { resolveCompactionModelRef } from "./backends/compaction-model.js";
import { AgentRuntimeError, AgentValidationError } from "./runtime-errors.js";
import { projectWorkContext } from "./context-projection.js";
import { buildLoopToolSet } from "./loop-ai-tools.js";
import { toolRegistry } from "./tool-registry.js";
import { prepareCheckpointContext } from "./checkpoint-projection.js";
import { resolveMaxRequestBytes } from "./context-payload-budget.js";
import { buildNativeStepContext } from "./native-step-context.js";
import { resolveGatewaySelection } from "../../infrastructure/llm-runtime/gateway.js";
import { modelIdFromRef } from "../../infrastructure/llm-runtime/resolver.js";
import { resolveOutputReserve } from "../../infrastructure/llm-runtime/model-output-limits.js";
import { mapThinkingModeToReasoningEffort } from "../../infrastructure/llm-runtime/thinking-mode-strategy.js";
import { resolveMediaMessages } from "./media-capabilities.js";
import { historyMediaReplay, restoreHistoryMedia } from "./backends/history-media-replay.js";
import { modelContentParts, userModelContentParts } from "./media-assets.js";
import { nativeCapabilitiesEnabled } from "./native-capabilities/policy.js";
import { skillAgentBridge } from "../skills/agent-bridge.js";
import { persistCheckpointNotice, publishCheckpointState, type ManualCheckpointRun } from "./checkpoint-service.js";
import { beginProgress } from "./context-compaction-progress.js";
import { isManualContextCompactionActive, trackManualContextCompaction } from "./context-compaction-state.js";
import type { ContextCompactionEstimate, ContextCompactionState } from "./context-compaction-types.js";
import { currentRuntimeHostId } from "./runtime-recovery.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";

export interface ContextCompactionResult {
  compacted: boolean;
  originalTokens: number;
  tokens: number;
  messageCount: number;
  reason: string;
  estimate?: ContextCompactionEstimate;
}

const ACTIVE_STATES = new Set([
  "queued",
  "running",
  "stopping",
  "waiting_permission",
  "waiting_input",
]);


export function assertSessionCanCompact(sessionId: string): void {
  const session = store.getSession(sessionId);
  if (resolveSessionBackend(sessionId).id !== "native") {
    throw new AgentValidationError(
      "This backend manages its own context compaction.",
    );
  }
  const control = session.sessionMetadata?.runtimeControl as
    | { state?: string }
    | undefined;
  if (
    ACTIVE_STATES.has(session.status) ||
    ["stopping", "unconfirmed"].includes(control?.state ?? "") ||
    store.listRuns(sessionId).some((run) =>
      run.metadata?.kind !== "context-compaction" && ACTIVE_STATES.has(run.status)
    )
  ) {
    throw new AgentRuntimeError(
      "Wait for the current run to finish before compacting context.",
      "SESSION_BUSY",
      409,
    );
  }
}


export function compactSessionContext(
  sessionId: string,
): ContextCompactionResult {
  assertSessionCanCompact(sessionId);
  const stats = store.getSessionStats(sessionId);
  const projection = projectWorkContext({
    sessionId,
    canRetainSkill: (skillId) => skillAgentBridge.canRetainForContext(sessionId, skillId),
    toolSet: buildLoopToolSet(toolRegistry.listForSession(sessionId), undefined, { stableNames: nativeCapabilitiesEnabled(store.getSession(sessionId)) }),
    contextLimit: stats.contextLimit,
    outputReserve: Math.min(8192, Math.floor(stats.contextLimit / 4)),
    systemTokens: 0,
    model: modelIdFromRef(resolveCompactionModelRef(sessionId)),
    forceCompact: true,
  });
  return {
    compacted: projection.compacted,
    originalTokens: projection.originalTokens,
    tokens: projection.tokens,
    messageCount: projection.messages.length,
    reason: projection.compaction?.reason ?? "no-compressible-history",
  };
}


export async function compactSessionContextWithLlm(
  sessionId: string,
  signal?: AbortSignal,
  ownerId?: string,
  
  requestedModel?: string,
  manual?: ManualCheckpointRun,
): Promise<ContextCompactionResult> {
  assertSessionCanCompact(sessionId);
  const session = store.getSession(sessionId);
  const modelRef = resolveCompactionModelRef(sessionId, requestedModel);
  const selection = await resolveGatewaySelection({ projectId: session.projectId, purpose: "context-compaction", model: modelRef });
  const prepared = await buildNativeStepContext(sessionId, { model: selection.modelId }, session.prompt, 1);
  await store.flushSession(sessionId);
  const contextLimit = selection.modelDef.contextLimit ?? 200_000;
  const result = await prepareCheckpointContext({
    sessionId, projectId: session.projectId, model: selection.modelId, modelRef: selection.model, ...prepared, force: true, signal, ownerId, manual,
    
    
    maxRequestBytes: resolveMaxRequestBytes(selection.config, selection.apiFormat),
    budget: { contextLimit, inputLimit: selection.modelDef.inputLimit,
      outputReserve: resolveOutputReserve(selection.modelDef, session.reasoningEffort ?? mapThinkingModeToReasoningEffort(session.thinkingMode)) },
    resolve: async message => {
      if (message.role === "user" && message.contentParts?.length)
        return [{ role: "user", content: userModelContentParts(message.contentParts) }];
      if (message.metadata?.rustMessage) {
        const canonical = message.metadata.rustMessage as { continuationMessages?: unknown[] };
        const replay = Array.isArray(canonical.continuationMessages) && canonical.continuationMessages.length
          ? canonical.continuationMessages : [canonical];
        return await restoreHistoryMedia(replay, historyMediaReplay(session.projectId)) as unknown[];
      }
      if (message.contentParts?.length && message.role === "assistant")
        return resolveMediaMessages([{ role: message.role, content: modelContentParts(message.contentParts) }], selection, session.projectId);
      return [{ role: message.role, content: [{ type: "text", text: message.content }] }];
    },
  });
  return {
    compacted: result.compacted,
    originalTokens: result.originalTokens,
    tokens: result.tokens,
    messageCount: result.prompt.length,
    reason: result.compacted ? "checkpoint-committed" : "no-beneficial-checkpoint",
    ...(result.compacted ? { estimate: {
      modelRef: selection.model, total: result.tokens, limit: contextLimit,
      completedAt: new Date().toISOString(),
    } } : {}),
  };
}







export function startManualContextCompaction(
  sessionId: string,
  requestedModel?: string,
): { accepted: true; status: "compacting" } {
  if (isManualContextCompactionActive(sessionId))
    return { accepted: true, status: "compacting" };
  assertSessionCanCompact(sessionId);
  const runId = `run_cmp_${randomUUID()}`;
  const startedAt = new Date().toISOString();
  const initial: ContextCompactionState = {
    id: `context:${runId}`, status: "running", startedAt, requestId: null,
    progress: beginProgress(),
  };
  const ownerId = initial.id;
  const untrack = trackManualContextCompaction(sessionId);
  publishCheckpointState(sessionId, initial);
  void Promise.resolve().then(async () => {
    let lockAttempted = false;
    let locked = false;
    let terminal: ContextCompactionState | undefined;
    let outcome: ContextCompactionState;
    try {
      lockAttempted = true;
      await runtimeSessionControl.controlCommand({
        sessionId, requestId: `lock:${runId}`, operation: "compaction_lock",
        payload: { ownerId, hostId: currentRuntimeHostId() },
      });
      locked = true;
      await store.hydrateExecutionSession(sessionId);
      const result = await compactSessionContextWithLlm(sessionId, undefined, ownerId, requestedModel, {
        runId, startedAt,
        onState(state) {
          if (state.status === "running") publishCheckpointState(sessionId, state);
          else terminal = state;
        },
      });
      outcome = terminal ?? {
        ...initial, status: "completed", completedAt: new Date().toISOString(),
        compacted: result.compacted, progress: 100,
        ...(result.compacted ? { compressedTokens: result.tokens, messageCount: result.messageCount } : {}),
      };
      if (result.estimate) outcome = { ...outcome, estimate: result.estimate };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn({ sessionId, error: message }, "[context] manual compaction failed");
      outcome = terminal ?? {
        ...initial, status: "failed", completedAt: new Date().toISOString(), error: message.slice(0, 1000),
      };
    }
    try {
      if (locked && !terminal) await persistCheckpointNotice(sessionId, outcome);
    } catch (error) {
      logger.warn({ sessionId, error: String(error) }, "Manual compaction notice could not be persisted");
    } finally {
      if (lockAttempted) {
        try {
          await runtimeSessionControl.controlCommand({
            sessionId, requestId: `unlock:${runId}`, operation: "compaction_unlock",
            payload: { ownerId, ...(outcome.estimate ? { estimate: outcome.estimate } : {}) },
          });
        } catch (error) {
          logger.warn({ sessionId, error: String(error) }, "Manual compaction lock could not be released");
        }
      }
      untrack();
      publishCheckpointState(sessionId, outcome);
    }
  });
  return { accepted: true, status: "compacting" };
}
