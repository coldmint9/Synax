import { useCallback, useSyncExternalStore } from "react";
import { useWorkbenchPageActive } from "../../app/layouts/CachedWorkbenchPage";
import { acquirePoller } from "../../shared/core/scheduler";
import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import { useAgentSessionStore } from "./state/agentSessionStore";


export const ACTIVE_SESSION_POLL_MS = 30_000;






const POLLER_SNAPSHOT = 0;

function pollerSnapshot(): number {
  return POLLER_SNAPSHOT;
}

const noopRelease = () => {};

function isDocumentHidden(): boolean {
  return (
    typeof document !== "undefined" && document.visibilityState === "hidden"
  );
}

function isActiveStatus(status: string | undefined): boolean {
  return (
    status === "running" ||
    status === "waiting_permission" ||
    status === "waiting_input"
  );
}










function acquireSessionDetailPoller(
  key: string,
  sessionId: string,
): () => void {
  let inFlight = false;

  function refresh() {
    const state = useAgentSessionStore.getState();
    const cache = state.sessionDetailCache[sessionId];
    const needsDetail =
      !cache?.cachedAt || cache.invalidated === true || cache.restored === "active";
    inFlight = true;
    const requests: Promise<unknown>[] = [state.syncSessionSummary(sessionId)];
    if (needsDetail)
      requests.push(state.refreshDetail({ joinPending: true, background: true }));
    else
      requests.push(
        state.fetchSessionStats(),
        state.fetchSessionTodos(),
        state.fetchSessionInvocationUsage(),
      );
    void Promise.allSettled(requests).finally(() => {
      inFlight = false;
    });
  }

  function tick() {
    if (inFlight) return;
    refresh();
  }

  return acquirePoller(key, ACTIVE_SESSION_POLL_MS, tick, {
    
    
    
    immediate: !isDocumentHidden(),
    onResume: tick,
  });
}










export function useSessionDetailPolling() {
  const active = useWorkbenchPageActive();
  const projectId = useAgentSessionStore((s) => s.projectId);
  const apiReachable = useApiConnectivityStore((s) => s.apiReachable);
  const panelOpen = useAgentSessionStore((s) => s.panelOpen);
  const selectedSessionId = useAgentSessionStore((s) => s.selectedSessionId);
  const selectedStatus = useAgentSessionStore((s) => {
    const id = s.selectedSessionId;
    return id ? s.sessions.find((sess) => sess.id === id)?.status : undefined;
  });

  const pollKey =
    active &&
    apiReachable !== "unreachable" &&
    panelOpen &&
    selectedSessionId &&
    isActiveStatus(selectedStatus)
      ? JSON.stringify([projectId, selectedSessionId, selectedStatus])
      : null;

  
  
  const subscribe = useCallback(
    (_onStoreChange: () => void) => {
      if (pollKey === null || !selectedSessionId) return noopRelease;
      return acquireSessionDetailPoller(pollKey, selectedSessionId);
    },
    [pollKey, selectedSessionId],
  );

  useSyncExternalStore(subscribe, pollerSnapshot, pollerSnapshot);
}
