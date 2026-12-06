import {
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import { MoreHorizontal, X } from "@/shared/ui/icons";
import { GitCommitHorizontal } from "lucide-react";
import type {
  GitCommitSummary,
  GitWorkspaceSummary,
} from "../../adapters/transport/project";
import { projectApi, type GitCommitDetail } from "../../adapters/transport/project";
import { onApiRecovery } from "../../shared/lib/apiConnectivity";
import { listen } from "../../shared/core/dom";


const RETRY_DELAYS_MS = [1_000, 2_000, 5_000];
import {
  GitHistoryActionDialog,
  HistoryContextTarget,
  type HistoryActionSelection,
} from "./GitHistoryActions";
import type { GitActionResult } from "../../../../services/local-node/modules/git-history-contracts";
import type {
  GitAssociations,
  GitLinkedSession,
} from "../../../../services/local-node/modules/git-epic-contracts";
import { GitEpicPanel } from "./GitEpics";
import { GitCommitSessionsDialog } from "./GitCommitSessionsDialog";
import { MergeFileViewer } from "../../shared/ui/file-viewer/MergeFileViewer";
import { Button } from "../../shared/ui/ui/Button";
import { GitHistoryRefs } from "./GitHistoryRefs";
import { GitCommitInspector } from "./GitCommitInspector";
import { GitCommitDialog } from "./GitCommitDialog";
import { GitOperationPanel } from "./GitOperationPanel";
import { GitPushDialog } from "./GitPushDialog";
import { useAutoFetchPreference, useAutoGitFetch } from "./useAutoGitFetch";
import {
  readLastOpenedCommit,
  rememberOpenedCommit,
} from "./gitHistorySelection";
import type { MergeFile } from "../../../../services/local-node/modules/git-mr/contracts";
import { readStaleResource, writeStaleResource } from "../../shared/lib/staleResource";
import { useMediaQuery } from "../../shared/hooks/useMediaQuery";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import {
  MAIN_CONTENT_MIN,
  useResizablePanel,
} from "../agent-workspace/useResizablePanel";
import {
  classifyGitRef,
  gitRefChipVars,
  gitRefLabel,
} from "./gitRefChips";

const LANE_WIDTH = 12;
const LANE_PAD = 8;
const MAX_VISIBLE_LANES = 10;
const ROW_HEIGHT = 45;
const NODE_CENTER_Y = 14;
const NODE_RADIUS = 5;
const MERGE_RADIUS = 6;
const NO_SESSIONS: GitLinkedSession[] = [];

const noSnapshot = () => null;
const noopRelease = () => {};

const COMMIT_SESSION_BATCH = 200;
const GRAPH_STROKE_WIDTH = 2.2;
const HISTORY_PANE_DEFAULT = 300;
const HISTORY_PANE_MIN = 240;
const HISTORY_PANE_MAX = 640;
const HISTORY_PANE_STORAGE_KEY = "git-history-pane-width";

export const RAIL_TEXT_GAP = 7;


export const LANE_PALETTE = [
  "#2E6BFF",
  "#8A4DFF",
  "#E6A700",
  "#FF3E8A",
  "#00B894",
  "#FF7A1A",
  "#22C55E",
  "#00B4D8",
  "#F43F5E",
  "#D946EF",
] as const;

type TopologyConnection = { from: number; to: number; merge: boolean };
type TopologyRow = { nodeLane: number; connections: TopologyConnection[] };

export {
  LANE_WIDTH,
  LANE_PAD,
  MAX_VISIBLE_LANES,
  ROW_HEIGHT,
  NODE_RADIUS,
  MERGE_RADIUS,
  GRAPH_STROKE_WIDTH,
};

export function buildTopology(commits: GitCommitSummary[]) {
  let active: string[] = [];
  const rows: TopologyRow[] = [];

  commits.forEach((commit) => {
    const before = [...active];
    const existingLane = before.indexOf(commit.id);
    const nodeLane = existingLane >= 0 ? existingLane : before.length;
    const parents = commit.parents;
    const after = before.slice();
    after.splice(nodeLane, 1, ...parents);
    const uniqueAfter = [...new Set(after)];
    const connections: TopologyConnection[] = [];

    before.forEach((laneId, from) => {
      if (laneId === commit.id) return;
      const to = uniqueAfter.indexOf(laneId);
      if (to >= 0) connections.push({ from, to, merge: false });
    });
    parents.forEach((parent) => {
      const to = uniqueAfter.indexOf(parent);
      if (to >= 0)
        connections.push({ from: nodeLane, to, merge: parents.length > 1 });
    });

    active = uniqueAfter;
    rows.push({ nodeLane, connections });
  });
  return rows;
}

function nodeY(row: number) {
  return row * ROW_HEIGHT + NODE_CENTER_Y;
}

export function laneColor(lane: number) {
  const index =
    ((lane % LANE_PALETTE.length) + LANE_PALETTE.length) % LANE_PALETTE.length;
  return LANE_PALETTE[index];
}

export function laneX(lane: number) {
  return LANE_PAD + Math.min(Math.max(lane, 0), MAX_VISIBLE_LANES - 1) * LANE_WIDTH;
}

export function connectionMaxX(from: number, to: number) {
  return Math.max(laneX(from), laneX(to));
}

export function railWidthFor(topology: TopologyRow[]) {
  const strokePad = GRAPH_STROKE_WIDTH / 2;
  let maxInk = LANE_PAD + NODE_RADIUS + strokePad;
  for (const row of topology) {
    if (row.nodeLane < MAX_VISIBLE_LANES) {
      const isMerge = row.connections.some(
        (connection) => connection.merge && connection.from === row.nodeLane,
      );
      const radius = isMerge ? MERGE_RADIUS : NODE_RADIUS;
      maxInk = Math.max(maxInk, laneX(row.nodeLane) + radius + strokePad);
    }
    for (const connection of row.connections) {
      if (
        connection.from >= MAX_VISIBLE_LANES &&
        connection.to >= MAX_VISIBLE_LANES
      ) {
        continue;
      }
      maxInk = Math.max(maxInk, connectionMaxX(connection.from, connection.to) + strokePad);
    }
  }
  return Math.ceil(maxInk + RAIL_TEXT_GAP);
}

function topologyPath(from: number, to: number, row: number) {
  const fromX = laneX(from);
  const toX = laneX(to);
  const fromY = nodeY(row);
  const toY = nodeY(row + 1);
  if (fromX === toX) return `M ${fromX} ${fromY} L ${toX} ${toY}`;
  const bend = Math.max(10, ROW_HEIGHT * 0.28);
  return `M ${fromX} ${fromY} C ${fromX} ${fromY + bend}, ${toX} ${toY - bend}, ${toX} ${toY}`;
}

function connectionColor(connection: TopologyConnection) {
  
  return laneColor(connection.merge ? connection.to : connection.from);
}

const SHORT_DATE_FORMAT = new Intl.DateTimeFormat("zh-CN", {
  month: "numeric",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

function shortDate(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  return SHORT_DATE_FORMAT.format(date);
}

function relativeTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return value;
  const diff = Date.now() - date.valueOf();
  if (diff < 45_000) return "刚刚";
  if (diff < 3_600_000) return `${Math.max(1, Math.floor(diff / 60_000))} 分钟前`;
  if (diff < 86_400_000) return `${Math.max(1, Math.floor(diff / 3_600_000))} 小时前`;
  if (diff < 7 * 86_400_000) return `${Math.max(1, Math.floor(diff / 86_400_000))} 天前`;
  return shortDate(value);
}

export default function GitHistoryTree({
  workspace,
  projectId,
  rootId,
  focusCommitId,
  onRefreshWorkspace,
}: {
  workspace: GitWorkspaceSummary;
  projectId?: string;
  rootId?: string;
  focusCommitId?: string;
  
  onRefreshWorkspace?: () => void;
}) {
  const [scope, setScope] = useState("");
  const compactLayout = useMediaQuery("(max-width: 1023px)");
  
  
  const compactLayoutRef = useRef(compactLayout);
  compactLayoutRef.current = compactLayout;
  const historyPane = useResizablePanel(
    "left",
    HISTORY_PANE_DEFAULT,
    HISTORY_PANE_MIN,
    HISTORY_PANE_MAX,
    HISTORY_PANE_STORAGE_KEY,
  );
  const [lastOpened] = useState<string | null>(() =>
    projectId ? readLastOpenedCommit(projectId, rootId) : null,
  );
  const historyCacheKey = `git-history:${projectId ?? "embedded"}:${rootId ?? ""}:${scope || "all"}`;
  const cachedHistory = projectId
    ? readStaleResource<{ commits: GitCommitSummary[]; nextOffset: number | null; snapshot?: string }>(historyCacheKey)
    : undefined;
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selectedIdRef = useRef<string | null>(null);
  
  
  selectedIdRef.current = selectedId;
  const restoredIdRef = useRef<string | null>(null);
  const pendingNewestRef = useRef(false);
  const newestIdRef = useRef<string | null>(null);
  const autoSelectedRef = useRef(false);
  const userSelectedRef = useRef(false);
  const dismissedRef = useRef(false);
  const [pages, setPages] = useState<GitCommitSummary[]>(() => cachedHistory?.commits ?? []);
  const [nextOffset, setNextOffset] = useState<number | null>(() => cachedHistory?.nextOffset ?? 0);
  const nextOffsetRef = useRef<number | null>(cachedHistory?.nextOffset ?? 0);
  const snapshot = useRef<string | undefined>(cachedHistory?.snapshot);
  const generation = useRef(0);
  const inFlight = useRef(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [autoFetch] = useAutoFetchPreference();
  useAutoGitFetch({
    projectId,
    rootId,
    enabled: autoFetch,
    onFetched: () => onRefreshWorkspace?.(),
  });
  const attemptsRef = useRef(0);
  const retryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const [detail, setDetail] = useState<GitCommitDetail | null>(null);
  const [detailError, setDetailError] = useState("");
  const [detailRetry, setDetailRetry] = useState(0);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectionTrigger = useRef<HTMLElement | null>(null);
  const viewportRef = useRef<HTMLDivElement>(null);
  const openCommit = useCallback((id: string) => {
    selectionTrigger.current =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    pendingNewestRef.current = false;
    restoredIdRef.current = null;
    autoSelectedRef.current = false;
    userSelectedRef.current = true;
    dismissedRef.current = false;
    if (projectId) rememberOpenedCommit(projectId, rootId, id);
    setSelectedId(id);
  }, [projectId, rootId]);
  
  const openCommitRef = useRef(openCommit);
  openCommitRef.current = openCommit;
  const closeCommit = useCallback(() => {
    dismissedRef.current = true;
    pendingNewestRef.current = false;
    restoredIdRef.current = null;
    setSelectedId(null);
    if (selectionTrigger.current?.isConnected)
      selectionTrigger.current.focus({ preventScroll: true });
    else searchRef.current?.focus({ preventScroll: true });
  }, []);
  const filteredCommitsRef = useRef<GitCommitSummary[]>([]);
  




  const onHistoryHotkey = useCallback((event: KeyboardEvent) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "/") {
      const target = event.target as HTMLElement;
      if (
        !target.closest(
          "input, textarea, select, [contenteditable]:not([contenteditable=false])",
        ) &&
        !document.querySelector(
          '[role="dialog"], [role="menu"], [data-slot="popover"]',
        )
      ) {
        event.preventDefault();
        searchRef.current?.focus();
      }
      return;
    }
    if (event.key !== "j" && event.key !== "k") return;
    const target = event.target as HTMLElement;
    if (
      target.closest(
        "input, textarea, select, [contenteditable]:not([contenteditable=false])",
      )
    )
      return;
    if (
      document.querySelector(
        '[role="dialog"], [role="menu"], [data-slot="popover"]',
      )
    )
      return;
    const list = filteredCommitsRef.current;
    if (!list.length) return;
    event.preventDefault();
    const current = list.findIndex((commit) => commit.id === selectedIdRef.current);
    const direction = event.key === "j" ? 1 : -1;
    const nextIndex =
      current < 0
        ? direction > 0
          ? 0
          : list.length - 1
        : Math.max(0, Math.min(list.length - 1, current + direction));
    const next = list[nextIndex];
    if (next) openCommitRef.current(next.id);
  }, []);
  const bindHistoryKeys = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      return listen(document, "keydown", onHistoryHotkey);
    },
    [onHistoryHotkey],
  );
  const [action, setAction] = useState<HistoryActionSelection | null>(null);
  const [syncMode, setSyncMode] = useState<"commit" | "push" | null>(null);
  const [pending, setPending] = useState<{
    commit: boolean;
    push: boolean;
  } | null>(null);
  const [actionResult, setActionResult] = useState<GitActionResult | null>(
    null,
  );
  const [associations, setAssociations] = useState<GitAssociations | null>(
    null,
  );
  const [associationError, setAssociationError] = useState("");
  
  const [commitSessions, setCommitSessions] = useState<Record<string, GitLinkedSession[]>>({});
  const [commitSessionTarget, setCommitSessionTarget] = useState<{
    id: string;
    sessions: GitLinkedSession[];
  } | null>(null);
  const requestedCommitSessions = useRef(new Set<string>());
  
  const commitSessionsGeneration = useRef(0);
  const [conflictFile, setConflictFile] = useState<MergeFile | null>(null);
  const [conflictError, setConflictError] = useState("");
  const refreshState = useCallback(() => {
    if (projectId)
      void projectApi
        .gitState(projectId, rootId)
        .then(setActionResult)
        .catch((err) => setConflictError(String(err.message ?? err)));
  }, [projectId, rootId]);
  
  
  const subscribeGitState = useCallback(() => {
    setActionResult(null);
    setConflictFile(null);
    setConflictError("");
    refreshState();
    const stopFocus = listen(window, "focus", refreshState);
    return () => stopFocus?.();
  }, [projectId, rootId, workspace, refreshState]);
  useSyncExternalStore(subscribeGitState, noSnapshot, noSnapshot);
  

  const pendingVersion = useRef(0);
  const refreshPending = useCallback(() => {
    if (!projectId) {
      setPending({ commit: false, push: false });
      return;
    }
    const version = ++pendingVersion.current;
    void projectApi
      .gitCommitPreview(projectId, rootId)
      .then((value) => {
        if (version !== pendingVersion.current) return;
        setPending({ commit: value.files.length > 0, push: value.ahead > 0 });
      })
      .catch(() => {
        if (version === pendingVersion.current) setPending(null);
      });
  }, [projectId, rootId]);
  const subscribePending = useCallback(() => {
    refreshPending();
    const stopFocus = listen(window, "focus", refreshPending);
    return () => {
      pendingVersion.current++;
      stopFocus?.();
    };
  }, [refreshPending, workspace]);
  useSyncExternalStore(subscribePending, noSnapshot, noSnapshot);
  const openConflict = async (path: string) => {
    if (!projectId) return;
    setConflictError("");
    try {
      setConflictFile(await projectApi.gitConflict(projectId, path, rootId));
    } catch (err) {
      setConflictError(String(err instanceof Error ? err.message : err));
    }
  };
  const refreshAssociations = useCallback(() => {
    if (!projectId) return;
    void projectApi
      .gitAssociations(projectId, rootId)
      .then((value) => {
        setAssociations(value);
        setAssociationError("");
      })
      .catch((err) => setAssociationError(String(err.message ?? err)));
  }, [projectId, rootId]);
  const subscribeAssociations = useCallback(() => {
    setAssociations(null);
    setCommitSessions({});
    setCommitSessionTarget(null);
    requestedCommitSessions.current.clear();
    commitSessionsGeneration.current++;
    refreshAssociations();
    const stopFocus = listen(window, "focus", refreshAssociations);
    return () => stopFocus?.();
  }, [projectId, rootId, workspace, refreshAssociations]);
  useSyncExternalStore(subscribeAssociations, noSnapshot, noSnapshot);
  const activeWorktree =
    workspace.worktrees.find((item) => item.path === workspace.defaultPath) ??
    workspace.worktrees.find((item) => item.primary);
  
  const commitReady = pending
    ? pending.commit
    : Boolean(activeWorktree?.dirty);
  const pushReady = pending
    ? pending.push
    : (workspace.checkout?.ahead ?? 0) > 0;
  const actionHead = actionResult?.head ?? activeWorktree?.head ?? "";
  const commits = projectId ? pages : (workspace.commits ?? []);
  
  const syncCommitSessions = (list: GitCommitSummary[]) => {
    if (!projectId) return;
    const missing = list
      .map((commit) => commit.id)
      .filter((id) => !requestedCommitSessions.current.has(id));
    if (!missing.length) return;
    for (const id of missing) requestedCommitSessions.current.add(id);
    const version = commitSessionsGeneration.current;
    void (async () => {
      try {
        const links: Record<string, GitLinkedSession[]> = {};
        for (let index = 0; index < missing.length; index += COMMIT_SESSION_BATCH) {
          const response = await projectApi.gitCommitSessions(projectId, {
            rootId,
            shas: missing.slice(index, index + COMMIT_SESSION_BATCH),
          });
          for (const link of response.links) links[link.sha] = link.sessions;
        }
        if (version !== commitSessionsGeneration.current) return;
        setCommitSessions((previous) => ({ ...previous, ...links }));
      } catch (err) {
        for (const id of missing) requestedCommitSessions.current.delete(id);
        if (version === commitSessionsGeneration.current)
          setAssociationError(String(err instanceof Error ? err.message : err));
      }
    })();
  };
  
  const loadPageRef = useRef<(offset: number, reset?: boolean) => Promise<void>>(
    async () => {},
  );
  const scheduleRetry = (version: number) => {
    if (retryTimer.current !== undefined) clearTimeout(retryTimer.current);
    const delay =
      RETRY_DELAYS_MS[Math.min(attemptsRef.current, RETRY_DELAYS_MS.length - 1)];
    attemptsRef.current += 1;
    retryTimer.current = setTimeout(() => {
      retryTimer.current = undefined;
      if (version === generation.current) void loadPageRef.current(0);
    }, delay);
  };
  const loadPage = async (offset: number, reset = false) => {
    if (!projectId) return;
    if (reset) {
      generation.current++;
      inFlight.current = false;
      snapshot.current = undefined;
      nextOffsetRef.current = 0;
    }
    if (inFlight.current || offset !== nextOffsetRef.current) return;
    const version = generation.current;
    inFlight.current = true;
    setLoading(true);
    setError("");
    try {
      const page = await projectApi.gitHistory(projectId, {
        rootId,
        offset,
        snapshot: snapshot.current,
        ref: scope || undefined,
      });
      if (version !== generation.current) return;
      attemptsRef.current = 0;
      if (retryTimer.current !== undefined) {
        clearTimeout(retryTimer.current);
        retryTimer.current = undefined;
      }
      snapshot.current = page.snapshot;
      const nextCommits = [
        ...new Map(
          (offset === 0 ? page.commits : [...pages, ...page.commits]).map(
            (commit) => [commit.id, commit],
          ),
        ).values(),
      ];
      setPages(nextCommits);
      syncCommitSessions(nextCommits);
      if (offset === 0) {
        newestIdRef.current = page.commits[0]?.id ?? null;
        if (pendingNewestRef.current) {
          pendingNewestRef.current = false;
          const newest = page.commits[0];
          if (newest) {
            autoSelectedRef.current = true;
            setSelectedId(newest.id);
          }
        }
      }
      if (projectId) {
        writeStaleResource(historyCacheKey, {
          commits: nextCommits,
          nextOffset: page.nextOffset,
          snapshot: page.snapshot,
        });
      }
      nextOffsetRef.current = page.nextOffset;
      setNextOffset(page.nextOffset);
    } catch (err) {
      if (version === generation.current) {
        setError(err instanceof Error ? err.message : String(err));
        if (offset === 0) scheduleRetry(version);
      }
    } finally {
      if (version === generation.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  };
  loadPageRef.current = loadPage;
  




  const subscribeHistoryScope = useCallback(() => {
    generation.current++;
    inFlight.current = false;
    snapshot.current = undefined;
    nextOffsetRef.current = 0;
    const cached = projectId
      ? readStaleResource<{ commits: GitCommitSummary[]; nextOffset: number | null; snapshot?: string }>(historyCacheKey)
      : undefined;
    const cachedCommits = cached?.commits ?? [];
    setPages(cachedCommits);
    setNextOffset(cached?.nextOffset ?? 0);
    const kept =
      selectedIdRef.current &&
      cachedCommits.some((commit) => commit.id === selectedIdRef.current)
        ? selectedIdRef.current
        : null;
    const compact = compactLayoutRef.current;
    const restored =
      focusCommitId ??
      kept ??
      (dismissedRef.current || userSelectedRef.current || compact
        ? null
        : lastOpened);
    restoredIdRef.current = restored;
    pendingNewestRef.current =
      Boolean(projectId) &&
      !compact &&
      restored === null &&
      !dismissedRef.current;
    autoSelectedRef.current = restored !== null;
    if (focusCommitId && projectId)
      rememberOpenedCommit(projectId, rootId, focusCommitId);
    setSelectedId(restored);
    syncCommitSessions(cachedCommits);
    void loadPageRef.current(0);
    return () => {
      generation.current++;
      if (retryTimer.current !== undefined) {
        clearTimeout(retryTimer.current);
        retryTimer.current = undefined;
      }
    };
  }, [projectId, rootId, workspace, focusCommitId, scope, lastOpened, historyCacheKey]);
  useSyncExternalStore(subscribeHistoryScope, noSnapshot, noSnapshot);
  const subscribeRecovery = useCallback(() => {
    if (!projectId) return noopRelease;
    return onApiRecovery(() => {
      attemptsRef.current = 0;
      void loadPageRef.current(0, true);
    });
  }, [projectId, rootId, scope]);
  useSyncExternalStore(subscribeRecovery, noSnapshot, noSnapshot);
  const subscribeDetail = useCallback(() => {
    let active = true;
    setDetail(null);
    setDetailError("");
    if (projectId && selectedId)
      void projectApi
        .gitCommit(projectId, selectedId, rootId)
        .then((value) => {
          if (active) setDetail(value);
        })
        .catch((err) => {
          if (!active) return;
          if (selectedId === restoredIdRef.current) {
            restoredIdRef.current = null;
            const newest = newestIdRef.current;
            if (newest && newest !== selectedId) {
              autoSelectedRef.current = true;
              if (projectId) rememberOpenedCommit(projectId, rootId, newest);
              setSelectedId(newest);
              return;
            }
            if (!newest) {
              pendingNewestRef.current = true;
              setSelectedId(null);
              return;
            }
          }
          setDetailError(String(err.message ?? err));
        });
    return () => {
      active = false;
    };
  }, [projectId, rootId, selectedId, detailRetry]);
  useSyncExternalStore(subscribeDetail, noSnapshot, noSnapshot);
  const currentHeads = useMemo(
    () =>
      new Set(
        workspace.worktrees
          .filter((item) => item.primary)
          .map((item) => item.head),
      ),
    [workspace.worktrees],
  );
  const dirtyHeads = useMemo(
    () =>
      new Set(
        workspace.worktrees
          .filter((item) => item.dirty)
          .map((item) => item.head),
      ),
    [workspace.worktrees],
  );
  
  const deferredQuery = useDeferredValue(query);
  const filteredCommits = useMemo(
    () =>
      commits.filter((commit) =>
        `${commit.subject} ${commit.author} ${commit.id} ${commit.refs.join(" ")}`
          .toLowerCase()
          .includes(deferredQuery.trim().toLowerCase()),
      ),
    [commits, deferredQuery],
  );
  filteredCommitsRef.current = filteredCommits;
  const topology = useMemo(() => {
    if (!deferredQuery.trim()) return buildTopology(filteredCommits);
    const visible = new Set(filteredCommits.map((commit) => commit.id));
    return buildTopology(
      filteredCommits.map((commit) => ({
        ...commit,
        parents: commit.parents.filter((parent) => visible.has(parent)),
      })),
    );
  }, [filteredCommits, deferredQuery]);
  const railWidth = useMemo(() => railWidthFor(topology), [topology]);
  const selected = commits.find((commit) => commit.id === selectedId) ?? (detail?.id === selectedId ? detail : undefined);
  const graphHeight = filteredCommits.length * ROW_HEIGHT;

  const hasFilter = Boolean(query.trim());
  const openSessions = projectId
    ? (commit: { id: string }) => {
        setCommitSessionTarget({
          id: commit.id,
          sessions: commitSessions[commit.id] ?? NO_SESSIONS,
        });
      }
    : undefined;
  const resetFilters = () => {
    setQuery("");
    searchRef.current?.focus();
  };
  const renderedRefs = (refs: string[], commit: { id: string }, expanded = false) => (
    <GitHistoryRefs
      refs={refs}
      expanded={expanded}
      accent={laneColor(
        topology[
          filteredCommits.findIndex((item) => item.id === commit.id)
        ]?.nodeLane ?? 0,
      )}
      sessions={commitSessions[commit.id] ?? NO_SESSIONS}
      onAction={setAction}
      onOpenSessions={openSessions ? () => openSessions(commit) : undefined}
    />
  );

  return (
    <div
      ref={bindHistoryKeys}
      className="history-tree flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <div
        className={`git-history-layout git-history-layout--stage min-h-0 flex-1 ${selected ? "has-inspector" : ""}`}
        data-resizing={historyPane.resizing ? "true" : undefined}
        style={
          {
            "--git-history-pane": `${historyPane.width}px`,
            "--git-inspector-min": `${MAIN_CONTENT_MIN}px`,
          } as CSSProperties
        }
      >
        <section
          className="git-history-island flex min-h-0 min-w-0 flex-col overflow-hidden"
          aria-label="提交历史工作区"
        >
          <header className="history-tree-toolbar">
            <div className="history-tree-search">
              <input
                ref={searchRef}
                value={query}
                onChange={(event) => {
                  setQuery(event.target.value);
                  if (viewportRef.current) viewportRef.current.scrollTop = 0;
                }}
                placeholder="搜索提交、作者、sha"
                aria-label="搜索提交、作者、sha"
                aria-describedby="history-search-scope"
              />
              {query ? (
                <button
                  type="button"
                  className="git-control history-tree-search-clear"
                  aria-label="清除搜索"
                  onClick={() => {
                    setQuery("");
                    searchRef.current?.focus();
                  }}
                >
                  <X size={12} />
                </button>
              ) : null}
            </div>
            <div className="history-tree-scope">
              {projectId ? (
                <>
                  <label className="sr-only" htmlFor="git-history-scope">
                    历史范围
                  </label>
                  <select
                    id="git-history-scope"
                    className="git-history-scope"
                    value={scope}
                    onChange={(event) => setScope(event.target.value)}
                    title="按分支查看历史"
                  >
                    <option value="">全部分支</option>
                    {scope &&
                      !workspace.branches.some(
                        (branch) => branch.name === scope,
                      ) && <option value={scope}>{scope}</option>}
                    {workspace.branches.map((branch) => (
                      <option key={branch.name} value={branch.name}>
                        {branch.name}
                        {branch.checkedOutPath === workspace.defaultPath
                          ? " · 当前"
                          : ""}
                      </option>
                    ))}
                  </select>
                </>
              ) : (
                <span
                  className="history-tree-scope-label"
                  title={
                    actionResult?.branch ?? activeWorktree?.branch ?? undefined
                  }
                >
                  {actionResult?.branch ?? activeWorktree?.branch ?? "提交历史"}
                </span>
              )}
              {activeWorktree?.dirty ? (
                <span
                  className="git-dirty-label"
                  title={
                    activeWorktree.branch
                      ? `${activeWorktree.branch} 有未提交更改`
                      : undefined
                  }
                >
                  未提交
                </span>
              ) : null}
              {loading && !commits.length ? (
                <span role="status">正在读取历史…</span>
              ) : null}
            </div>
          </header>
          {actionResult?.operation && (
            <GitOperationPanel
              operation={actionResult.operation}
              conflicts={actionResult.conflicts}
              output={actionResult.output}
              onOpenConflict={(path) => void openConflict(path)}
              onContinue={() => setAction({ action: "continue" })}
              onAbort={() => setAction({ action: "abort" })}
            />
          )}
          {actionResult && !actionResult.operation && actionResult.output && (
            <div
              role="status"
              className="git-operation-banner"
            >
              <pre className="max-h-24 overflow-auto whitespace-pre-wrap">
                {actionResult.output}
              </pre>
            </div>
          )}
          {conflictError && (
            <p role="alert" className="history-tree-conflict">
              {conflictError}{" "}
              <button type="button" className="git-control" onClick={refreshState}>
                刷新操作状态
              </button>
            </p>
          )}
          <div
            ref={viewportRef}
            className="history-tree-viewport min-h-0 flex-1 overflow-auto overscroll-contain"
            onScroll={(event) => {
              const el = event.currentTarget;
              if (
                !hasFilter &&
                !error &&
                nextOffset !== null &&
                el.scrollTop + el.clientHeight >= el.scrollHeight - 120
              )
                void loadPage(nextOffset);
            }}
          >
            <div
              className="history-tree-table-wrap"
              style={
                {
                  "--history-rail-width": `${railWidth}px`,
                  "--history-row-height": `${ROW_HEIGHT}px`,
                } as CSSProperties
              }
            >
              {filteredCommits.length > 0 && (
                <svg
                  className="history-tree-rail"
                  width={railWidth}
                  height={graphHeight}
                  viewBox={`0 0 ${railWidth} ${graphHeight}`}
                  aria-hidden="true"
                  preserveAspectRatio="xMinYMin meet"
                >
                  {topology.flatMap((row, index) =>
                    row.connections
                      .filter(
                        (connection) =>
                          connection.from < MAX_VISIBLE_LANES ||
                          connection.to < MAX_VISIBLE_LANES,
                      )
                      .map((connection, connectionIndex) => (
                        <path
                          key={`${filteredCommits[index]?.id ?? index}-${connectionIndex}`}
                          d={topologyPath(connection.from, connection.to, index)}
                          className={connection.merge ? "is-merge" : undefined}
                          data-lane={connection.merge ? connection.to : connection.from}
                          style={{ stroke: connectionColor(connection) }}
                        />
                      )),
                  )}
                  {filteredCommits.map((commit, index) => {
                    const nodeLane = topology[index]?.nodeLane ?? 0;
                    if (nodeLane >= MAX_VISIBLE_LANES) return null;
                    const color = laneColor(nodeLane);
                    const isMerge = commit.parents.length > 1;
                    const isCurrent = currentHeads.has(commit.id);
                    return (
                      <circle
                        key={commit.id}
                        cx={laneX(nodeLane)}
                        cy={nodeY(index)}
                        r={isMerge ? MERGE_RADIUS : NODE_RADIUS}
                        className={
                          isCurrent ? "is-current" : isMerge ? "is-merge" : undefined
                        }
                        data-lane={nodeLane}
                        style={{
                          fill: isMerge
                            ? "var(--git-rail-bg, var(--ui-panel))"
                            : color,
                          stroke: color,
                        }}
                      />
                    );
                  })}
                  {topology.map(
                    (row, index) =>
                      (row.nodeLane >= MAX_VISIBLE_LANES ||
                        row.connections.some(
                          (connection) =>
                            connection.from >= MAX_VISIBLE_LANES ||
                            connection.to >= MAX_VISIBLE_LANES,
                        )) && (
                        <text
                          key={`overflow-${filteredCommits[index]?.id ?? index}`}
                          className="history-tree-omission"
                          x={railWidth - 8}
                          y={nodeY(index)}
                          textAnchor="middle"
                          dominantBaseline="central"
                        >
                          …
                        </text>
                      ),
                  )}
                </svg>
              )}
              {topology.some(
                (row) =>
                  row.nodeLane >= MAX_VISIBLE_LANES ||
                  row.connections.some(
                    (connection) =>
                      connection.from >= MAX_VISIBLE_LANES ||
                      connection.to >= MAX_VISIBLE_LANES,
                  ),
              ) ? (
                <span className="sr-only">
                  分支图最多显示 {MAX_VISIBLE_LANES} 条轨道，超出部分已省略，提交列表保留完整。
                </span>
              ) : null}
              <table
                aria-label="Git 提交历史"
                className="history-tree-content w-full table-fixed border-collapse text-left"
              >
                <thead className="history-tree-head-hidden">
                  <tr>
                    <th scope="col">提交标题</th>
                    <th scope="col">
                      <span className="sr-only">操作</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {filteredCommits.map((commit, index) => {
                    const isCurrent = currentHeads.has(commit.id);
                    const isDirty = dirtyHeads.has(commit.id);
                    const rawRef = commit.refs[0];
                    const refLabel = rawRef ? gitRefLabel(rawRef) : "";
                    const refKind = rawRef ? classifyGitRef(rawRef) : "local";
                    const color = laneColor(topology[index]?.nodeLane ?? 0);
                    const chipVars = gitRefChipVars(color);
                    return (
                      <HistoryContextTarget
                        key={commit.id}
                        row
                        target={commit.id}
                        selected={selectedId === commit.id}
                        onSelect={() => openCommit(commit.id)}
                        onAction={setAction}
                      >
                        <td>
                          <button
                            type="button"
                            className="git-control history-table-title-button"
                            title={commit.subject || "无提交说明"}
                            aria-label={commit.subject || "无提交说明"}
                            onClick={() => openCommit(commit.id)}
                          >
                            <span className="history-row-stack">
                              <span className="history-row-primary">
                                <strong className="history-row-subject">
                                  {commit.subject || "无提交说明"}
                                </strong>
                                {refLabel ? (
                                  <span
                                    className={`history-row-ref git-ref-chip is-${refKind}`}
                                    style={chipVars}
                                  >
                                    {refLabel}
                                  </span>
                                ) : null}
                                {isCurrent ? (
                                  <span
                                    className="git-head-label git-ref-chip is-head"
                                    style={chipVars}
                                  >
                                    HEAD
                                  </span>
                                ) : null}
                              </span>
                              <span className="history-row-meta">
                                <span className="history-row-who">{commit.author}</span>
                                <span>{relativeTime(commit.authoredAt)}</span>
                                <code className="history-row-sha" title={commit.id}>
                                  {commit.id.slice(0, 8)}
                                </code>
                                {isDirty ? (
                                  <span className="git-dirty-label" aria-label="有未提交更改">
                                    未提交
                                  </span>
                                ) : null}
                              </span>
                            </span>
                          </button>
                        </td>
                        <td>
                          <HistoryContextTarget
                            target={commit.id}
                            label={`提交操作：${commit.subject || commit.id}`}
                            onSelect={() => openCommit(commit.id)}
                            onAction={setAction}
                            onCommit={
                              projectId ? () => setSyncMode("commit") : undefined
                            }
                            onPush={
                              projectId ? () => setSyncMode("push") : undefined
                            }
                            commitReady={commitReady}
                            pushReady={pushReady}
                          >
                            <MoreHorizontal size={14} aria-hidden="true" />
                          </HistoryContextTarget>
                        </td>
                      </HistoryContextTarget>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {!filteredCommits.length && (
              <div className="history-tree-empty flex min-h-64 flex-col items-center justify-center gap-3 px-6 text-center text-[var(--ui-subtle)]">
                {loading ? (
                  <LoadingIcon size={24} aria-hidden="true" />
                ) : (
                  <GitCommitHorizontal
                    size={28}
                    strokeWidth={1.3}
                    aria-hidden="true"
                  />
                )}
                <strong className="text-sm font-medium text-[var(--ui-text)]">
                  {loading
                    ? "正在加载提交历史…"
                    : error
                      ? "暂时无法读取历史"
                      : hasFilter
                        ? "没有匹配的提交"
                        : "还没有提交记录"}
                </strong>
                <span className="text-xs">
                  {hasFilter
                    ? "搜索作用于已加载的提交。"
                    : loading
                      ? "正在整理分支与提交关系"
                      : "提交记录会在这里按历史顺序显示。"}
                </span>
                {hasFilter && (
                  <Button
                    className="git-control"
                    variant="outline"
                    size="sm"
                    onClick={resetFilters}
                  >
                    清除筛选
                  </Button>
                )}
              </div>
            )}
          </div>
          {error && (
            <div
              role="alert"
              className="flex items-center justify-between gap-3 border-t border-[var(--ui-line)] px-5 py-3 text-xs"
            >
              <span>{error}</span>
              <Button
                className="git-control"
                size="sm"
                onClick={() => void loadPage(0, true)}
              >
                刷新历史
              </Button>
            </div>
          )}
          <footer className="history-tree-footer">
            <span id="history-search-scope" className={hasFilter ? undefined : "sr-only"}>
              {hasFilter ? "正在筛选已加载的提交" : "点击查看详情 · 右键更多操作"}
            </span>
            {projectId && associations ? (
              <GitEpicPanel
                projectId={projectId}
                rootId={rootId}
                data={associations}
                onRefresh={refreshAssociations}
              />
            ) : null}
            {projectId && nextOffset !== null ? (
              <button
                type="button"
                className="git-control history-tree-more"
                disabled={loading}
                onClick={() => void loadPage(nextOffset)}
              >
                {loading ? "加载中…" : error ? "重试" : "加载更多提交"}
              </button>
            ) : null}
          </footer>
          <div
            className="git-history-resizer"
            onPointerDown={historyPane.startResize}
            onKeyDown={historyPane.resizeWithKeyboard}
            tabIndex={0}
            role="separator"
            aria-orientation="vertical"
            aria-label="调整历史栏宽度"
            aria-valuemin={HISTORY_PANE_MIN}
            aria-valuemax={HISTORY_PANE_MAX}
            aria-valuenow={Math.round(historyPane.width)}
          />
        </section>
        {selected ? (
          <GitCommitInspector
            commit={selected}
            detail={detail?.id === selected.id ? detail : null}
            error={detailError}
            loading={Boolean(projectId && !detail && !detailError)}
            refs={renderedRefs(selected.refs, selected)}
            onClose={closeCommit}
            onRetry={() => setDetailRetry((value) => value + 1)}
            onOpenCommit={(id) => openCommit(id)}
          />
        ) : (
          <section className="git-commit-stage git-commit-stage--empty" aria-label="未选择提交">
            <p>选择一个提交查看补丁</p>
          </section>
        )}
      </div>
      {associationError && (
        <p role="alert">
          {associationError}{" "}
          <button
            onClick={() => {
              requestedCommitSessions.current.clear();
              syncCommitSessions(commits);
              refreshAssociations();
            }}
          >
            重试会话索引
          </button>
        </p>
      )}
      {projectId && action && (
        <GitHistoryActionDialog
          projectId={projectId}
          rootId={rootId}
          head={actionHead}
          worktree={workspace.defaultPath}
          selection={action}
          onClose={() => setAction(null)}
          onDone={(result) => {
            setActionResult(result);
            refreshAssociations();
            void loadPage(0, true);
          }}
        />
      )}
      {projectId && syncMode === "commit" && (
        <GitCommitDialog
          projectId={projectId}
          rootId={rootId}
          onClose={() => setSyncMode(null)}
          onCommitted={(result) => {
            
            setActionResult({
              head: result.head,
              branch: result.branch,
              operation: null,
              conflicts: [],
              output: result.output,
            });
            refreshAssociations();
            void loadPage(0, true);
            refreshPending();
            onRefreshWorkspace?.();
          }}
        />
      )}
      {projectId && syncMode === "push" && (
        <GitPushDialog
          projectId={projectId}
          rootId={rootId}
          onClose={() => setSyncMode(null)}
          onPushed={() => {
            void loadPage(0, true);
            refreshPending();
            onRefreshWorkspace?.();
          }}
        />
      )}
      {projectId && commitSessionTarget && (
        <GitCommitSessionsDialog
          projectId={projectId}
          commitId={commitSessionTarget.id}
          sessions={commitSessionTarget.sessions}
          onClose={() => setCommitSessionTarget(null)}
        />
      )}
      {projectId && conflictFile && (
        <MergeFileViewer
          key={conflictFile.id}
          file={conflictFile}
          readSlice={(side, byteOffset, maxBytes, expectedRevision, signal) => projectApi.gitConflictSlice(projectId, conflictFile.path, { side, byteOffset, maxBytes, expectedRevision }, rootId, signal)}
          onClose={() => {
            setConflictFile(null);
            refreshState();
          }}
          onSave={async (input) => {
            const saved = await projectApi.saveGitConflict(
              projectId,
              conflictFile.path,
              input,
              rootId,
            );
            setConflictFile(saved);
            refreshState();
          }}
        />
      )}
    </div>
  );
}
