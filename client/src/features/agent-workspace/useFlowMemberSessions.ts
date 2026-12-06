import { useCallback, useMemo } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { isRuntimeResourceGone } from "../../shared/lib/runtimeResourceRegistry";
import { compareSessionsByActivity, isFlowMemberSession } from "./sessionBuckets";
import { writeSessionPinned } from "./sessionPin";
import { useSessionSeat, type SessionSeatQuery } from "./useSessionSeat";







export const FLOW_MEMBER_QUERY: SessionSeatQuery = { flowRole: "member" };


export function selectFlowMemberSessions(
  sessions: readonly AgentSession[],
  projectIds: ReadonlySet<string>,
): AgentSession[] {
  return sessions
    .filter(isFlowMemberSession)
    
    .filter((session) => session.sessionMetadata?.pinned !== true)
    .filter((session) => !session.parentSessionId)
    .filter((session) => projectIds.has(session.projectId))
    .filter((session) => !isRuntimeResourceGone(session.id))
    .sort(compareSessionsByActivity);
}








export function useChannelMemberIds(
  projectIds: readonly string[],
): ReadonlySet<string> {
  const { rows } = useSessionSeat(projectIds, FLOW_MEMBER_QUERY, isFlowMemberSession);
  return useMemo(() => new Set(rows.map((row) => row.id)), [rows]);
}

export function useFlowMemberSessions(projectIds: readonly string[]) {
  const { rows, isLoading, refresh, drop } = useSessionSeat(
    projectIds,
    FLOW_MEMBER_QUERY,
    isFlowMemberSession,
  );
  const projectIdSet = useMemo(() => new Set(projectIds), [projectIds]);

  const sessions = useMemo(
    () => selectFlowMemberSessions(rows, projectIdSet),
    [rows, projectIdSet],
  );

  const pin = useCallback(
    async (sessionId: string) => {
      drop(sessionId);
      try {
        await writeSessionPinned(sessionId, true);
      } finally {
        await refresh();
      }
    },
    [drop, refresh],
  );

  return { sessions, isLoading, refresh, pin };
}
