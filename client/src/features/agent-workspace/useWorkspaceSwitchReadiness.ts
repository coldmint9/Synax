import type { RefObject } from "react";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { useTranscriptRenderPending } from "./useTranscriptRenderPending";














export function useWorkspaceSwitchReadiness(
  root: RefObject<HTMLElement | null>,
  projectId: string,
  routeSessionId: string | null,
  routeSettled: boolean,
): boolean {
  const boundProjectId = useAgentSessionStore((state) => state.projectId);
  const listLoading = useAgentSessionStore((state) => state.sessionListLoading);
  const listLoadedAt = useAgentSessionStore((state) => state.sessionListLoadedAt);
  const detailLoading = useAgentSessionStore((state) => state.detailLoading);
  const detailRefreshing = useAgentSessionStore((state) => state.detailRefreshing);
  const selectedSessionId = useAgentSessionStore((state) => state.selectedSessionId);
  const renderKey = projectId
    ? `${projectId}:${selectedSessionId ?? ""}`
    : null;
  const renderPending = useTranscriptRenderPending(
    root,
    renderKey,
    Boolean(projectId),
  );

  if (!projectId || boundProjectId !== projectId) return false;
  if (!routeSettled) return false;
  if (listLoading || listLoadedAt <= 0) return false;
  if (routeSessionId && selectedSessionId !== routeSessionId) return false;
  if (detailLoading || detailRefreshing) return false;
  return !renderPending;
}
