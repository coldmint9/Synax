import { useCallback, useMemo, useSyncExternalStore } from "react";
import { acquirePoller } from "../../../shared/core/scheduler";
import {
  getWorkspaceGitSnapshot,
  loadWorkspaceGit,
  subscribeWorkspaceGit,
} from "../../../features/agent-workspace/workspaceGitStore";

export interface GitUnpushedState {
  readonly count: number;
  
  readonly since: string | null;
  
  readonly behind: number;
}

const NOTHING_UNPUSHED: GitUnpushedState = Object.freeze({
  count: 0,
  since: null,
  behind: 0,
});


const REFRESH_MS = 30_000;







export function useGitUnpushed(
  projectId: string | null,
  sessionId?: string | null,
): GitUnpushedState {
  const scope = sessionId ?? undefined;
  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribeStore = subscribeWorkspaceGit(listener);
      if (!projectId) return unsubscribeStore;
      const load = () => {
        if (document.hidden) return;
        try {
          void loadWorkspaceGit(projectId, {
            sessionId: scope,
            maxAgeMs: REFRESH_MS,
          }).catch(() => {});
        } catch {
        }
      };
      
      
      const release = acquirePoller(
        `workspace-git-unpushed:${projectId}:${scope ?? ""}`,
        REFRESH_MS,
        load,
        { immediate: true, onResume: load },
      );
      return () => {
        release();
        unsubscribeStore();
      };
    },
    [projectId, scope],
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    () => getWorkspaceGitSnapshot(projectId, scope),
    () => null,
  );

  return useMemo(() => {
    
    const ready = (snapshot?.repositories ?? []).filter(
      (repository) => repository.status === "ready",
    );
    const count = ready.reduce(
      (sum, repository) => sum + (repository.unpushedCommitCount ?? 0),
      0,
    );
    const behind = ready.reduce(
      (max, repository) => Math.max(max, repository.behindCommitCount ?? 0),
      0,
    );
    if (count <= 0 && behind <= 0) return NOTHING_UNPUSHED;
    const since = ready
      .map((repository) => repository.unpushedSince ?? null)
      .filter((value): value is string => Boolean(value))
      .sort()[0] ?? null;
    return { count, since, behind };
  }, [snapshot]);
}
