import { useCallback, useSyncExternalStore } from "react";
import type {
  SuperCommand,
  SuperCommandResult,
} from "../../../../../packages/contracts/super-coding";
import {
  EMPTY_SUPER_GRAPH,
  refreshSuperGraph,
  sendSuperCommand,
  subscribeSuperGraph,
  superGraphSnapshot,
} from "./superGraphStore";








export function useSuperGraph(sessionId: string | null | undefined) {
  const subscribeSnapshot = useCallback(
    (listener: () => void) =>
      sessionId ? subscribeSuperGraph(sessionId, listener) : () => {},
    [sessionId],
  );
  const readSnapshot = useCallback(
    () => (sessionId ? superGraphSnapshot(sessionId) : EMPTY_SUPER_GRAPH),
    [sessionId],
  );
  const state = useSyncExternalStore(
    subscribeSnapshot,
    readSnapshot,
    readSnapshot,
  );

  const refresh = useCallback(async () => {
    if (sessionId) await refreshSuperGraph(sessionId);
  }, [sessionId]);

  const sendCommand = useCallback(
    async (command: SuperCommand): Promise<SuperCommandResult> => {
      if (!sessionId) return { ok: false, code: "NO_SESSION" };
      return sendSuperCommand(sessionId, command);
    },
    [sessionId],
  );

  return { ...state, refresh, sendCommand };
}
