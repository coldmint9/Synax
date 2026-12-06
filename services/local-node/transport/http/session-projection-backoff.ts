















import { isChatSessionId } from "../../modules/agent-runtime/session-scope.js";


export const PROJECTION_MISSING_BACKOFF_MS = 60_000;

const MAX_REMEMBERED_IDS = 512;










export function isRuntimeSessionId(id: string): boolean {
  if (!isChatSessionId(id)) return false;
  if (id === "auto-resume") return false;
  if (/^session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return false;
  return true;
}

export interface ProjectionBackoff {
  
  blocked(id: string): boolean;
  
  remember(id: string): void;
  
  forget(id: string): void;
  readonly size: number;
}

export function createProjectionBackoff(
  now: () => number = Date.now,
  windowMs = PROJECTION_MISSING_BACKOFF_MS,
): ProjectionBackoff {
  const until = new Map<string, number>();
  return {
    blocked(id) {
      const expiry = until.get(id);
      if (expiry === undefined) return false;
      if (expiry > now()) return true;
      until.delete(id);
      return false;
    },
    remember(id) {
      if (!until.has(id) && until.size >= MAX_REMEMBERED_IDS)
        until.delete(until.keys().next().value!);
      until.set(id, now() + windowMs);
    },
    forget(id) {
      until.delete(id);
    },
    get size() {
      return until.size;
    },
  };
}


export const projectionBackoff = createProjectionBackoff();
