import { onRunObservation, observeRunRealtime, setRunRealtimeObservation, type RunRealtimeCheckpoint } from "./runRealtime";
import { RustRuntimeConnection, type RuntimeBootstrap } from './rustRuntimeConnection';
import { useRuntimeConnectionStore } from '../../shared/state/runtimeConnectionStore';
import type { LlmRetryState } from "../../../../services/local-node/infrastructure/llm-runtime/retry-state";
export type { LlmRetryState } from "../../../../services/local-node/infrastructure/llm-runtime/retry-state";
import { AuthenticatedEventSource } from "./authenticatedEventSource";
import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import { acquirePoller } from "../../shared/core/scheduler";
import type { ConversationGitStateEvent } from '../../../../services/local-node/modules/agent-runtime/conversation-git/contracts';
import {
  RuntimeStreamProjector,
  type RuntimeSnapshotEvent,
  type RuntimeSnapshot,
  type RuntimeStreamRecord,
} from "./runtimeStream";
import type {
  AgentGoalTiming,
  AgentRun,
  AgentRunStep,
  AgentSession,
  RuntimeEvent,
  AgentRuntimeMessage,
  ContextCompactionState,
  ToolCallRecord,
  PermissionDecision,
} from "./agentRuntime";

export type SessionLiveEvent =
  | ConversationGitStateEvent
  | { type: 'domain_reconnected'; sessionId: string }
  | { type: 'transcript_reconcile'; sessionId: string }
  | { type: "conversation_git_messages"; messages: AgentRuntimeMessage[] }
  | { type: "execution_status"; sessionId: string; runId: string; execution: import("./agentRuntime").ToolExecutionProgress }
  | { type: "message"; message: AgentRuntimeMessage }
  | { type: "event"; event: RuntimeEvent }
  | { type: "permission_updated"; permission: PermissionDecision }
  | { type: "input_queue_changed"; sessionId: string; queueRevision: number }
  | { type: "goal_timing_changed"; sessionId: string; timing: AgentGoalTiming | null }
  | RuntimeSnapshotEvent
  | { type: "media_job"; jobId: string; status: string; resultAssetIds: string[] }
  | {
      type: "context_compaction_state";
      state: ContextCompactionState;
      message: AgentRuntimeMessage;
    }
  | { type: "retry_status"; stepId: string; retry: LlmRetryState }
  | {
      type: "runtime_state";
      sessionId: string;
      patch: Partial<AgentSession>;
      run?: AgentRun;
      reset: boolean;
      refresh: boolean;
    }
  | {
      type: "step_started";
      stepId: string;
      stepIndex: number;
      step?: AgentRunStep;
      
      fromStart?: boolean;
    }
  | {
      type: "message_delta";
      stepId: string;
      delta: string;
      outputTokens?: number;
    }
  | {
      type: "thought_delta";
      stepId: string;
      delta: string;
      thinkingTokens?: number;
    }
  | { type: "tool_call"; stepId: string; toolCall: ToolCallRecord }
  | { type: "tool_result"; stepId: string; toolCall: ToolCallRecord }
  | { type: "context_compaction_started"; event?: RuntimeEvent }
  | {
      type: "context_compacted";
      stepId: string;
      originalTokens: number;
      compressedTokens: number;
      messageCount: number;
      event?: RuntimeEvent;
    }
  | { type: "context_compaction_failed"; error: string; event?: RuntimeEvent };

const ACTIVE_SESSION_STATUSES = new Set<AgentSession["status"]>([
  "running",
  "queued",
  "waiting_permission",
  "waiting_input",
]);

function isTerminalLifecycleEvent(event: SessionLiveEvent): boolean {
  if (event.type === "runtime_state") {
    return typeof event.patch.status === "string" &&
      !ACTIVE_SESSION_STATUSES.has(event.patch.status);
  }
  if (event.type === "runtime_snapshot") {
    return !ACTIVE_SESSION_STATUSES.has(event.session.status);
  }
  return false;
}

const TRANSCRIPT_FALLBACK_MS = 2_000;
const fallbackReaders = new Map<string, Set<() => void>>();


function pollTranscript(sessionId: string, reconcile: () => void): () => void {
  const readers = fallbackReaders.get(sessionId) ?? new Set();
  fallbackReaders.set(sessionId, readers);
  readers.add(reconcile);
  const tick = () => { for (const reader of readers) reader(); };
  const release = acquirePoller(`transcript-fallback:${sessionId}`, TRANSCRIPT_FALLBACK_MS, tick, { onResume: tick });
  reconcile();
  return () => {
    readers.delete(reconcile);
    release();
    if (!readers.size) fallbackReaders.delete(sessionId);
  };
}



