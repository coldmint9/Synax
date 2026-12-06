import { useSessionSearch } from "./useSessionSearch";
import {
  useState,
  useMemo,
  useCallback,
  useRef,
  useSyncExternalStore,
} from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import {
  isSessionUnread,
  useAgentSessionStore,
} from "./state/agentSessionStore";
import { useSessionReadMarkers } from "./sessionReadMarkers";
import {
  peekSessionList,
  subscribeSessionList,
} from "./state/sessionListCache";
import { loadWorkspaceSessions } from "./state/workspaceSessionLists";
import { useShellStore } from "../../shared/state/shellStore";
import { buildIntentSessionGroups } from "./sessionIntentGroups";
import type { SessionStatusCounts } from "./sessionStatusDot";
import { writeSessionPinned } from "./sessionPin";
import type {
  AgentSession,
  AgentSessionStatus,
} from "../../adapters/transport/agentRuntime";
import {
  compareSessionsByActivity,
  isWorkbenchRailSession,
  isWorkflowSession,
  listRootSessions,
  type SessionListView,
} from "./sessionBuckets";
import {
  buildForkForest,
  flattenForkForest,
} from "./sessionForks";
import {
  sessionPath,
  workflowSessionPath,
  isNewSessionPath,
  newSessionPath,
} from "./sessionRoutes";



export interface SessionListOptions {
  




  pinnedGroup?: boolean;
}

export interface SessionTreeNode {
  session: AgentSession;
  depth: number;
  children: SessionTreeNode[];
  expanded: boolean;
  
  descendantSelected?: boolean;
  isLastChild?: boolean;
  hasNextSibling?: boolean;
  searchSnippet?: string;
  searchQuery?: string;
  
  searchTerms?: string[];
}

export interface SessionGroup {
  key: string;
  label: string;
  sessions: SessionTreeNode[];
  
  collapsible?: boolean;
  
  statusCounts?: SessionStatusCounts;
  collapsed: boolean;
  count: number;
}


function isWorkspaceTaskSession(session: AgentSession): boolean {
  return isWorkbenchRailSession(session);
}



