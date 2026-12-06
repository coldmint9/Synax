import {
  useCallback,
  useId,
  useRef,
  useState,
  type CSSProperties,
  type MouseEvent,
} from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { motion } from "motion/react";
import {
  spring,
  useShouldReduceMotion,
  useTempoTransition,
} from "../../shared/design/animateMotion";
import {
  ChevronsDownUp,
  ChevronsUpDown,
  Ellipsis,
  Plus,
  Settings2,
  SquarePen,
} from "lucide-react";
import { Menu, MenuAction, MenuButton, MenuItems } from "@/shared/ui/ui/Menu";
import { Folder, FolderOpen } from "@/shared/ui/icons";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { useLocale } from "../../shared/hooks/useLocale";
import {
  clearRenderedSessionRows,
  reportRenderedSessionRows,
  useRenderedSessionRows,
} from "../../features/agent-workspace/renderedSessionRows";
import { useShellStore } from "../../shared/state/shellStore";
import type { ProjectSummary } from "../../shared/state/shellStore";
import { WorkspaceRemoveDialog } from "../../features/workspace/WorkspaceRemoveDialog";
import { WorkspaceRenameDialog } from "../../features/workspace/WorkspaceRenameDialog";
import { useWorkspaceCopy } from "../../features/workspace/workspaceCopy";
import { resolveStartupWorkspaceId } from "../../features/workspace/lastOpenedWorkspace";
import {
  useSessionList,
  type SessionTreeNode,
} from "../../features/agent-workspace/useSessionList";
import { PinnedSessionSection } from "../../features/agent-workspace/PinnedSessionSection";
import { useFlowEntryEnabled } from "../../features/flow/flow-entry";
import { useFlowListSync } from "../../features/flow/data/flow-list-sync";
import { useFlowStore } from "../../features/flow/data/flow-store";
import { WorkbenchFlowDirectory } from "../../features/flow/ui/WorkbenchFlowDirectory";
import { RAIL_LEVEL_STORAGE_KEYS, WorkbenchRailLevel } from "../../features/agent-workspace/WorkbenchRailLevel";
import { preserveWorkbenchView } from "../../features/agent-workspace/workbenchMainView";
import {
  SessionActionsDialog,
  type SessionAction,
  type SessionActionRequest,
} from "../../features/agent-workspace/SessionActionsDialog";
import {
  useSessionArchive,
  type SessionArchiveTarget,
} from "../../features/agent-workspace/useSessionArchive";
import {
  SessionTimeGroups,
  type SessionListVirtualMetrics,
} from "../../features/agent-workspace/SessionTimeGroups";
import { SessionSidebarActions } from "../../features/agent-workspace/SessionSidebarActions";
import { WorkspaceDirectoryTree } from "../../features/agent-workspace/WorkspaceDirectoryTree";
import "../../features/agent-workspace/workspaceDirectoryTree.css";
import { useSidebarView } from "../../features/agent-workspace/sidebarView";
import { SessionToolbarContent } from "../../features/agent-workspace/SessionToolbarPortal";
import { SessionListViewToggles } from "../../features/agent-workspace/SessionListViewToggles";
import { SessionArchiveDialog } from "../../features/agent-workspace/SessionArchiveDialog";
import {
  newSessionPath,
  sessionPath,
  workflowSessionPath,
} from "../../features/agent-workspace/sessionRoutes";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type { SessionListView } from "../../features/agent-workspace/sessionBuckets";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { forgetSessionsFromLists } from "../../features/agent-workspace/state/sessionListCache";
import { useResizablePanel } from "../../features/agent-workspace/useResizablePanel";
import { useMediaQuery } from "../../shared/hooks/useMediaQuery";

interface WorkbenchSidebarProps {
  
  collapsed: boolean;
  onToggleCollapsed: () => void;
  
  currentProjectId: string;
  projects: ProjectSummary[];
  onCreateProject: () => void;
  onRemoveProject: (projectId: string) => Promise<void>;
}

const OPEN_WORKSPACES_STORAGE_KEY = "synax-workspace-open";

const RAIL_WIDTH_DEFAULT = 302;

const RAIL_WIDTH_NARROW = 269;

const RAIL_ICON_WIDTH = 58;
const RAIL_WIDTH_MIN = 220;
const RAIL_WIDTH_MAX = 420;
const RAIL_WIDTH_STORAGE_KEY = "synax-workspace-rail-width";







const RAIL_SESSION_WINDOW: SessionListVirtualMetrics = {
  rowHeight: 34,
  previewRowHeight: 49,
  headerHeight: 20,
  headerSeparation: 16,
  maxHeight: 360,
};

