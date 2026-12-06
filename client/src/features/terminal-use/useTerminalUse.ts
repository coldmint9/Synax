import { useCallback, useSyncExternalStore } from "react";
import { acquirePoller } from "../../shared/core/scheduler";
import type { TerminalUseListItem } from "../../adapters/transport/terminalUse";
import {
  EMPTY_TERMINAL_SESSION,
  loadTerminalProject,
  refreshTerminalSession,
  subscribeTerminalProject,
  subscribeTerminalSession,
  terminalProjectSessions,
  terminalSessionSnapshot,
  type TerminalSessionSnapshot,
} from "./terminal-use-store";


const LIST_POLL_MS = 5_000;
const SESSION_POLL_MS = 2_000;

const NO_SESSIONS: readonly TerminalUseListItem[] = Object.freeze([]);






export function useTerminalProjectSessions(
  projectId: string | null,
): readonly TerminalUseListItem[] {
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!projectId) return () => {};
      const unsubscribe = subscribeTerminalProject(projectId, listener);
      const load = () => {
        if (document.hidden) return;
        void loadTerminalProject(projectId).catch(() => {});
      };
      const release = acquirePoller(
        `terminal-use:${projectId}`,
        LIST_POLL_MS,
        load,
        { immediate: true, onResume: load },
      );
      return () => {
        release();
        unsubscribe();
      };
    },
    [projectId],
  );
  return useSyncExternalStore(
    subscribe,
    () => (projectId ? terminalProjectSessions(projectId) : NO_SESSIONS),
    () => NO_SESSIONS,
  );
}






export function useTerminalSession(
  projectId: string | null,
  sessionId: string,
  live = true,
): TerminalSessionSnapshot {
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribe = subscribeTerminalSession(sessionId, listener);
      if (!projectId || !live) return unsubscribe;
      const load = () => {
        if (document.hidden) return;
        void refreshTerminalSession(projectId, sessionId).catch(() => {});
      };
      const release = acquirePoller(
        `terminal-use-session:${sessionId}`,
        SESSION_POLL_MS,
        load,
        { immediate: true, onResume: load },
      );
      return () => {
        release();
        unsubscribe();
      };
    },
    [projectId, sessionId, live],
  );
  return useSyncExternalStore(
    subscribe,
    () => terminalSessionSnapshot(sessionId),
    () => EMPTY_TERMINAL_SESSION,
  );
}
