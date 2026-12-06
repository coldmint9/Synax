import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  agentRuntimeApi,
  type AgentSession,
} from "../../adapters/transport/agentRuntime";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import { listen } from "../../shared/core/dom";
import { ProjectBadgeRefresh } from "./projectBadgeRefresh";
import { subscribePinnedChange } from "./sessionPin";
import { useAgentSessionStore } from "./state/agentSessionStore";














export const SESSION_SEAT_LIMIT = 100;

export type SessionSeatQuery = { pinned: true } | { flowRole: "member" };

const SETTLED_STATUSES = new Set<string>([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);

interface SeatSnapshot {
  rows: AgentSession[];
  isLoading: boolean;
}

const EMPTY_SNAPSHOT: SeatSnapshot = { rows: [], isLoading: false };
const LOADING_SNAPSHOT: SeatSnapshot = { rows: [], isLoading: true };

interface SeatEntry {
  readonly snapshot: SeatSnapshot;
  readonly owner: ProjectBadgeRefresh<{ items: AgentSession[] }>;
  readonly listeners: Set<() => void>;
  drop(sessionId: string): void;
  teardown(): void;
}

const seats = new Map<string, SeatEntry>();

function noop() {}

function openSeat(key: string, query: SessionSeatQuery): SeatEntry {
  const listeners = new Set<() => void>();
  let snapshot: SeatSnapshot = LOADING_SNAPSHOT;
  const publish = (next: SeatSnapshot) => {
    snapshot = next;
    for (const listener of [...listeners]) listener();
  };

  const owner = new ProjectBadgeRefresh<{ items: AgentSession[] }>(
    () => agentRuntimeApi.listSessions({ ...query, limit: SESSION_SEAT_LIMIT }),
    ({ items: rows }) => publish({ rows, isLoading: false }),
  );

  const changed = (event: MessageEvent) => {
    try {
      const { sessionId, patch } = JSON.parse(event.data) as {
        sessionId?: string;
        patch?: Record<string, unknown>;
      };
      if (!patch || typeof patch !== "object") {
        owner.invalidate();
        return;
      }
      const metadata = patch.sessionMetadata;
      if (metadata && typeof metadata === "object") {
        if ("pinned" in metadata) {
          owner.invalidate();
          return;
        }
        if (
          ["archivedAt", "deletedAt", "forkPreparing", "parentSessionId"].some(
            (field) => field in metadata,
          )
        ) {
          owner.invalidate();
          return;
        }
      }
      if ("projectId" in patch || "parentSessionId" in patch || "title" in patch) {
        owner.invalidate();
        return;
      }
      const row = snapshot.rows.find((session) => session.id === sessionId);
      
      if (!row) return;
      if ("status" in patch && patch.status !== row.status) {
        owner.invalidate();
        return;
      }
      if (
        SETTLED_STATUSES.has(row.status) &&
        "updatedAt" in patch &&
        patch.updatedAt !== row.updatedAt
      ) {
        owner.invalidate();
      }
    } catch {
      owner.invalidate();
    }
  };

  
  
  const stopEvents = subscribe({
    onConnect: () => owner.invalidate(),
    events: {
      session_created: () => owner.invalidate(),
      session_changed: changed,
      session_deleted: () => owner.invalidate(),
      session_archived: () => owner.invalidate(),
    },
  });
  const stopPinned = subscribePinnedChange(() => void owner.refresh());
  
  
  const stopFocus = listen(window, "focus", () => owner.invalidate());
  const stopVisibility = listen(document, "visibilitychange", () => {
    if (document.visibilityState === "visible") owner.invalidate();
  });

  const entry: SeatEntry = {
    get snapshot() {
      return snapshot;
    },
    owner,
    listeners,
    drop(sessionId: string) {
      const rows = snapshot.rows.filter((session) => session.id !== sessionId);
      if (rows.length === snapshot.rows.length) return;
      publish({ rows, isLoading: snapshot.isLoading });
    },
    teardown() {
      stopEvents();
      stopPinned();
      stopFocus?.();
      stopVisibility?.();
      owner.dispose();
    },
  };

  seats.set(key, entry);
  void owner.refresh();
  return entry;
}

function subscribeSeat(
  key: string,
  query: SessionSeatQuery,
  listener: () => void,
): () => void {
  const entry = seats.get(key) ?? openSeat(key, query);
  entry.listeners.add(listener);
  return () => {
    if (!entry.listeners.delete(listener)) return;
    if (entry.listeners.size > 0) return;
    entry.teardown();
    if (seats.get(key) === entry) seats.delete(key);
  };
}

function seatKey(projectKey: string, query: SessionSeatQuery): string {
  
  return `${projectKey}\u0000${JSON.stringify(query)}`;
}

export interface SessionSeatRows {
  
  rows: AgentSession[];
  isLoading: boolean;
  refresh: () => Promise<void>;
  
  drop: (sessionId: string) => void;
}





export function useSessionSeat(
  projectIds: readonly string[],
  query: SessionSeatQuery,
  isSeated: (session: AgentSession) => boolean,
): SessionSeatRows {
  const projectKey = JSON.stringify(
    [...new Set(projectIds.filter(Boolean))].sort(),
  );
  const hasProjects = projectKey !== "[]";
  const key = seatKey(projectKey, query);

  const subscribeRows = useCallback(
    (listener: () => void) =>
      hasProjects ? subscribeSeat(key, query, listener) : noop,
    [hasProjects, key, query],
  );
  const readRows = useCallback(
    () =>
      hasProjects
        ? (seats.get(key)?.snapshot ?? LOADING_SNAPSHOT)
        : EMPTY_SNAPSHOT,
    [hasProjects, key],
  );
  const snapshot = useSyncExternalStore(subscribeRows, readRows, readRows);

  
  
  const liveRows = useAgentSessionStore(
    useShallow((state) => state.sessions.filter(isSeated)),
  );

  const rows = useMemo(() => {
    const live = new Map(liveRows.map((session) => [session.id, session]));
    return snapshot.rows.map((row) => live.get(row.id) ?? row);
  }, [snapshot, liveRows]);

  const refresh = useCallback(
    () => seats.get(key)?.owner.refresh() ?? Promise.resolve(),
    [key],
  );

  const drop = useCallback(
    (sessionId: string) => seats.get(key)?.drop(sessionId),
    [key],
  );

  return { rows, isLoading: snapshot.isLoading, refresh, drop };
}