const INSTANT = { duration: 0 } as const;

function readOpenWorkspaces(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(OPEN_WORKSPACES_STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return new Set(
      Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === "string")
        : [],
    );
  } catch {
    return new Set();
  }
}

function persistOpenWorkspaces(open: Set<string>): void {
  try {
    window.localStorage.setItem(
      OPEN_WORKSPACES_STORAGE_KEY,
      JSON.stringify([...open]),
    );
  } catch {
  }
}







function useOpenWorkspaces(currentProjectId: string) {
  const [state, setState] = useState(() => ({
    
    source: null as string | null,
    open: readOpenWorkspaces(),
  }));

  
  
  
  if (state.source !== currentProjectId) {
    const open =
      currentProjectId && !state.open.has(currentProjectId)
        ? new Set(state.open).add(currentProjectId)
        : state.open;
    setState({ source: currentProjectId, open });
  }

  const setOpen = useCallback((next: Set<string>) => {
    setState((previous) =>
      previous.open === next ? previous : { ...previous, open: next },
    );
  }, []);

  const toggle = useCallback(
    (projectId: string) => {
      const next = new Set(state.open);
      if (next.has(projectId)) next.delete(projectId);
      else next.add(projectId);
      setOpen(next);
    },
    [state.open, setOpen],
  );

  return { open: state.open, setOpen, toggle };
}

function WorkspaceSessionBranch({
  projectId,
  projectName,
  listView,
  onSessionAction,
  onArchive,
}: {
  projectId: string;
  projectName: string;
  listView: SessionListView;
  
  onSessionAction: (kind: SessionAction, session: AgentSession) => void;
  
  onArchive: (target: SessionArchiveTarget) => void;
}) {
  const { locale } = useLocale();
  
  const list = useSessionList(locale, listView, projectId, {
    pinnedGroup: false,
  });
  const { ensureLoaded } = list;
  
  const clusterByIntent = useShellStore(
    (state) => state.preferences.sessionListClusterByIntent,
  );
  const showGroupHeaders = listView === "sessions" && clusterByIntent;
  const reportKey = `rail:branch:${projectId}`;
  const reportRenderedRows = useCallback((nodes: SessionTreeNode[]) => {
    
    reportRenderedSessionRows(
      reportKey,
      nodes.map((node) => node.session.id),
    );
  }, [reportKey]);

  
  
  
  
  const ensureLoadedRef = useRef(ensureLoaded);
  ensureLoadedRef.current = ensureLoaded;
  const attachBranch = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return undefined;
      void ensureLoadedRef.current();
      return () => {
        clearRenderedSessionRows(reportKey);
      };
    },
    [reportKey],
  );

  return (
    <div
      ref={attachBranch}
      className="workspace-sidebar__sessions"
      aria-label={locale === "zh" ? "会话" : "Sessions"}
    >
      <SessionTimeGroups
        groups={list.groups}
        selectedId={list.selectedId}
        isLoading={list.isLoading}
        error={list.error}
        onRetry={() => void list.refresh()}
        isLoadingMore={list.isLoadingMore}
        hasMore={list.hasMore}
        hideGroupHeaders={!showGroupHeaders}
        emptyLabel={locale === "zh" ? "暂无会话" : "No sessions yet"}
        onSelect={list.select}
        onToggleGroup={list.toggleGroup}
        onToggleExpand={list.toggleExpand}
        onLoadMore={list.loadMore}
        onDelete={(id) => onArchive({ id, projectId })}
        onTogglePin={list.togglePin}
        onSessionAction={onSessionAction}
        onRenderedRows={reportRenderedRows}
        virtualize={RAIL_SESSION_WINDOW}
        label={projectName}
      />
    </div>
  );
}

