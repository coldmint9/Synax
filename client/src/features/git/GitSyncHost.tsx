import { useSyncExternalStore } from "react";
import { invalidateWorkspaceGit } from "../agent-workspace/workspaceGitStore";
import { GitSyncDialog } from "./GitSyncDialog";
import { subscribeGitSync, type GitSyncTarget } from "./gitSyncTarget";






let pendingTarget: GitSyncTarget | null = null;
const hostListeners = new Set<() => void>();
let stopRequests: (() => void) | null = null;

function publishTarget(target: GitSyncTarget | null): void {
  pendingTarget = target;
  for (const listener of [...hostListeners]) listener();
}

function subscribeHost(listener: () => void): () => void {
  hostListeners.add(listener);
  if (!stopRequests) stopRequests = subscribeGitSync(publishTarget);
  return () => {
    hostListeners.delete(listener);
    if (hostListeners.size > 0) return;
    stopRequests?.();
    stopRequests = null;
    pendingTarget = null;
  };
}

function targetSnapshot(): GitSyncTarget | null {
  return pendingTarget;
}

function closeSync(): void {
  publishTarget(null);
}








export function GitSyncHost() {
  const target = useSyncExternalStore(subscribeHost, targetSnapshot, targetSnapshot);
  if (!target) return null;
  const key =
    target.kind === "project"
      ? `project:${target.projectId}:${target.rootId ?? ""}`
      : `session:${target.sessionId}:${target.rootId ?? ""}`;
  return (
    <GitSyncDialog
      key={key}
      target={target}
      onClose={closeSync}
      onCompleted={(completed) => {
        invalidateWorkspaceGit(completed.projectId ?? null);
      }}
    />
  );
}