export function sessionLiveStream(
  sessionId: string, onEvent: (event: SessionLiveEvent) => void, onError?: (err: Event) => void,
  resume?: RunRealtimeCheckpoint,
): () => void {
  const observationOwner = {};
  let activeRun: string | null = null;
  let stopRun: (() => void) | undefined;
  let stopPolling: (() => void) | undefined;
  const unavailable = new Set<string>();
  let settledStepIds: string[] = [];
  const reconcile = () => onEvent({ type: 'transcript_reconcile', sessionId });
  const startPolling = () => { stopPolling ??= pollTranscript(sessionId, reconcile); };
  const stopHistoryFallback = () => { stopPolling?.(); stopPolling = undefined; };
  const stopLiveTail = () => {
    setRunRealtimeObservation(sessionId, null, observationOwner);
    stopRun?.(); stopRun = undefined;
  };
  const finishActiveRun = () => {
    if (activeRun) {
      unavailable.add(activeRun);
      if (unavailable.size > 64) unavailable.delete(unavailable.values().next().value!);
    }
    activeRun = null;
    stopLiveTail();
    stopHistoryFallback();
  };
  const start = (runId: string | null) => {
    if (!runId) { finishActiveRun(); reconcile(); return; }
    if (activeRun === runId || unavailable.has(runId)) return;
    finishActiveRun();
    activeRun = runId;
    setRunRealtimeObservation(sessionId, runId, observationOwner);
    stopRun = observeRunRealtime(
      sessionId,
      runId,
      event => {
        
        if (event.type === 'goal_timing_changed') return;
        stopHistoryFallback();
        onEvent(event);
        if (isTerminalLifecycleEvent(event)) {
          finishActiveRun();
          reconcile();
        }
      },
      () => {
        stopLiveTail();
        startPolling();
      },
      resume,
      settledStepIds,
      () => { finishActiveRun(); reconcile(); },
      startPolling,
    );
    resume = undefined;
  };
  const core = new Set(['runtime_snapshot', 'runtime_state', 'message', 'event', 'permission_updated',
    'execution_status', 'step_started', 'retry_status', 'message_delta', 'thought_delta', 'tool_call', 'tool_result']);
  const receive = (event: SessionLiveEvent, recordRunId?: string) => {
    if (event.type === 'runtime_snapshot') settledStepIds = event.completedStepIds;
    const run = event.type === 'runtime_snapshot' || event.type === 'runtime_state' ? event.run : undefined;
    if (run && ['queued', 'running'].includes(run.status)) start(run.id);
    const terminal = isTerminalLifecycleEvent(event);
    const reportedRunId = run?.id ?? recordRunId;
    
    if (activeRun && terminal && (reportedRunId ? reportedRunId !== activeRun : event.type === 'runtime_snapshot')) return;
    
    if (stopRun && core.has(event.type) && !terminal && event.type !== 'tool_call') return;
    const settled = activeRun && terminal;
    if (settled) finishActiveRun();
    onEvent(event);
    if (settled) reconcile();
  };
  const unsubscribe = onRunObservation(sessionId, start);
  const stopDurable = durableSessionLiveStream(sessionId, receive, onError);
  return () => { unsubscribe(); finishActiveRun(); stopDurable(); };
}


export const LIVE_STALL_AFTER_FAILURES = 4;

export const LIVE_STALL_REFRESH_MS = 30_000;