function WorkspaceNode({
  project,
  open,
  listView,
  onToggle,
  onNewSession,
  onManage,
  onRename,
  onRemove,
  onSessionAction,
  onArchive,
  copy,
}: {
  project: ProjectSummary;
  open: boolean;
  listView: SessionListView;
  onToggle: () => void;
  onNewSession: () => void;
  onManage: () => void;
  onRename: () => void;
  onRemove: (event: MouseEvent) => void;
  onSessionAction: (kind: SessionAction, session: AgentSession) => void;
  onArchive: (target: SessionArchiveTarget) => void;
  copy: ReturnType<typeof useWorkspaceCopy>;
}) {
  const { t } = useLocale();
  const WorkspaceFolder = open ? FolderOpen : Folder;
  const sessionsId = useId();
  const newSessionLabel = t("sessionNew");
  const reduceMotion = useShouldReduceMotion();
  const branchSpring = useTempoTransition(spring.height);
  const branchTransition = reduceMotion ? INSTANT : branchSpring;

  return (
    <div className="workspace-sidebar__project-node">
      <div role="listitem" className="workspace-sidebar__row" data-open={open || undefined}>
        <button
          type="button"
          className="workspace-sidebar__workspace-button"
          aria-expanded={open}
          aria-controls={open ? sessionsId : undefined}
          title={project.name}
          onClick={onToggle}
        >
          <WorkspaceFolder className="workspace-sidebar__workspace-icon" size={16} aria-hidden="true" animateOnHover={false} />
          <span className="workspace-sidebar__workspace-name" title={project.name}>
            {project.name}
          </span>
        </button>
        <span className="workspace-sidebar__row-actions">
          <Tooltip content={newSessionLabel}>
            <button
              type="button"
              className="workspace-sidebar__new"
              aria-label={`${newSessionLabel}: ${project.name}`}
              onClick={onNewSession}
            >
              <SquarePen size={14} aria-hidden="true" />
            </button>
          </Tooltip>
          <Menu>
            <MenuButton className="workspace-sidebar__more" aria-label={`${copy.workspaceMore}: ${project.name}`}>
              <Ellipsis size={15} aria-hidden="true" />
            </MenuButton>
            <MenuItems modal={false}>
              <MenuAction onClick={onManage}>
                <Settings2 size={14} aria-hidden="true" />{copy.manageWorkspace}
              </MenuAction>
              <MenuAction onClick={onRename}>
                <Settings2 size={14} aria-hidden="true" />{copy.renameWorkspace}
              </MenuAction>
              <MenuAction danger onClick={onRemove}>
                <Ellipsis size={14} aria-hidden="true" />{t("appRemoveProject")}
              </MenuAction>
            </MenuItems>
          </Menu>
        </span>
      </div>
      {open ? (
        <motion.div
          key="branch"
          id={sessionsId}
          className="workspace-sidebar__branch"
          initial={{ height: 0, opacity: 0 }}
          animate={{ height: "auto", opacity: 1 }}
          transition={branchTransition}
        >
          <WorkspaceSessionBranch
            projectId={project.id}
            projectName={project.name}
            listView={listView}
            onSessionAction={onSessionAction}
            onArchive={onArchive}
          />
        </motion.div>
      ) : null}
    </div>
  );
}

