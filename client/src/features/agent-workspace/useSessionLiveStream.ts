import { useWorkbenchPageActive } from "../../app/layouts/CachedWorkbenchPage";
import { useCallback, useRef, useSyncExternalStore } from "react";
import {
  ensureSessionLiveSubscription,
  releaseSessionLiveSubscription,
} from "../../adapters/transport/sessionLiveClient";
import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { enqueueLiveEvent } from "./state/liveEventQueue";


const noSnapshot = () => null;

const noopRelease = () => {};

export function useSessionLiveStream(sessionId: string | null) {
  const active = useWorkbenchPageActive();
  const apiReachable = useApiConnectivityStore((s) => s.apiReachable);

  const previous = useRef<{
    sessionId: string | null;
    reachable: typeof apiReachable;
  } | null>(null);

  
  
  
  const subscribeLiveStream = useCallback(() => {
    const reconnecting =
      previous.current?.sessionId === sessionId &&
      previous.current?.reachable === "unreachable";
    previous.current = { sessionId, reachable: apiReachable };
    if (!sessionId || !active) return noopRelease;
    if (apiReachable === "unreachable") return noopRelease;

    ensureSessionLiveSubscription(sessionId, (event) => {
      
      enqueueLiveEvent(event, sessionId);
    });

    
    if (reconnecting) {
      void useAgentSessionStore.getState().syncSessionSummary(sessionId);
      void useAgentSessionStore.getState().refreshDetail();
    }

    return () => {
      releaseSessionLiveSubscription();
    };
  }, [sessionId, apiReachable, active]);
  useSyncExternalStore(subscribeLiveStream, noSnapshot, noSnapshot);
}
