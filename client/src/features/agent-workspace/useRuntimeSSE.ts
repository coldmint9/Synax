import { useSyncExternalStore } from "react";
import { useAgentSessionStore, scheduleSessionRefresh } from "./state/agentSessionStore";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { hasRunRealtimeObservation } from "../../adapters/transport/runRealtime";
import { reconcileUnsettledSessionRows } from "./sessionStatusReconcile";
import { useAutoResumeStore } from "./state/autoResumeStore";
import { listen } from "../../shared/core/dom";
import { acquirePoller } from "../../shared/core/scheduler";

function isTerminalSessionStatus(status: AgentSession["status"] | undefined): boolean {
  return status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "paused";
}

export function isTitleOnlyPatch(
  patch: Partial<AgentSession>,
  previous?: AgentSession,
): boolean {
  if (typeof patch.title !== "string" || !previous) return false;
  return Object.entries(patch).every(([key, value]) => {
    if (key === "title" || key === "updatedAt") return true;
    if (key === "status" || key === "activeRunId")
      return value === previous[key];
    if (key !== "sessionMetadata") return false;
    const before = { ...previous.sessionMetadata };
    const after = { ...patch.sessionMetadata };
    
    for (const derived of ["titleSummarized", "intentCategory"]) {
      delete before[derived];
      delete after[derived];
    }
    return JSON.stringify(before) === JSON.stringify(after);
  });
}

function sessionIdFrom(event: MessageEvent): string | null {
  try {
    const data = JSON.parse(event.data) as { sessionId?: unknown };
    return typeof data.sessionId === "string" && data.sessionId
      ? data.sessionId
      : null;
  } catch {
    return null;
  }
}








const SETTLE_WATCHDOG_MS = 30_000;
const SETTLE_WATCHDOG_KEY = "runtime-sse-settle-watchdog";


const noSnapshot = () => null;
















function subscribeRuntimeSSE(): () => void {
  
  const onVisibilityChange = () => {
    if (document.visibilityState === "visible")
      reconcileUnsettledSessionRows();
  };
  const stopVisibility = listen(document, "visibilitychange", onVisibilityChange);
  
  
  const releaseWatchdog = acquirePoller(
    SETTLE_WATCHDOG_KEY,
    SETTLE_WATCHDOG_MS,
    () => reconcileUnsettledSessionRows({ force: true }),
  );
  const unsubscribe = subscribe({
    onConnect: () => {
      reconcileUnsettledSessionRows();
      
      void useAutoResumeStore.getState().refresh();
    },
    events: {
      session_changed: (e) => {
        const data = JSON.parse(e.data) as {
          sessionId: string;
          patch?: Partial<AgentSession> & {
            historyReset?: boolean;
            historyRevision?: number;
          };
        };
        const store = useAgentSessionStore.getState();
        const previous = store.sessions.find(
          (session) => session.id === data.sessionId,
        );
        if (!data.patch) {
          void store.syncSessionSummary(data.sessionId);
          return;
        }

        if (data.patch.historyReset)
          store.resetConversationHistory(data.sessionId);
        const titleOnly = isTitleOnlyPatch(data.patch, previous);
        
        const realtime =
          hasRunRealtimeObservation(data.sessionId) &&
          data.sessionId === store.selectedSessionId;
        const patch = { ...data.patch };
        
        if (realtime && !isTerminalSessionStatus(data.patch.status)) {
          
          delete patch.status; delete patch.activeRunId;
          delete patch.pendingResumeToken; delete patch.blockedReason;
        }
        const patched = store.patchSession(data.sessionId, patch);
        
        if (!patched && typeof data.patch.status === "string")
          void store.syncSessionSummary(data.sessionId);
        const selected = useAgentSessionStore.getState().selectedSessionId;
        if (!titleOnly) {
          scheduleSessionRefresh(
            data.sessionId,
            data.sessionId === selected && realtime ? "usage" : "detail",
            data.patch.historyRevision,
          );
        }
      },
      session_step_completed: (e) => {
        const { sessionId } = JSON.parse(e.data) as { sessionId: string };
        const selected = useAgentSessionStore.getState().selectedSessionId;
        
        if (sessionId !== selected || !hasRunRealtimeObservation(sessionId)) scheduleSessionRefresh(sessionId, "detail");
      },
      session_input_queue_changed: (e) => {
        const { sessionId } = JSON.parse(e.data) as { sessionId: string };
        void useAgentSessionStore.getState().loadInputQueue(sessionId);
      },
      session_created: (e) => {
        const sessionId = sessionIdFrom(e);
        if (!sessionId) return;
        const store = useAgentSessionStore.getState();
        if (store.sessions.some((session) => session.id === sessionId)) return;
        void store.syncSessionSummary(sessionId);
      },
      session_deleted: (e) => {
        const sessionId = sessionIdFrom(e);
        if (!sessionId) return;
        const { projectId, discardRemovedSessions } =
          useAgentSessionStore.getState();
        discardRemovedSessions([sessionId], projectId);
      },
      session_archived: (e) => {
        const sessionId = sessionIdFrom(e);
        if (!sessionId) return;
        const { projectId, discardRemovedSessions } =
          useAgentSessionStore.getState();
        discardRemovedSessions([sessionId], projectId);
      },
      session_auto_resume: (e) => {
        try {
          const data = JSON.parse(e.data) as {
            sessionId?: unknown;
            patch?: Record<string, unknown> | null;
          };
          if (typeof data.sessionId !== "string" || !data.sessionId) return;
          useAutoResumeStore.getState().applyChange({
            sessionId: data.sessionId,
            patch: data.patch ?? null,
          });
        } catch {
        }
      },
    },
  });
  return () => {
    stopVisibility?.();
    releaseWatchdog();
    unsubscribe();
  };
}

export function useRuntimeSSE() {
  useSyncExternalStore(subscribeRuntimeSSE, noSnapshot, noSnapshot);
}