export function WorkbenchSidebar({
  collapsed,
  onToggleCollapsed,
  currentProjectId,
  projects,
  onCreateProject,
  onRemoveProject,
}: WorkbenchSidebarProps) {
  const { locale, t } = useLocale();
  const copy = useWorkspaceCopy();
  const location = useLocation();
  const navigate = useNavigate();
  const sessionListView: SessionListView = location.pathname.includes("/sessions/workflows") ? "workflow" : "sessions";
  const [deleteTarget, setDeleteTarget] = useState<ProjectSummary | null>(null);
  const [renameTarget, setRenameTarget] = useState<ProjectSummary | null>(null);
  const [archiveOpen, setArchiveOpen] = useState(false);
  const [sidebarView, setSidebarView] = useSidebarView();
  
  const showDirectoryTree = sidebarView === "workspace" && !!currentProjectId;
  
  const treeProject = projects.find((project) => project.id === currentProjectId);
  const manageWorkspace = (projectId: string) =>
    navigate(`/workspaces/${encodeURIComponent(projectId)}/manage`, {
      state: { workspaceReturnTo: location.pathname + location.search },
    });
  const { open, setOpen, toggle } = useOpenWorkspaces(currentProjectId);
  
  
  const persistOpen = useCallback(() => {
    persistOpenWorkspaces(open);
  }, [open]);
  const reduceMotion = useShouldReduceMotion();
  const railSpring = useTempoTransition(spring.height);
  
  
  
  const iconRail = useMediaQuery("(max-width: 720px)");
  const narrowRail = useMediaQuery("(max-width: 960px)");
  const asideRef = useRef<HTMLElement | null>(null);
  const resolveRailPanel = useCallback(() => asideRef.current, []);
  const rail = useResizablePanel(
    "left",
    narrowRail ? RAIL_WIDTH_NARROW : RAIL_WIDTH_DEFAULT,
    RAIL_WIDTH_MIN,
    RAIL_WIDTH_MAX,
    RAIL_WIDTH_STORAGE_KEY,
    resolveRailPanel,
  );
  const railWidth = iconRail ? RAIL_ICON_WIDTH : rail.width;
  const attachAside = useCallback((node: HTMLElement | null) => {
    asideRef.current = node;
  }, []);

  const allOpen =
    projects.length > 0 && projects.every((project) => open.has(project.id));
  const toggleAll = () => {
    setOpen(
      allOpen ? new Set<string>() : new Set(projects.map((project) => project.id)),
    );
  };
  const toggleAllLabel = allOpen ? copy.collapseAllWorkspaces : copy.expandAllWorkspaces;

  const openNewSession = (projectId: string) => {
    setOpen(open.has(projectId) ? open : new Set(open).add(projectId));
    navigate(newSessionPath(projectId));
  };

  
  const newChatProjectId =
    currentProjectId && projects.some((project) => project.id === currentProjectId)
      ? currentProjectId
      : resolveStartupWorkspaceId(projects);

  const removeRequest = (event: MouseEvent, project: ProjectSummary) => {
    event.stopPropagation();
    setDeleteTarget(project);
  };

  
  const openSeatSession = useCallback(
    (session: AgentSession) => {
      useAgentSessionStore.getState().markSessionRead(session.id);
      const href =
        sessionListView === "workflow"
          ? workflowSessionPath(session.projectId, session.id)
          : sessionPath(session.projectId, session.id);
      navigate(preserveWorkbenchView(href, location.search));
    },
    [location.search, navigate, sessionListView],
  );
  const selectedSessionId = new URLSearchParams(location.search).get("session");
  
  
  
  const paintedRows = useRenderedSessionRows();
  const branchOwnsSelection =
    !!selectedSessionId &&
    !!currentProjectId &&
    open.has(currentProjectId) &&
    (paintedRows.reports === 0 || paintedRows.ids.has(selectedSessionId));
  const seatSelectedSessionId = branchOwnsSelection ? null : selectedSessionId;
  
  const [actionRequest, setActionRequest] = useState<SessionActionRequest | null>(null);
  const archiveSession = useSessionArchive({ listView: sessionListView });
  const requestSessionAction = useCallback(
    (kind: SessionAction, session: AgentSession) =>
      setActionRequest({ kind, session }),
    [],
  );
  const flowEnabled = useFlowEntryEnabled();
  useFlowListSync(flowEnabled);
  const activeChannelId = useFlowStore((state) => state.activeChannelId);
  const flowDefaultProjectId =
    newChatProjectId || projects[0]?.id || "";

  return (
    <>
    <motion.aside
      ref={attachAside}
      className="workspace-sidebar"
      data-collapsed={collapsed || undefined}
      data-resizing={rail.resizing || undefined}
      aria-label={locale === "zh" ? "工作区侧栏" : "Workspace sidebar"}
      initial={false}
      style={{ "--workspace-rail-width": `${railWidth}px` } as CSSProperties}
      animate={{ width: collapsed ? 0 : railWidth, opacity: collapsed ? 0 : 1 }}
      transition={reduceMotion || rail.resizing ? INSTANT : railSpring}
      inert={collapsed}
      aria-hidden={collapsed || undefined}
    >
      <div className="workspace-sidebar__inner" ref={persistOpen}>
      {

}
      {currentProjectId ? (
        <SessionToolbarContent>
          <SessionSidebarActions
            collapsed={collapsed}
            onTogglePanel={onToggleCollapsed}
            sidebarView={sidebarView}
            onSidebarViewChange={setSidebarView}
            onClearInactive={() => setArchiveOpen(true)}
          />
        </SessionToolbarContent>
      ) : null}

      <div className="workspace-sidebar__header">
        <div className="workspace-sidebar__title-row">
          {showDirectoryTree ? null : (
            <SessionListViewToggles
              className="workspace-sidebar__title-toggles"
              showCluster={sessionListView === "sessions"}
            />
          )}
          <div className="workspace-sidebar__title-actions">
            {showDirectoryTree && treeProject ? (
              <Tooltip content={copy.manageWorkspace}>
                <button
                  type="button"
                  className="workspace-sidebar__title-action"
                  aria-label={`${copy.manageWorkspace}: ${treeProject.name}`}
                  onClick={() => manageWorkspace(treeProject.id)}
                >
                  <Settings2 size={15} aria-hidden="true" />
                </button>
              </Tooltip>
            ) : null}
            {projects.length > 0 && !showDirectoryTree && (
              <Tooltip content={toggleAllLabel}>
                <button
                  type="button"
                  className="workspace-sidebar__title-action"
                  aria-label={toggleAllLabel}
                  aria-expanded={allOpen}
                  onClick={toggleAll}
                >
                  {allOpen
                    ? <ChevronsDownUp size={14} aria-hidden="true" />
                    : <ChevronsUpDown size={14} aria-hidden="true" />}
                </button>
              </Tooltip>
            )}
            <Tooltip content={t("appCreateProject")}>
              <button
                type="button"
                className="workspace-sidebar__title-action"
                aria-label={t("appCreateProject")}
                onClick={onCreateProject}
              >
                <Plus size={15} aria-hidden="true" />
              </button>
            </Tooltip>
          </div>
        </div>
        {
}
        <button
          type="button"
          className="workspace-sidebar__new-chat"
          disabled={!newChatProjectId}
          onClick={() => newChatProjectId && openNewSession(newChatProjectId)}
        >
          <SquarePen size={15} aria-hidden="true" />
          <span className="workspace-sidebar__new-chat-label">
            {t("workspaceNewChat")}
          </span>
        </button>
      </div>

      {

}
      {showDirectoryTree ? (
        <div className="workspace-sidebar__tree">
          <WorkspaceDirectoryTree projectId={currentProjectId} />
        </div>
      ) : (
        <>
            <div className="workspace-sidebar__scroll">
              <PinnedSessionSection
                projects={projects}
                listView={sessionListView}
                selectedId={seatSelectedSessionId}
                onSelect={openSeatSession}
                onSessionAction={requestSessionAction}
                onArchive={(target) => void archiveSession(target)}
              />

              <WorkbenchRailLevel
                label={t("workbenchProjects")}
                storageKey={RAIL_LEVEL_STORAGE_KEYS.projects}
                testId="projects-section"
              >
                <div className="workspace-sidebar__list" role="list" aria-label={t("workbenchProjects")}>
                  {projects.map((project) => (
                    <WorkspaceNode
                      key={project.id}
                      project={project}
                      open={open.has(project.id)}
                      listView={sessionListView}
                      copy={copy}
                      onToggle={() => toggle(project.id)}
                      onNewSession={() => openNewSession(project.id)}
                      onManage={() => manageWorkspace(project.id)}
                      onRename={() => setRenameTarget(project)}
                      onRemove={(event) => removeRequest(event, project)}
                      onSessionAction={requestSessionAction}
                      onArchive={(target) => void archiveSession(target)}
                    />
                  ))}
                  {projects.length === 0 && (
                    <div className="workspace-sidebar__empty" role="status">
                      {copy.noWorkspaces}
                    </div>
                  )}
                </div>
              </WorkbenchRailLevel>
            </div>
          
          {flowEnabled && sessionListView === "sessions" ? (
            <div className="workspace-sidebar__footer">
              <WorkbenchFlowDirectory
                defaultProjectId={flowDefaultProjectId}
                activeChannelId={
                  location.pathname === "/flow" || location.pathname === "/flow/"
                    ? activeChannelId
                    : null
                }
              />
            </div>
          ) : null}
        </>
      )}

      <WorkspaceRemoveDialog
        workspace={deleteTarget}
        currentProjectId={currentProjectId}
        onRemove={onRemoveProject}
        onClose={() => setDeleteTarget(null)}
      />
      <WorkspaceRenameDialog
        workspace={renameTarget}
        onClose={() => setRenameTarget(null)}
        onRenamed={() => setRenameTarget(null)}
      />
      {currentProjectId && (
        <SessionArchiveDialog
          open={archiveOpen}
          projectId={currentProjectId}
          onClose={() => setArchiveOpen(false)}
          onArchived={(sessionIds) => {
            setArchiveOpen(false);
            forgetSessionsFromLists(sessionIds);
            void useAgentSessionStore.getState().refreshSessions();
          }}
        />
      )}
      {actionRequest ? (
        <SessionActionsDialog
          key={`${actionRequest.session.id}:${actionRequest.kind}`}
          request={actionRequest}
          onClose={() => setActionRequest(null)}
          onComplete={() => {
            void useAgentSessionStore.getState().refreshSessions();
          }}
        />
      ) : null}
      </div>
    </motion.aside>
    
    {!collapsed && !iconRail ? (
      <div
        className="workspace-rail-resizer"
        role="separator"
        aria-orientation="vertical"
        aria-label={t("workspaceRailResize")}
        aria-valuenow={Math.round(rail.width)}
        aria-valuemin={RAIL_WIDTH_MIN}
        aria-valuemax={RAIL_WIDTH_MAX}
        tabIndex={0}
        onPointerDown={rail.startResize}
        onKeyDown={rail.resizeWithKeyboard}
      />
    ) : null}
    </>
  );
}
