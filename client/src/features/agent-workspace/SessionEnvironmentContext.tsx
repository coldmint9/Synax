import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import type { SessionEnvironmentSubagents } from "../../adapters/transport/agentRuntime";
import { useShellStore } from "../../shared/state/shellStore";
import {
  invalidateWorkspaceRoots,
  loadSessionEnvironmentRoots,
  useSessionEnvironmentOutputs,
  useSessionEnvironmentRoots,
  useSessionEnvironmentSubagents,
} from "./useSessionEnvironment";
import {
  invalidateWorkspaceGit,
  loadWorkspaceGit,
  subscribeWorkspaceGit,
  useWorkspaceGit,
} from "./workspaceGitStore";
import { onWorkspaceProjectsChanged } from "../workspace/workspaceProjectEvents";
import {
  buildWorkspaceEnvironmentView,
  type WorkspaceEnvironmentView,
} from "./workspaceEnvironmentView";

export interface SessionWorkspaceEnvironmentValue {
  sessionId: string | null;
  projectId: string | null;
  environment: WorkspaceEnvironmentView | null;
  subagents: SessionEnvironmentSubagents | null;
  loading: boolean;
  
  reload: () => Promise<void>;
}

const SessionEnvironmentContext =
  createContext<SessionWorkspaceEnvironmentValue | null>(null);


const zeroSnapshot = () => 0;





export function useWorkspaceEnvironment(
  sessionId: string | null,
  projectId?: string | null,
): SessionWorkspaceEnvironmentValue {
  const shellProjectId = useShellStore((state) => state.currentProjectId);
  const gitScope = projectId ?? shellProjectId ?? null;
  const git = useWorkspaceGit(sessionId ? gitScope : null, sessionId ?? undefined);
  const roots = useSessionEnvironmentRoots(sessionId);
  const subagents = useSessionEnvironmentSubagents(sessionId);
  const outputs = useSessionEnvironmentOutputs(sessionId);

  const environment = useMemo(
    () =>
      sessionId
        ? buildWorkspaceEnvironmentView({
            sessionId,
            roots: roots.value,
            git: git.snapshot,
            outputs: outputs.value,
            subagents: subagents.value,
          })
        : null,
    [sessionId, roots.value, git.snapshot, outputs.value, subagents.value],
  );

  const reload = useCallback(async () => {
    await Promise.all([
      git.reload(),
      roots.reload(),
      subagents.reload(),
      outputs.reload(),
    ]);
  }, [git.reload, roots.reload, subagents.reload, outputs.reload]);

  
  
  
  const subscribeProjectChanges = useCallback(
    () =>
      onWorkspaceProjectsChanged(({ workspaceId }) => {
        invalidateWorkspaceRoots(workspaceId);
        invalidateWorkspaceGit(workspaceId);
        if (!sessionId || workspaceId !== gitScope) return;
        void Promise.all([
          loadSessionEnvironmentRoots(sessionId),
          loadWorkspaceGit(workspaceId, { force: true, sessionId }),
        ]).catch(() => undefined);
      }),
    [gitScope, sessionId],
  );
  useSyncExternalStore(subscribeProjectChanges, zeroSnapshot, zeroSnapshot);

  
  
  
  const rootsBinding = roots.value;
  const bindingKey = rootsBinding
    ? `${sessionId}|${rootsBinding.repositories
        .map((root) => `${root.rootId}@${root.workspacePath}`)
        .join(",")}`
    : null;
  const lastDriftKey = useRef<string | null>(null);
  const checkGitDrift = useCallback(() => {
    if (!bindingKey || !rootsBinding || !git.snapshot || git.loading) return;
    if (lastDriftKey.current === bindingKey) return;
    const paths = new Map(
      git.snapshot.repositories.map((facts) => [facts.rootId, facts.workspacePath]),
    );
    const boundElsewhere = rootsBinding.repositories.some(
      (root) => paths.get(root.rootId) !== root.workspacePath,
    );
    if (!boundElsewhere) return;
    lastDriftKey.current = bindingKey;
    void git.reload();
  }, [bindingKey, git.loading, git.reload, git.snapshot, rootsBinding]);
  
  
  const subscribeGitDrift = useCallback(
    (listener: () => void) => {
      checkGitDrift();
      return subscribeWorkspaceGit(() => {
        checkGitDrift();
        listener();
      });
    },
    [checkGitDrift],
  );
  useSyncExternalStore(subscribeGitDrift, zeroSnapshot, zeroSnapshot);

  return {
    sessionId,
    projectId: environment?.projectId ?? gitScope,
    environment,
    subagents: subagents.value,
    loading:
      roots.loading || subagents.loading || outputs.loading,
    reload,
  };
}

export function SessionEnvironmentProvider({
  sessionId,
  projectId,
  children,
}: {
  sessionId: string | null;
  projectId?: string | null;
  children: ReactNode;
}) {
  const value = useWorkspaceEnvironment(sessionId, projectId);
  return (
    <SessionEnvironmentContext.Provider value={value}>
      {children}
    </SessionEnvironmentContext.Provider>
  );
}





export function useSessionWorkspaceEnvironment(
  sessionId: string | null,
): SessionWorkspaceEnvironmentValue {
  const provided = useContext(SessionEnvironmentContext);
  const owned = useWorkspaceEnvironment(provided ? null : sessionId);
  return provided ?? owned;
}


export function useBackgroundTaskSubagents(sessionId: string | null) {
  const provided = useContext(SessionEnvironmentContext);
  const shared = provided?.sessionId === sessionId ? provided : null;
  const owned = useSessionEnvironmentSubagents(shared ? null : sessionId);
  return (shared ? shared.subagents : owned.value)?.subagents ?? [];
}
