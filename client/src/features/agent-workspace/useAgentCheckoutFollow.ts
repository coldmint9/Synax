import { useCallback, useRef, useSyncExternalStore } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "./state/agentSessionStore";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "./state/sessionWorkspaceStore";
import { invalidateSessionEnvironmentCards } from "./useSessionEnvironment";
import { resetSessionWorkspaceGit } from "./workspaceGitStore";
import { refreshWorkspace } from "./workspaceRefresh";


const noSnapshot = () => null;

interface SessionBinding {
  
  executionRootId?: string;
  workspaceBindingRevision?: number;
}

function readBinding(session: AgentSession | undefined): SessionBinding | undefined {
  return session?.sessionMetadata?.backend as SessionBinding | undefined;
}














export function useAgentCheckoutFollow(
  sessionId: string | null,
  projectId: string | null | undefined,
): void {
  
  
  const seenRevision = useRef(new Map<string, number>());
  const subscribe = useCallback(() => {
    if (!sessionId) return () => {};
    const visit = (binding: SessionBinding | undefined) => {
      
      
      if (!binding) return;
      const revision = binding.workspaceBindingRevision ?? 0;
      const seen = seenRevision.current;
      const previous = seen.get(sessionId);
      seen.set(sessionId, revision);
      
      if (previous === undefined || previous === revision) return;
      if (!binding.executionRootId) return;
      const workspace = useSessionWorkspaceStore.getState();
      if (workspaceLayoutOf(workspace).selectedRootId !== binding.executionRootId)
        workspace.selectRepository(sessionId, binding.executionRootId);
      invalidateSessionEnvironmentCards(sessionId);
      if (projectId) resetSessionWorkspaceGit(projectId, sessionId);
      refreshWorkspace(sessionId);
    };
    const bindingOf = (sessions: readonly AgentSession[]) =>
      readBinding(sessions.find((item) => item.id === sessionId));
    visit(bindingOf(useAgentSessionStore.getState().sessions));
    return useAgentSessionStore.subscribe((state) => {
      visit(bindingOf(state.sessions));
    });
  }, [projectId, sessionId]);
  useSyncExternalStore(subscribe, noSnapshot, noSnapshot);
}
