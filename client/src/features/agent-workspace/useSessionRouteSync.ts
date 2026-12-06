import { useCallback, useSyncExternalStore } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { useAgentSessionStore } from "./state/agentSessionStore";
import {
  sessionPath,
  isBareSessionsPath,
  isNewSessionPath,
  newSessionPath,
} from "./sessionRoutes";
import {
  clearSessionLastVisit,
  loadSessionLastVisit,
  saveSessionLastVisit,
} from "./sessionLastVisit";
import { isRuntimeResourceRemoved } from "../../shared/lib/runtimeResourceRegistry";
import type { SessionListView } from "./sessionBuckets";

function isRuntimeSessionReference(value: string): boolean {
  return value.startsWith("ars_");
}


const noSnapshot = () => null;

const noopRelease = () => {};


export function useSessionRouteSync(
  listView: SessionListView,
  projectId: string,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const openPanel = useAgentSessionStore((s) => s.openPanel);
  const resetForDraft = useAgentSessionStore(
    (s) => s.resetSessionDetailForDraft,
  );
  const closePanel = useAgentSessionStore((s) => s.closePanel);
  const storeProjectId = useAgentSessionStore((s) => s.projectId);
  const sessions = useAgentSessionStore((s) => s.sessions);
  const total = useAgentSessionStore((s) => s.sessionListTotal);
  const sessionIdFromUrl = searchParams.get("session");
  const sessionRemoved = useAgentSessionStore(() =>
    Boolean(sessionIdFromUrl && isRuntimeResourceRemoved(sessionIdFromUrl)),
  );
  const isProjectReady = Boolean(projectId) && storeProjectId === projectId;

  
  
  const subscribePanelBinding = useCallback(() => {
    if (!isProjectReady) return noopRelease;

    if (sessionIdFromUrl && !isRuntimeSessionReference(sessionIdFromUrl)) {
      const search = new URLSearchParams(location.search);
      search.delete("session");
      navigate(
        { pathname: location.pathname, search: search.toString() },
        { replace: true },
      );
      return noopRelease;
    }

    if (sessionRemoved && (listView === "sessions" || listView === "workflow")) {
      const last = loadSessionLastVisit(projectId);
      if (last?.kind === "session" && last.sessionId === sessionIdFromUrl) {
        clearSessionLastVisit(projectId);
      }
      const search = new URLSearchParams(location.search);
      search.delete("session");
      navigate(
        { pathname: location.pathname, search: search.toString() },
        { replace: true },
      );
      return noopRelease;
    }

    if (listView === "workflow") {
      if (sessionIdFromUrl) {
        openPanel(sessionIdFromUrl);
        return noopRelease;
      }
      closePanel();
      return noopRelease;
    }

    if (listView !== "sessions") {
      closePanel();
      return noopRelease;
    }

    if (isNewSessionPath(location.pathname)) {
      if (projectId) saveSessionLastVisit(projectId, { kind: "new" });
      resetForDraft();
      return noopRelease;
    }

    if (sessionIdFromUrl) {
      if (projectId) {
        saveSessionLastVisit(projectId, {
          kind: "session",
          sessionId: sessionIdFromUrl,
        });
      }
      openPanel(sessionIdFromUrl);
      return noopRelease;
    }

    if (isBareSessionsPath(location.pathname, projectId || undefined)) {
      closePanel();
    }
    return noopRelease;
  }, [
    isProjectReady,
    listView,
    location.pathname,
    sessionIdFromUrl,
    sessionRemoved,
    location.search,
    projectId,
    navigate,
    openPanel,
    resetForDraft,
    closePanel,
  ]);
  useSyncExternalStore(subscribePanelBinding, noSnapshot, noSnapshot);

  
  
  
  const subscribeLastVisitReplay = useCallback(() => {
    if (!isProjectReady || listView !== "sessions" || !projectId)
      return noopRelease;
    if (sessionIdFromUrl || isNewSessionPath(location.pathname))
      return noopRelease;
    if (!isBareSessionsPath(location.pathname, projectId)) return noopRelease;

    const last = loadSessionLastVisit(projectId);
    if (!last) return noopRelease;

    if (last.kind === "new") {
      navigate(newSessionPath(projectId), { replace: true });
      return noopRelease;
    }

    if (isRuntimeResourceRemoved(last.sessionId)) {
      clearSessionLastVisit(projectId);
      return noopRelease;
    }

    
    if (!isRuntimeSessionReference(last.sessionId)) {
      clearSessionLastVisit(projectId);
      return noopRelease;
    }

    
    if (total === null) return noopRelease;

    if (sessions.length >= total) {
      const exists = sessions.some((s) => s.id === last.sessionId);
      if (!exists) {
        clearSessionLastVisit(projectId);
        return noopRelease;
      }
    }

    navigate(sessionPath(projectId, last.sessionId), { replace: true });
    return noopRelease;
  }, [
    isProjectReady,
    listView,
    location.pathname,
    projectId,
    sessionIdFromUrl,
    sessions,
    total,
    navigate,
  ]);
  useSyncExternalStore(subscribeLastVisitReplay, noSnapshot, noSnapshot);
}
