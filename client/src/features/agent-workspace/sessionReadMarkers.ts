import { useMemo } from "react";
import {
  loadReadMarkers,
  useAgentSessionStore,
} from "./state/agentSessionStore";










export function readMarkersForProject(
  projectId: string | null,
  activeProjectId: string | null,
  activeMarkers: Record<string, string>,
): Record<string, string> {
  if (!projectId || projectId === activeProjectId) return activeMarkers;
  return loadReadMarkers(projectId);
}


export function useSessionReadMarkers(
  projectId: string | null,
): Record<string, string> {
  const activeProjectId = useAgentSessionStore((state) => state.projectId);
  const activeMarkers = useAgentSessionStore((state) => state.readSessionMarkers);
  return useMemo(
    () => readMarkersForProject(projectId, activeProjectId, activeMarkers),
    [activeMarkers, activeProjectId, projectId],
  );
}
