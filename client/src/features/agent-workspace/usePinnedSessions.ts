import { useCallback, useMemo } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { isRuntimeResourceGone } from "../../shared/lib/runtimeResourceRegistry";
import {
  compareSessionsByActivity,
  isFlowMemberSession,
  isWorkbenchRailSession,
  isWorkflowSession,
  type SessionListView,
} from "./sessionBuckets";
import { writeSessionPinned } from "./sessionPin";
import { useSessionSeat, type SessionSeatQuery } from "./useSessionSeat";










const PINNED_QUERY: SessionSeatQuery = { pinned: true };
const isPinned = (session: AgentSession) =>
  session.sessionMetadata?.pinned === true;


export function selectPinnedSessions(
  sessions: readonly AgentSession[],
  projectIds: ReadonlySet<string>,
  listView: SessionListView,
): AgentSession[] {
  return sessions
    .filter(isPinned)
    .filter((session) => !session.parentSessionId)
    .filter((session) => projectIds.has(session.projectId))
    .filter((session) => !isRuntimeResourceGone(session.id))
    .filter((session) => !isFlowMemberSession(session))
    .filter((session) =>
      listView === "workflow"
        ? isWorkflowSession(session)
        : isWorkbenchRailSession(session),
    )
    .sort(compareSessionsByActivity);
}

export interface PinnedSessionsResult {
  sessions: AgentSession[];
  isLoading: boolean;
  refresh: () => Promise<void>;
  unpin: (sessionId: string) => Promise<void>;
}

export function usePinnedSessions(
  projectIds: readonly string[],
  listView: SessionListView,
): PinnedSessionsResult {
  const { rows, isLoading, refresh, drop } = useSessionSeat(
    projectIds,
    PINNED_QUERY,
    isPinned,
  );
  const projectIdSet = useMemo(() => new Set(projectIds), [projectIds]);

  const sessions = useMemo(
    () => selectPinnedSessions(rows, projectIdSet, listView),
    [rows, listView, projectIdSet],
  );

  const unpin = useCallback(
    async (sessionId: string) => {
      
      drop(sessionId);
      try {
        await writeSessionPinned(sessionId, false);
      } finally {
        await refresh();
      }
    },
    [drop, refresh],
  );

  return { sessions, isLoading, refresh, unpin };
}
