import { useCallback, useRef, useState, useSyncExternalStore } from "react";





export const SWITCH_TRANSITION_MIN_MS = 180;




export const SWITCH_TRANSITION_MAX_WAIT_MS = 2_000;


const noSnapshot = () => null;
const noop = () => {};







export function useSwitchTransition(
  switchKey: string | null,
  enabled = true,
  ready = true,
) {
  const previousKey = useRef(switchKey);
  const openedAt = useRef(0);
  const [masked, setMasked] = useState(false);

  
  
  
  
  if (previousKey.current !== switchKey) {
    previousKey.current = switchKey;
    if (enabled && switchKey) {
      openedAt.current = Date.now();
      setMasked(true);
    }
  }

  
  
  
  const subscribeDeadline = useCallback(() => {
    if (!masked) return noop;
    const elapsed = Date.now() - openedAt.current;
    const remaining = ready
      ? Math.max(0, SWITCH_TRANSITION_MIN_MS - elapsed)
      : Math.max(0, SWITCH_TRANSITION_MAX_WAIT_MS - elapsed);
    const timer = window.setTimeout(() => setMasked(false), remaining);
    return () => window.clearTimeout(timer);
  }, [masked, ready, switchKey]);

  useSyncExternalStore(subscribeDeadline, noSnapshot, noSnapshot);

  return masked && enabled;
}
