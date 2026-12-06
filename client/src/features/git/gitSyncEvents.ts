






const GIT_SYNC_COMPLETED = "synax:git-sync-completed";

export interface GitSyncCompletion {
  projectId?: string;
}

export function announceGitSync(projectId?: string): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<GitSyncCompletion>(GIT_SYNC_COMPLETED, {
      detail: { projectId },
    }),
  );
}

export function onGitSyncCompleted(
  listener: (completion: GitSyncCompletion) => void,
): () => void {
  if (typeof window === "undefined") return () => undefined;
  const handler = (event: Event) =>
    listener((event as CustomEvent<GitSyncCompletion>).detail ?? {});
  window.addEventListener(GIT_SYNC_COMPLETED, handler);
  return () => window.removeEventListener(GIT_SYNC_COMPLETED, handler);
}
