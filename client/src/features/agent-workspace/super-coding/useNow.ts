import { useCallback, useSyncExternalStore } from "react";
import { secondSnapshot, subscribeSecond } from "../../../shared/core/secondClock";

const NOOP = () => {};








export function useNow(enabled: boolean): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (enabled) return subscribeSecond(listener);
      subscribeSecond(listener)();
      return NOOP;
    },
    [enabled],
  );
  const snapshot = useCallback(() => (enabled ? secondSnapshot() : 0), [enabled]);
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
