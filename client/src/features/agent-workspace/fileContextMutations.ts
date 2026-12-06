import { useAgentSessionStore } from "./state/agentSessionStore";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "./state/sessionWorkspaceStore";

export interface FileMutationRequest {
  
  sessionId?: string;
  
  projectId?: string;
  rootId?: string;
  path: string;
  kind: "rename" | "trash";
}

const ACTIVE = new Set(["queued", "running", "stopping", "waiting_permission", "waiting_input"]);






export function fileMutationBlockReason(
  sessionId: string | undefined,
  rootId: string | undefined,
  path: string,
  projectId?: string,
): "running" | "unsaved" | null {
  const sessions = useAgentSessionStore.getState().sessions;
  if (sessionId) {
    const session = sessions.find((item) => item.id === sessionId);
    const ancestors = new Set([sessionId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const candidate of sessions) {
        if (!candidate.parentSessionId || !ancestors.has(candidate.parentSessionId) || ancestors.has(candidate.id)) continue;
        ancestors.add(candidate.id);
        changed = true;
      }
    }
    if (sessions.some((candidate) => ancestors.has(candidate.id) && ACTIVE.has(candidate.status))) return "running";
    const ownerRootId = rootId ?? session?.projectId;
    if (dirtyTabCovers(ownerRootId, path)) return "unsaved";
    return null;
  }
  if (projectId && sessions.some((candidate) => candidate.projectId === projectId && ACTIVE.has(candidate.status))) return "running";
  const ownerRootId = rootId ?? projectId;
  if (dirtyTabCovers(ownerRootId, path)) return "unsaved";
  return null;
}

function dirtyTabCovers(ownerRootId: string | undefined, path: string): boolean {
  
  const layout = workspaceLayoutOf(useSessionWorkspaceStore.getState());
  return layout.tabs.some(
    (tab) =>
      tab.dirty &&
      (tab.rootId ?? ownerRootId) === ownerRootId &&
      tab.path === path,
  );
}

export function requestFileMutation(request: FileMutationRequest): void {
  if (!request.sessionId && !request.projectId) return;
  document.dispatchEvent(new CustomEvent<FileMutationRequest>("workspace:file-mutation", { detail: request }));
}