function durableSessionLiveStream(
  sessionId: string,
  onEvent: (event: SessionLiveEvent, runId?: string) => void,
  onError?: (err: Event) => void,
): () => void {
  const desktop = (window as unknown as { electronAPI?: {
    getRuntimeConnection?: (sessionId: string, clientId: string, snapshot: boolean) => Promise<RuntimeBootstrap>;
  } }).electronAPI;
  if (!desktop?.getRuntimeConnection) return nodeSessionLiveStream(sessionId, onEvent, onError);
  const projector = new RuntimeStreamProjector();
  const clientId = crypto.randomUUID();
  const auxiliary = new AuthenticatedEventSource(`/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/stream?auxiliary=1`);
  auxiliary.onopen = () => onEvent({ type: 'domain_reconnected', sessionId });
  for (const type of ['tool_call', 'context_compaction_started', 'context_compacted', 'context_compaction_failed', 'context_compaction_state', 'media_job', 'conversation_git_messages', 'conversation_git_state']) {
    auxiliary.addEventListener(type, event => {
      try { onEvent(JSON.parse(event.data) as SessionLiveEvent); }
      catch (error) { console.error(`Invalid ${type} event`, error); }
    });
  }
  let fallback: (() => void) | undefined;
  let failures = 0;
  let stalled = false;
  let lastRefreshAt = 0;
  const recovered = () => {
    failures = 0;
    if (!stalled) return;
    stalled = false;
    useRuntimeConnectionStore.getState().setStalled(sessionId, false);
  };
  
  
  
  
  const failed = () => {
    failures += 1;
    if (!stalled && failures >= LIVE_STALL_AFTER_FAILURES) {
      stalled = true;
      useRuntimeConnectionStore.getState().setStalled(sessionId, true);
    }
    if (!stalled) return;
    const now = Date.now();
    if (now - lastRefreshAt < LIVE_STALL_REFRESH_MS) return;
    lastRefreshAt = now;
    onEvent({ type: 'domain_reconnected', sessionId });
  };
  const connection = new RustRuntimeConnection({
    sessionId,
    bootstrap: async (snapshot, signal) => {
      const result = await desktop.getRuntimeConnection!(sessionId, clientId, snapshot);
      signal.throwIfAborted();
      return result;
    },
    snapshot: value => {
      recovered();
      useApiConnectivityStore.getState().markSuccess();
      for (const projected of projector.snapshot(value)) onEvent(projected);
    },
    record: record => { for (const projected of projector.record(record)) onEvent(projected, record.runId); },
    state: state => {
      if (state === 'connected') recovered();
      useRuntimeConnectionStore.getState().set(sessionId, state);
    },
    fallback: () => {
      auxiliary.close();
      useRuntimeConnectionStore.getState().remove(sessionId);
      fallback = nodeSessionLiveStream(sessionId, onEvent, onError);
    },
    error: error => {
      console.warn('Runtime connection recovering:', error.message);
      failed();
    },
  });
  const lifecycle = new AbortController();
  const wake = () => { if (document.visibilityState !== 'hidden') connection.wake(); };
  window.addEventListener('online', wake, { signal: lifecycle.signal });
  window.addEventListener('pageshow', wake, { signal: lifecycle.signal });
  document.addEventListener('visibilitychange', wake, { signal: lifecycle.signal });
  connection.start();
  return () => {
    lifecycle.abort(); connection.close(); auxiliary.close(); fallback?.();
    useRuntimeConnectionStore.getState().remove(sessionId);
  };
}

function nodeSessionLiveStream(
  sessionId: string,
  onEvent: (event: SessionLiveEvent, runId?: string) => void,
  onError?: (err: Event) => void,
): () => void {
  const projector = new RuntimeStreamProjector();
  const es = new AuthenticatedEventSource(
    `/api/agent-runtime/sessions/${encodeURIComponent(sessionId)}/stream`,
  );
  es.onopen = () => onEvent({ type: 'domain_reconnected', sessionId });
  es.addEventListener("snapshot", (event: MessageEvent) => {
    try {
      useApiConnectivityStore.getState().markSuccess();
      for (const projected of projector.snapshot(
        JSON.parse(event.data) as RuntimeSnapshot,
      ))
        onEvent(projected);
    } catch (error) {
      console.error("Invalid runtime snapshot", error);
    }
  });
  es.addEventListener("chunk", (event: MessageEvent) => {
    try {
      const record = JSON.parse(event.data) as RuntimeStreamRecord;
      for (const projected of projector.record(record))
        onEvent(projected, record.runId);
    } catch (error) {
      console.error("Invalid runtime stream record", error);
    }
  });
  for (const type of [
    "tool_call",
    "context_compaction_started",
    "context_compacted",
    "context_compaction_failed",
    "context_compaction_state",
    "media_job",
    "conversation_git_messages",
    "conversation_git_state",
  ] as const) {
    es.addEventListener(type, (event: MessageEvent) => {
      try {
        onEvent(JSON.parse(event.data) as SessionLiveEvent);
      } catch (error) {
        console.error(`Invalid ${type} event`, error);
      }
    });
  }
  es.onerror = (event) => {
    if (es.readyState === AuthenticatedEventSource.CLOSED) {
      es.close();
      onError?.(event);
    }
  };
  return () => es.close();
}
