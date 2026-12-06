import { useCallback, useRef, useState, useSyncExternalStore } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { useSessionList } from "./useSessionList";
import { SessionToolbarContent } from "./SessionToolbarPortal";
import { SessionSidebarActions } from "./SessionSidebarActions";
import { SessionListHeader } from "./SessionListHeader";
import { SessionTimeGroups } from "./SessionTimeGroups";
import { SessionActionsDialog, type SessionActionRequest } from "./SessionActionsDialog";
import { SessionArchiveDialog } from "./SessionArchiveDialog";
import { WorkspaceDirectoryTree } from "./WorkspaceDirectoryTree";
import "./workspaceDirectoryTree.css";
import { useLocale } from "../../shared/hooks/useLocale";
import { useSessionArchive } from "./useSessionArchive";
import type { SessionListView } from "./sessionBuckets";
import { sessionsPath, workflowSessionsPath } from "./sessionRoutes";
import {
  clearSessionLastVisit,
  loadSessionLastVisit,
} from "./sessionLastVisit";

const noop = () => {};
const zeroSnapshot = () => 0;

interface Props {
  listView?: SessionListView;
  projectId: string;
  onCollapsePanel?: () => void;
  onTogglePanel?: () => void;
  collapsed?: boolean;
  toolbarVisible?: boolean;
  sidebarView?: "sessions" | "workspace";
  onSidebarViewChange?: (view: "sessions" | "workspace") => void;
  hideHeaderActions?: boolean;
}

export function SessionListPanel({
  listView = "sessions",
  projectId,
  onCollapsePanel,
  onTogglePanel,
  collapsed = false,
  toolbarVisible = true,
  sidebarView = "sessions",
  onSidebarViewChange,
  hideHeaderActions = false,
}: Props) {
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const list = useSessionList(locale, listView, projectId);
  const { ensureLoaded } = list;
  const archive = useSessionArchive({
    listView,
    onArchived: () => void list.refresh(),
  });
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [actionRequest, setActionRequest] = useState<SessionActionRequest | null>(null);
  
  
  const lastProjectId = useRef(projectId);
  if (lastProjectId.current !== projectId) {
    lastProjectId.current = projectId;
    setActionRequest(null);
    setArchiveOpen(false);
  }
  
  
  
  const requestList = useCallback(() => {
    if (!projectId || !list.isProjectReady) return noop;
    void ensureLoaded();
    return noop;
  }, [ensureLoaded, list.isProjectReady, projectId]);
  useSyncExternalStore(requestList, zeroSnapshot, zeroSnapshot);

  const handleNewSession = () => {
    list.openNewDraft();
  };

  
  const handleArchiveInactive = () => setArchiveOpen(true);

  
  const handleSessionsArchived = (archivedIds: string[]) => {
    if (!archivedIds.length) return;
    const last = loadSessionLastVisit(projectId);
    if (last?.kind === "session" && archivedIds.includes(last.sessionId)) {
      clearSessionLastVisit(projectId);
    }
    const selected = searchParams.get("session");
    if (selected && archivedIds.includes(selected)) {
      navigate(listView === "workflow" ? workflowSessionsPath(projectId) : sessionsPath(projectId));
    }
    void list.refresh();
  };

  const toolbarNewSession = () => list.openNewDraft();

  return (
    <div className="session-list-panel flex h-full min-h-0 flex-col">
      {toolbarVisible ? (
        <SessionToolbarContent>
          <SessionSidebarActions
            collapsed={collapsed}
            onTogglePanel={onTogglePanel ?? onCollapsePanel}
            sidebarView={sidebarView}
            onSidebarViewChange={onSidebarViewChange}
            onNewSession={listView === "sessions" ? toolbarNewSession : undefined}
            onClearInactive={handleArchiveInactive}
          />
        </SessionToolbarContent>
      ) : null}
      <div className="session-list-card session-list-card--sessions flex min-h-0 flex-1 flex-col overflow-hidden">
        {sidebarView === "workspace" ? (
          <WorkspaceDirectoryTree projectId={projectId} />
        ) : (
          <>
            <SessionListHeader
              listView={listView}
              workflowCount={list.viewCounts.workflow}
              hasMoreSessions={list.hasMore}
              searchQuery={list.searchQuery}
              onSearchChange={list.setSearchQuery}
              onClearInactive={handleArchiveInactive}
              onNewSession={handleNewSession}
              onOpenWorkflows={() => navigate(workflowSessionsPath(projectId))}
              onBackToSessions={() => navigate(sessionsPath(projectId))}
              onCollapsePanel={onCollapsePanel}
              hideHeaderActions={hideHeaderActions}
            />
            <div className="session-list-session-area min-h-0">
              <SessionTimeGroups
                key={`${projectId}:${listView}:${list.groupMode}:${list.searchQuery}`}
                groups={list.groups}
                isLoading={list.isLoading}
                error={list.error}
                onRetry={() => void list.refresh()}
                selectedId={list.selectedId}
                isLoadingMore={list.isLoadingMore}
                hasMore={list.hasMore}
                hideGroupHeaders={listView === "sessions" ? false : !list.hasPinned}
                onTogglePin={list.togglePin}
                emptyLabel={list.searchQuery.trim()
                  ? list.searchPending > 0
                    ? locale === "zh" ? "正在索引会话内容…" : "Indexing conversations…"
                    : locale === "zh" ? "当前工作区没有匹配的会话" : "No matching sessions in this workspace"
                  : listView === "workflow" ? t("sessionWorkflowEmpty") : t("sessionListEmpty")}
                onSelect={list.select}
                onToggleGroup={list.toggleGroup}
                onToggleExpand={list.toggleExpand}
                onLoadMore={list.loadMore}
                onDelete={(id) => void archive({ id, projectId })}
                onSessionAction={(kind, session) => setActionRequest({ kind, session })}
              />
            </div>
          </>
        )}
      </div>
      {actionRequest ? <SessionActionsDialog key={`${actionRequest.session.id}:${actionRequest.kind}`} request={actionRequest}
        onClose={() => setActionRequest(null)} onComplete={() => { void list.refresh(); }} /> : null}
      <SessionArchiveDialog
        open={archiveOpen}
        projectId={projectId}
        onClose={() => setArchiveOpen(false)}
        onArchived={handleSessionsArchived}
      />
    </div>
  );
}
