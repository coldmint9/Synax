import { useCallback, useState, useSyncExternalStore } from "react";
import {
  agentRuntimeApi,
  type AgentPlanArtifact,
} from "../../adapters/transport/agentRuntime";

const NO_PLANS: AgentPlanArtifact[] = [];


const noSnapshot = () => null;

const noopRelease = () => {};

interface PlanRevisions {
  sessionId: string | null;
  plans: AgentPlanArtifact[];
}










export function useSessionPlanRevisions(
  sessionId: string | null,
  enabled: boolean,
  refreshKey: string,
): AgentPlanArtifact[] {
  const [stored, setStored] = useState<PlanRevisions>({
    sessionId: null,
    plans: NO_PLANS,
  });

  
  
  
  
  const subscribeStoredPlans = useCallback(() => {
    if (!sessionId || !enabled) return noopRelease;
    let cancelled = false;
    agentRuntimeApi
      .listSessionPlans(sessionId)
      .then((result) => {
        if (!cancelled) setStored({ sessionId, plans: result.plans });
      })
      .catch(() => {
        if (!cancelled) setStored({ sessionId, plans: NO_PLANS });
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, enabled, refreshKey]);
  useSyncExternalStore(subscribeStoredPlans, noSnapshot, noSnapshot);

  
  return enabled && stored.sessionId === sessionId ? stored.plans : NO_PLANS;
}
