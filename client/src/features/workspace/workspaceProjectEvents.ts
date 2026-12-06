







export const WORKSPACE_PROJECTS_CHANGED = "workspace:projects-changed";

export interface WorkspaceProjectsChangedDetail {
  workspaceId: string;
}

export function notifyWorkspaceProjectsChanged(workspaceId: string): void {
  if (typeof document === "undefined") return;
  document.dispatchEvent(
    new CustomEvent<WorkspaceProjectsChangedDetail>(
      WORKSPACE_PROJECTS_CHANGED,
      { detail: { workspaceId } },
    ),
  );
}

export function onWorkspaceProjectsChanged(
  listener: (detail: WorkspaceProjectsChangedDetail) => void,
): () => void {
  if (typeof document === "undefined") return () => {};
  const handler = (event: Event) => {
    const detail = (event as CustomEvent<WorkspaceProjectsChangedDetail>).detail;
    if (detail?.workspaceId) listener(detail);
  };
  document.addEventListener(WORKSPACE_PROJECTS_CHANGED, handler);
  return () => document.removeEventListener(WORKSPACE_PROJECTS_CHANGED, handler);
}
