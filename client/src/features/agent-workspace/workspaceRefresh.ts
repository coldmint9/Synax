import { useCallback, useSyncExternalStore } from "react";
import { listen } from "../../shared/core/dom";


const noSnapshot = () => null;
const noop = () => {};

export function refreshWorkspace(sessionId: string, rootId?: string) {
  document.dispatchEvent(
    new CustomEvent("workspace:refresh", { detail: { sessionId, rootId } }),
  );
}






export function refreshWorkspaceTree(projectId: string, rootId?: string) {
  document.dispatchEvent(
    new CustomEvent("workspace:tree-refresh", { detail: { projectId, rootId } }),
  );
}

export function useWorkspaceRefresh(
  sessionId: string | null,
  reload: () => void,
  rootId?: string,
) {
  
  
  const subscribeRefresh = useCallback(
    () =>
      listen(document, "workspace:refresh", (event: Event) => {
        const detail = (
          event as CustomEvent<{ sessionId: string; rootId?: string }>
        ).detail;
        if (
          detail?.sessionId === sessionId &&
          (!rootId || !detail.rootId || rootId === detail.rootId)
        )
          reload();
      }) ?? noop,
    [sessionId, rootId, reload],
  );
  useSyncExternalStore(subscribeRefresh, noSnapshot, noSnapshot);
}

export function useWorkspaceTreeRefresh(
  projectId: string,
  reload: () => void,
) {
  const subscribeRefresh = useCallback(
    () =>
      listen(document, "workspace:tree-refresh", (event: Event) => {
        const detail = (
          event as CustomEvent<{ projectId?: string; rootId?: string }>
        ).detail;
        if (detail?.projectId === projectId) reload();
      }) ?? noop,
    [projectId, reload],
  );
  useSyncExternalStore(subscribeRefresh, noSnapshot, noSnapshot);
}