export function useSessionList(
  locale: "zh" | "en" = "zh",
  listView: SessionListView = "sessions",
  routeProjectId = "",
  options: SessionListOptions = {},
) {
  const seatPinned = options.pinnedGroup !== false;
  const navigate = useNavigate();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const storeProjectId = useAgentSessionStore((s) => s.projectId);
  const storeSessions = useAgentSessionStore((s) => s.sessions);
  const storeRefresh = useAgentSessionStore((s) => s.refreshSessions);
  const storeEnsureLoaded = useAgentSessionStore((s) => s.ensureSessionsLoaded);
  const deleteSession = useAgentSessionStore((s) => s.deleteSession);

  const isProjectReady =
    Boolean(routeProjectId) && storeProjectId === routeProjectId;
  
  const readSessionMarkers = useSessionReadMarkers(routeProjectId);
  
  const remembered = useSyncExternalStore(subscribeSessionList, () =>
    peekSessionList(routeProjectId),
  );
  const pendingSnapshot = isProjectReady ? null : remembered;
  const sessions = pendingSnapshot ? pendingSnapshot.sessions : storeSessions;

  const projectSessions = useMemo(() => {
    if (!routeProjectId) return [];
    return sessions.filter((s) => s.projectId === routeProjectId);
  }, [routeProjectId, sessions]);

  const storeTotal = useAgentSessionStore((s) => s.sessionListTotal);
  const storeOffset = useAgentSessionStore((s) => s.sessionListOffset);
  const storeLoading = useAgentSessionStore((s) => s.sessionListLoading);
  const storeError = useAgentSessionStore((s) => s.sessionListError);
  const total = pendingSnapshot ? pendingSnapshot.total : storeTotal;
  const totalCount = total ?? projectSessions.length;
  const offset = pendingSnapshot ? pendingSnapshot.offset : storeOffset;
  const hasMore = total !== null && offset < total;
  const isRefreshing = pendingSnapshot ? false : storeLoading;
  const error = pendingSnapshot ? null : storeError;
  const storeLoadMore = useAgentSessionStore((s) => s.loadMoreSessions);
  const loadingMore = useRef(false);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const search = useSessionSearch(routeProjectId, searchQuery);
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(new Set());
  const [collapsedSessions, setCollapsedSessions] = useState<Set<string>>(
    new Set(),
  );
  const clusterByIntent = useShellStore(
    (state) => state.preferences.sessionListClusterByIntent,
  );

  const isDraftOpen =
    listView === "sessions" && isNewSessionPath(location.pathname);
  const selectedIdFromUrl = searchParams.get("session");

  const viewCounts = useMemo(() => {
    const topLevel = projectSessions.filter((s) => !s.parentSessionId);
    let sessionsCount = 0;
    let workflow = 0;
    for (const session of topLevel) {
      if (isWorkflowSession(session)) workflow += 1;
      else if (isWorkspaceTaskSession(session)) sessionsCount += 1;
    }
    return { sessions: sessionsCount, workflow };
  }, [projectSessions]);

  const grouped = useMemo<SessionGroup[]>(() => {
    const roots = listRootSessions(projectSessions).filter((s) =>
      listView === "workflow"
        ? isWorkflowSession(s)
        : isWorkspaceTaskSession(s),
    );
    if (search.enabled) {
      const list = search.items.map((item) => item.session);
      const tree = list
        .sort(compareSessionsByActivity)
        .map((session) => ({
          session,
          depth: 0,
          children: [],
          expanded: false,
          searchSnippet: search.items.find(
            (item) => item.session.id === session.id,
          )?.snippet,
          searchQuery: search.query,
          searchTerms: search.terms,
        }));
      return [{
        key: listView,
        label: listView === "sessions" ? (locale === "zh" ? "会话" : "Sessions") : "Workflows",
        sessions: tree,
        collapsed: false,
        count: tree.length,
      }];
    }

    
    
    
    const forest = buildForkForest(roots, {
      collapsed: collapsedSessions,
      selectedId: isDraftOpen ? null : selectedIdFromUrl,
      nestUnderPinned: seatPinned,
    }).sort((left, right) =>
      compareSessionsByActivity(left.session, right.session),
    );
    const pinned = forest.filter(
      (node) => node.session.sessionMetadata?.pinned === true,
    );
    
    const hasPinned = seatPinned && pinned.length > 0;
    const regularRoots = forest.filter(
      (node) => node.session.sessionMetadata?.pinned !== true,
    );
    const pinnedRows = flattenForkForest(pinned);
    
    const clusterable = listView === "sessions" && !search.enabled;
    const bucketByIntent = clusterable && clusterByIntent;
    let regularGroups: SessionGroup[];
    if (bucketByIntent) {
      regularGroups = buildIntentSessionGroups(regularRoots, {
        uncategorized: locale === "zh" ? "未分类" : "Uncategorized",
        isUnread: (session) => isSessionUnread(session, readSessionMarkers),
        flatten: flattenForkForest,
      }).map((group) => ({
        ...group,
        collapsed: collapsedGroups.has(group.key),
      }));
    } else {
      
      
      
      const rows = flattenForkForest(regularRoots);
      regularGroups = [
        {
          key: listView,
          label: listView === "sessions" ? "" : "Workflows",
          sessions: rows,
          collapsed: false,
          count: rows.length,
        },
      ];
    }
    return [
      ...(hasPinned
        ? [
            {
              key: `pinned:${listView}`,
              label: locale === "zh" ? "置顶" : "Pinned",
              sessions: pinnedRows,
              collapsible: true,
              collapsed: collapsedGroups.has(`pinned:${listView}`),
              count: pinnedRows.length,
            },
          ]
        : []),
      ...regularGroups,
    ];
  }, [
    projectSessions,
    search.enabled,
    search.items,
    search.query,
    search.terms,
    collapsedGroups,
    collapsedSessions,
    locale,
    listView,
    clusterByIntent,
    readSessionMarkers,
    seatPinned,
    isDraftOpen,
    selectedIdFromUrl,
  ]);

  
  const [remoteLoad, setRemoteLoad] = useState<{
    loading: boolean;
    error: string | null;
  }>({ loading: false, error: null });
  
  
  
  const [remoteLoadProjectId, setRemoteLoadProjectId] = useState(routeProjectId);
  if (remoteLoadProjectId !== routeProjectId) {
    setRemoteLoadProjectId(routeProjectId);
    setRemoteLoad({ loading: false, error: null });
  }

  const refresh = useCallback(
    async (options?: { joinPending?: boolean }) => {
      if (!routeProjectId) return;
      if (search.enabled) search.refresh();
      if (isProjectReady) {
        await storeRefresh(options);
        return;
      }
      setRemoteLoad({ loading: true, error: null });
      try {
        await loadWorkspaceSessions(routeProjectId, 0);
        setRemoteLoad({ loading: false, error: null });
      } catch (thrown) {
        setRemoteLoad({
          loading: false,
          error: thrown instanceof Error ? thrown.message : String(thrown),
        });
      }
    },
    [
      isProjectReady,
      routeProjectId,
      storeRefresh,
      search.enabled,
      search.refresh,
    ],
  );

  




  const ensureLoaded = useCallback(async () => {
    if (!routeProjectId) return;
    if (search.enabled) search.refresh();
    if (isProjectReady) {
      await storeEnsureLoaded();
      return;
    }
    if (peekSessionList(routeProjectId)) return;
    await refresh();
  }, [
    isProjectReady,
    routeProjectId,
    storeEnsureLoaded,
    search.enabled,
    search.refresh,
    refresh,
  ]);

  const togglePin = useCallback(
    async (id: string) => {
      const current = grouped
        .flatMap((group) => group.sessions)
        .find((node) => node.session.id === id)?.session;
      if (!current || current.projectId !== routeProjectId) return;
      await writeSessionPinned(id, current.sessionMetadata?.pinned !== true);
      await refresh();
    },
    [routeProjectId, refresh, grouped],
  );

  const loadMore = useCallback(async () => {
    if (!routeProjectId || loadingMore.current || !hasMore) return;
    loadingMore.current = true;
    setIsLoadingMore(true);
    try {
      if (isProjectReady) await storeLoadMore();
      else await loadWorkspaceSessions(routeProjectId, offset);
    } finally {
      loadingMore.current = false;
      setIsLoadingMore(false);
    }
  }, [routeProjectId, isProjectReady, hasMore, offset, storeLoadMore]);

  
  const collapsibleGroupKeys = useMemo(
    () =>
      new Set(
        grouped
          .filter((group) => group.collapsible)
          .map((group) => group.key),
      ),
    [grouped],
  );

  const toggleGroup = useCallback(
    (key: string) => {
      if (!collapsibleGroupKeys.has(key)) return;
      setCollapsedGroups((p) => {
        const n = new Set(p);
        n.has(key) ? n.delete(key) : n.add(key);
        return n;
      });
    },
    [collapsibleGroupKeys],
  );

  const toggleExpand = useCallback((id: string) => {
    setCollapsedSessions((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const select = useCallback(
    (id: string) => {
      if (!routeProjectId) return;
      const store = useAgentSessionStore.getState();
      store.markSessionRead(id);
      if (selectedIdFromUrl === id) {
        
        if (!store.panelOpen || store.detailError) store.openPanel(id);
        return;
      }
      navigate(
        listView === "workflow"
          ? workflowSessionPath(routeProjectId, id)
          : sessionPath(routeProjectId, id),
      );
    },
    [listView, navigate, routeProjectId, selectedIdFromUrl],
  );

  const openNewDraft = useCallback(() => {
    if (!routeProjectId || listView !== "sessions") return;
    navigate(newSessionPath(routeProjectId));
  }, [listView, navigate, routeProjectId]);

  return {
    groups: grouped,
    hasPinned: grouped.some((group) => group.key.startsWith("pinned:")),
    
    groupMode: clusterByIntent && listView === "sessions" && !search.enabled
      ? ("intent" as const)
      : ("flat" as const),
    togglePin,
    listView,
    viewCounts,
    totalCount,
    hasMore: search.enabled ? search.hasMore : hasMore,
    isLoadingMore: search.enabled
      ? search.loading && search.items.length > 0
      : isLoadingMore,
    searchQuery,
    setSearchQuery,
    
    searchPending: search.enabled ? (search.indexing?.pending ?? 0) : 0,
    selectedId: isDraftOpen ? null : selectedIdFromUrl,
    select,
    openNewDraft,
    isDraftOpen,
    refresh,
    ensureLoaded,
    loadMore: search.enabled ? search.loadMore : loadMore,
    toggleGroup,
    toggleExpand,
    deleteSession,
    isRefreshing: search.enabled ? search.loading : isRefreshing,
    



    isLoading: search.enabled
      ? search.loading
      : isRefreshing || remoteLoad.loading || (!isProjectReady && !pendingSnapshot),
    error: search.enabled ? search.error : error ?? remoteLoad.error,
    isProjectReady,
  };
}


export type TimeGroup = SessionGroup;


export type StatusFilter = AgentSessionStatus | "all";
