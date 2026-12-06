import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  agentRuntimeApi,
  type SessionBadgeRow,
} from "../../adapters/transport/agentRuntime";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import { ProjectBadgeRefresh } from "./projectBadgeRefresh";
import {
  isSessionUnread,
  useAgentSessionStore,
} from "./state/agentSessionStore";
import { readMarkersForProject } from "./sessionReadMarkers";
import { useChannelMemberIds } from "./useFlowMemberSessions";
import {
  summarizeSessionDots,
  type SessionDotState,
  type SessionStatusCounts,
} from "./sessionStatusDot";



const COMPLETED_SESSION_STATUSES = new Set<string>(["completed", "failed"]);

export interface ProjectSessionBadge {
  
  waitingInput: number;
  unreadFailed: number;
  running: number;
  unreadCompleted: number;
  total: number;
}

export interface ProjectSessionActivity {
  status: "waiting" | "failed" | "running" | "unread";
  count: number;
}

export function projectSessionActivity(badge?: ProjectSessionBadge): ProjectSessionActivity | undefined {
  if (!badge) return undefined;
  if (badge.waitingInput > 0) return { status: "waiting", count: badge.waitingInput };
  if (badge.unreadFailed > 0) return { status: "failed", count: badge.unreadFailed };
  if (badge.running > 0) return { status: "running", count: badge.running };
  if (badge.unreadCompleted > 0) return { status: "unread", count: badge.unreadCompleted };
  return undefined;
}

export function dotStateOf(
  session: SessionBadgeRow,
  readMarkers: Readonly<Record<string, string>>,
): SessionDotState {
  return {
    status: session.status,
    
    unread: isSessionUnread(session, readMarkers),
  };
}

function badgeOfCounts(counts: SessionStatusCounts): ProjectSessionBadge {
  const waitingInput = counts.warning ?? 0;
  const unreadFailed = counts.danger ?? 0;
  const running = counts.running ?? 0;
  const unreadCompleted = counts.success ?? 0;
  return {
    waitingInput,
    unreadFailed,
    running,
    unreadCompleted,
    total: waitingInput + unreadFailed + running + unreadCompleted,
  };
}

interface ProjectSessionBadgeInput {
  sessions: readonly SessionBadgeRow[];
  readMarkers: Readonly<Record<string, string>>;
  
  excludeSessionIds?: ReadonlySet<string>;
}

export function projectSessionBadge({
  sessions,
  readMarkers,
  excludeSessionIds,
}: ProjectSessionBadgeInput): ProjectSessionBadge {
  return badgeOfCounts(
    summarizeSessionDots(
      sessions
        .filter((session) => !excludeSessionIds?.has(session.id))
        .map((session) => dotStateOf(session, readMarkers)),
    ),
  );
}

export interface ProjectSessionBadgesResult {
  badges: Readonly<Record<string, ProjectSessionBadge>>;
  refresh: () => Promise<void>;
}

interface BadgeSnapshot {
  sessionsByProject: Record<string, SessionBadgeRow[]>;
}

const EMPTY_BADGE_SNAPSHOT: BadgeSnapshot = { sessionsByProject: {} };

interface BadgeStore {
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => BadgeSnapshot;
  refresh: () => Promise<void>;
}








function createBadgeStore(projectIds: readonly string[]): BadgeStore {
  const listeners = new Set<() => void>();
  let snapshot = EMPTY_BADGE_SNAPSHOT;
  let owner: ProjectBadgeRefresh<{ items: SessionBadgeRow[] }> | null = null;
  let rows = new Map<string, SessionBadgeRow>();
  let unsubscribeEvents: (() => void) | null = null;

  const publish = (sessionsByProject: Record<string, SessionBadgeRow[]>) => {
    snapshot = { sessionsByProject };
    for (const listener of listeners) listener();
  };

  const open = () => {
    rows = new Map();
    const next = new ProjectBadgeRefresh(
      () => agentRuntimeApi.listSessionBadges([...projectIds]),
      ({ items }) => {
        rows = new Map(items.map(row => [row.id, row]));
        const grouped: Record<string, SessionBadgeRow[]> = Object.fromEntries(projectIds.map(id => [id, []]));
        for (const row of items) if (row.projectId in grouped) grouped[row.projectId].push(row);
        publish(grouped);
      },
    );
    owner = next;
    const invalidate = () => next.invalidate();
    const changed = (event: MessageEvent) => {
      try {
        const { sessionId, patch } = JSON.parse(event.data);
        if (!patch || typeof patch !== "object") { invalidate(); return; }
        const metadata = patch.sessionMetadata;
        if (metadata && ["archivedAt", "deletedAt", "forkPreparing", "runtimeControl"].some(key => key in metadata)) {
          invalidate(); return;
        }
        if ("projectId" in patch || "parentSessionId" in patch) { invalidate(); return; }
        const row = rows.get(sessionId);
        
        if ("status" in patch && (!row || patch.status !== row.status)) { invalidate(); return; }
        
        if (row && COMPLETED_SESSION_STATUSES.has(row.status) && "updatedAt" in patch && patch.updatedAt !== row.updatedAt)
          invalidate();
      } catch { invalidate(); }
    };
    unsubscribeEvents = subscribe({
      onConnect: invalidate,
      events: {
        session_created: invalidate,
        session_changed: changed,
        session_deleted: invalidate,
        session_archived: invalidate,
      },
    });
    void next.refresh();
  };

  const close = () => {
    unsubscribeEvents?.();
    unsubscribeEvents = null;
    owner?.dispose();
    owner = null;
    rows = new Map();
    snapshot = EMPTY_BADGE_SNAPSHOT;
  };

  return {
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) open();
      return () => {
        if (!listeners.delete(listener)) return;
        if (listeners.size === 0) close();
      };
    },
    getSnapshot: () => snapshot,
    refresh: () => owner?.refresh() ?? Promise.resolve(),
  };
}

export function useProjectSessionBadges(
  projectIds: readonly string[],
): ProjectSessionBadgesResult {
  const projectKey = JSON.stringify(
    [...new Set(projectIds.filter(Boolean))].sort(),
  );
  const stableProjectIds = useMemo<string[]>(
    () => JSON.parse(projectKey),
    [projectKey],
  );
  const readMarkers = useAgentSessionStore((state) => state.readSessionMarkers);
  const activeProjectId = useAgentSessionStore((state) => state.projectId);
  
  const channelMemberIds = useChannelMemberIds(stableProjectIds);
  
  const readMarkersByProject = useMemo(() => Object.fromEntries(
    stableProjectIds.map((projectId) => [
      projectId,
      readMarkersForProject(projectId, activeProjectId, readMarkers),
    ]),
  ), [activeProjectId, readMarkers, stableProjectIds]);
  const store = useMemo(
    () => createBadgeStore(stableProjectIds),
    [stableProjectIds],
  );
  const { sessionsByProject } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
  );

  const refresh = useCallback(() => store.refresh(), [store]);

  const badges = useMemo(() => {
    const nextBadges: Record<string, ProjectSessionBadge> = {};
    for (const projectId of stableProjectIds) {
      nextBadges[projectId] = projectSessionBadge({
        sessions: sessionsByProject[projectId] ?? [],
        readMarkers: readMarkersByProject[projectId] ?? {},
        excludeSessionIds: channelMemberIds,
      });
    }
    return nextBadges;
  }, [channelMemberIds, readMarkersByProject, sessionsByProject, stableProjectIds]);

  return { badges, refresh };
}
