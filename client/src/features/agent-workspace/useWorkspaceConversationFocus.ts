import { useCallback, useRef, useSyncExternalStore } from "react";
import { useSessionWorkspaceStore } from "./state/sessionWorkspaceStore";


const noSnapshot = () => null;
const noop = () => {};







export function useWorkspaceConversationFocus(
  sessionId: string | null | undefined,
): void {
  const previous = useRef<string | null>(null);

  
  
  const subscribeFocus = useCallback(() => {
    if (!sessionId) return noop;
    const last = previous.current;
    previous.current = sessionId;
    
    
    if (!last || last === sessionId) return noop;
    useSessionWorkspaceStore.getState().showDashboard(sessionId);
    return noop;
  }, [sessionId]);

  useSyncExternalStore(subscribeFocus, noSnapshot, noSnapshot);
}
