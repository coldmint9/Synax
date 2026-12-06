




export type GitSyncTarget =
  | {
      kind: "project";
      projectId: string;
      rootId?: string;
      label?: string;
    }
  | {
      kind: "session";
      
      projectId?: string;
      sessionId: string;
      rootId?: string;
      label?: string;
    };

type Listener = (target: GitSyncTarget) => void;

const listeners = new Set<Listener>();

export function requestGitSync(target: GitSyncTarget): void {
  
  for (const listener of [...listeners]) listener(target);
}

export function subscribeGitSync(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
