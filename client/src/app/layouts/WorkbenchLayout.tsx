import type { SessionNotificationTarget } from "../../shared/lib/notifications/sessionNotifications";
import { TerminalDrawer } from "../../features/terminal/TerminalDrawer";
import {
  lazy,
  Suspense,
  useCallback,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { Navigate, Outlet, useNavigate, useParams, useLocation } from "react-router-dom";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { projectApi } from "../../adapters/transport/project";
import { addProject, useShellStore } from "../../shared/state/shellStore";
import { useAgentDockStore } from "../../features/agent-workspace/state/agentDockStore";
import { useAgentPermissionNotifier } from "../../shared/hooks/useAgentPermissionNotifier";
import { useDesktopNotification } from "../../shared/hooks/useDesktopNotification";
import { useTaskNotificationListener } from "../../shared/hooks/useTaskNotificationListener";
import { useRuntimeSSE } from "../../features/agent-workspace/useRuntimeSSE";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { setApiHeartbeatBusyProbe } from "../../shared/lib/apiConnectivity";
import {
  useSessionWorkspace,
  useSessionWorkspaceStore,
} from "../../features/agent-workspace/state/sessionWorkspaceStore";
import { sessionPath } from "../../features/agent-workspace/sessionRoutes";
import { resolveSessionsEntryPath } from "../../features/agent-workspace/sessionLastVisit";
import {
  clearLastOpenedWorkspaceId,
  resolveStartupWorkspaceId,
  saveLastOpenedWorkspaceId,
} from "../../features/workspace/lastOpenedWorkspace";
import type { ActivityPanel } from "./ActivityBar";
import { useFlowEntryRead } from "../../features/flow/flow-entry";
import {
  isFlowWorkbenchPath,
  isSessionsWorkbenchPath,
  resolveWorkbenchNavPanel,
} from "../../features/agent-workspace/workbenchMainView";
import { WorkbenchHeader, type ChromeMode } from "./WorkbenchHeader";
import { SessionToolbarProvider } from "../../features/agent-workspace/SessionToolbarPortal";
import { GitToolbarProvider } from "../../features/git/GitToolbarPortal";
import { GitSyncHost } from "../../features/git/GitSyncHost";
import { ProjectCreateDialog } from "../../features/project-create/ProjectCreateDialog";
import { PageLoading } from "./CachedWorkbenchPage";
import {
  forgetProjectSessionCache,
  setSessionDetailsVisible,
} from "../../features/agent-workspace/state/agentSessionStore";
const SessionsPage = lazy(() => import("../pages/SessionsPage"));
import { SessionEnvironmentProvider } from "../../features/agent-workspace/SessionEnvironmentContext";
import { WorkbenchSidebar } from "./WorkbenchSidebar";
import { WorkbenchShellProvider } from "./WorkbenchShellContext";








interface WorkbenchMenuCommands {
  openCreateDialog(): void;
  toggleSidebar(): void;
}

let menuCommands: WorkbenchMenuCommands | null = null;
let stopMenuListeners: (() => void) | null = null;

function setWorkbenchMenuCommands(commands: WorkbenchMenuCommands | null): void {
  menuCommands = commands;
  if (typeof document === "undefined") return;
  if (commands && !stopMenuListeners) {
    const onImportProject = () => menuCommands?.openCreateDialog();
    const onToggleSidebar = () => menuCommands?.toggleSidebar();
    document.addEventListener("menu:import-project", onImportProject);
    document.addEventListener("menu:toggle-sidebar", onToggleSidebar);
    stopMenuListeners = () => {
      document.removeEventListener("menu:import-project", onImportProject);
      document.removeEventListener("menu:toggle-sidebar", onToggleSidebar);
      stopMenuListeners = null;
    };
  } else if (!commands) {
    stopMenuListeners?.();
  }
}






function subscribeDocumentVisibility(onChange: () => void): () => void {
  if (typeof document === "undefined") return () => {};
  document.addEventListener("visibilitychange", onChange);
  return () => document.removeEventListener("visibilitychange", onChange);
}

function documentHiddenSnapshot(): boolean {
  return typeof document !== "undefined" && document.hidden;
}



setApiHeartbeatBusyProbe(() =>
  useAgentSessionStore
    .getState()
    .sessions.some(
      (session) =>
        session.status === "running" ||
        session.status === "waiting_permission" ||
        session.status === "waiting_input",
    ),
);

export default function WorkbenchLayout() {
  return (
    <GitToolbarProvider>
      <SessionToolbarProvider>
        <WorkbenchLayoutContent />
      </SessionToolbarProvider>
    </GitToolbarProvider>
  );
}

function WorkbenchLayoutContent() {
  
  
  useFlowEntryRead();
  const { projectId: routeProjectId = "" } = useParams();
  const currentProjectId = useShellStore((s) => s.currentProjectId);
  const setCurrentProjectId = useShellStore((s) => s.setCurrentProjectId);
  const removingProjectIdRef = useRef<string | null>(null);

  const effectiveProjectId = routeProjectId || currentProjectId || "";
  const dockProjectRef = useRef(effectiveProjectId);
  const rememberedWorkspaceRef = useRef<string | null>(null);
  const sessionProjectRef = useRef<string | null | undefined>(undefined);
  const projectsRequestRef = useRef<(() => Promise<void>) | null>(null);
  const projectRequestRef = useRef<{ id: string; cancelled: boolean } | null>(
    null,
  );
  const detailsVisibleRef = useRef<boolean | undefined>(undefined);

  const projects = useShellStore((s) => s.projects);
  const projectsLoaded = useShellStore((s) => s.projectsLoaded);
  const fetchProjects = useShellStore((s) => s.ensureProjects);
  const project = projects.find((p) => p.id === effectiveProjectId) ?? null;
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  
  
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const toggleSidebar = useCallback(
    () => setSidebarCollapsed((value) => !value),
    [],
  );

  const navigate = useNavigate();
  const location = useLocation();
  const defaultHome = useShellStore((s) => s.preferences.defaultHome);
  const path = location.pathname;
  const atHome = path === "/";
  const [startupPending, setStartupPending] = useState(atHome);
  
  
  const [startupRedirect, setStartupRedirect] = useState<string | null>(null);
  const documentHidden = useSyncExternalStore(
    subscribeDocumentVisibility,
    documentHiddenSnapshot,
    documentHiddenSnapshot,
  );
  const detailsVisible = path.includes("/sessions") && !documentHidden;

  
  const setSessionProjectId = useAgentSessionStore((s) => s.setProjectId);
  useRuntimeSSE();

  const pathRef = useRef(path);
  pathRef.current = path;
  const openCreateDialog = useCallback(() => setCreateDialogOpen(true), []);
  const toggleSidebarFromMenu = useCallback(() => {
    
    setSidebarCollapsed((value) => !value);
  }, []);
  const attachMenuCommands = useCallback(
    (node: HTMLDivElement | null) => {
      setWorkbenchMenuCommands(
        node
          ? { openCreateDialog, toggleSidebar: toggleSidebarFromMenu }
          : null,
      );
    },
    [openCreateDialog, toggleSidebarFromMenu],
  );

  







  const syncShellState = (node: HTMLDivElement | null) => {
    if (!node) return;

    if (dockProjectRef.current !== effectiveProjectId) {
      dockProjectRef.current = effectiveProjectId;
      useAgentDockStore.getState().reset();
    }

    if (
      removingProjectIdRef.current &&
      routeProjectId !== removingProjectIdRef.current
    ) {
      removingProjectIdRef.current = null;
    }
    const latestProjectId = useShellStore.getState().currentProjectId;
    if (
      removingProjectIdRef.current !== routeProjectId &&
      routeProjectId &&
      routeProjectId !== latestProjectId
    ) {
      setCurrentProjectId(routeProjectId);
    }

    
    if (
      effectiveProjectId &&
      rememberedWorkspaceRef.current !== effectiveProjectId
    ) {
      rememberedWorkspaceRef.current = effectiveProjectId;
      saveLastOpenedWorkspaceId(effectiveProjectId);
    }

    if (!projectsLoaded) {
      if (projectsRequestRef.current !== fetchProjects) {
        projectsRequestRef.current = fetchProjects;
        void fetchProjects();
      }
    } else if (projectsRequestRef.current) {
      projectsRequestRef.current = null;
    }

    
    
    const latestShellState = useShellStore.getState();
    if (
      projectsLoaded &&
      projects.length > 0 &&
      !routeProjectId &&
      !removingProjectIdRef.current &&
      !(
        latestShellState.currentProjectId &&
        projects.some((item) => item.id === latestShellState.currentProjectId)
      )
    ) {
      const workspaceId = resolveStartupWorkspaceId(projects);
      if (workspaceId) setCurrentProjectId(workspaceId);
    }

    const sessionProject = effectiveProjectId || null;
    if (sessionProjectRef.current !== sessionProject) {
      sessionProjectRef.current = sessionProject;
      setSessionProjectId(sessionProject);
    }

    
    const pendingProject = projectRequestRef.current;
    if (pendingProject && pendingProject.id !== effectiveProjectId) {
      pendingProject.cancelled = true;
    }
    if (
      effectiveProjectId &&
      removingProjectIdRef.current !== effectiveProjectId &&
      !useShellStore
        .getState()
        .projects.some((item) => item.id === effectiveProjectId) &&
      projectRequestRef.current?.id !== effectiveProjectId
    ) {
      const request = { id: effectiveProjectId, cancelled: false };
      projectRequestRef.current = request;
      void projectApi.getProject(effectiveProjectId).then((p) => {
        if (request.cancelled) return;
        if (p) addProject(p);
      });
    }

    if (detailsVisibleRef.current !== detailsVisible) {
      detailsVisibleRef.current = detailsVisible;
      setSessionDetailsVisible(detailsVisible);
    }

    if (startupPending) {
      
      if (!atHome || defaultHome === "global-home") {
        setStartupPending(false);
      } else if (projectsLoaded) {
        setStartupPending(false);
        const workspaceId = resolveStartupWorkspaceId(projects);
        if (workspaceId) {
          setStartupRedirect(resolveSessionsEntryPath(workspaceId));
        }
      }
    } else if (startupRedirect && !atHome) {
      
      setStartupRedirect(null);
    }
  };

  const navigateToSession = useCallback(
    (sessionId: string) => {
      const session = useAgentSessionStore
        .getState()
        .sessions.find((item) => item.id === sessionId);
      if (session) navigate(sessionPath(session.projectId, sessionId));
      else
        void agentRuntimeApi
          .getSession(sessionId)
          .then(({ session }) =>
            navigate(sessionPath(session.projectId, session.id)),
          )
          .catch(() => {});
    },
    [navigate],
  );
  const visibleSessionId =
    location.pathname.includes("/sessions") &&
    !location.pathname.endsWith("/new")
      ? new URLSearchParams(location.search).get("session")
      : null;
  useAgentPermissionNotifier(
    effectiveProjectId || null,
    navigateToSession,
    visibleSessionId,
  );
  const openNotificationSession = useCallback(
    (target: SessionNotificationTarget) => {
      
      
      if (!useShellStore.getState().preferences.notifications) return;
      
      
      useSessionWorkspaceStore.getState().showDashboard(target.sessionId);
      
      
      const session = useAgentSessionStore
        .getState()
        .sessions.find((item) => item.id === target.sessionId);
      navigate(
        sessionPath(session?.projectId ?? target.projectId, target.sessionId),
      );
    },
    [navigate],
  );
  useDesktopNotification(openNotificationSession);
  useTaskNotificationListener(effectiveProjectId || null);

  const projectName = project?.name ?? (effectiveProjectId || "Synax");

  const isFlowRoute = isFlowWorkbenchPath(path);
  const isSessionsRoute = isSessionsWorkbenchPath(path);

  const activePanel: ActivityPanel | null = resolveWorkbenchNavPanel(path);

  const selectedSessionId = useAgentSessionStore((s) => s.selectedSessionId);
  const agentPanelOpen = useAgentSessionStore((s) => s.panelOpen);
  const workspaceState = useSessionWorkspace(selectedSessionId);
  const sessionChrome = isSessionsRoute;
  const workspaceViewerOpen = Boolean(
    sessionChrome &&
    agentPanelOpen &&
    selectedSessionId &&
    workspaceState.activeTabId,
  );
  const chromeMode: ChromeMode = workspaceViewerOpen
    ? workspaceState.presentation === "focus"
      ? "workspaceFocus"
      : "workspaceDock"
    : sessionChrome && agentPanelOpen && selectedSessionId
      ? "agentDock"
      : "global";

  const panelRoutes: Record<ActivityPanel, string> = {
    git: `/projects/${effectiveProjectId}/git`,
    sessions: resolveSessionsEntryPath(effectiveProjectId),
    settings: `/projects/${effectiveProjectId}/settings`,
    projects: `/projects/${effectiveProjectId}`,
    flow: "/flow",
  };

  const handlePanelToggle = (panel: ActivityPanel) => {
    if (panel === "flow") {
      
      navigate("/flow");
      return;
    }
    if (panel === "sessions") {
      
      if (isFlowRoute) return;
      if (selectedSessionId) {
        useSessionWorkspaceStore.getState().showDashboard(selectedSessionId);
      }
    }
    if (panel === "settings") {
      
      if (location.pathname !== "/settings") {
        navigate("/settings", {
          state: { returnTo: `${location.pathname}${location.search}` },
        });
      }
      return;
    }
    if (effectiveProjectId) {
      navigate(panelRoutes[panel]);
    }
  };

  const isCachedPanel =
    effectiveProjectId &&
    isSessionsRoute;

  const removeFromStore = useShellStore((s) => s.removeProject);

  const handleRemoveProject = useCallback(
    async (projectId: string) => {
      const isCurrentProject = projectId === effectiveProjectId;
      if (isCurrentProject) {
        removingProjectIdRef.current = projectId;
        setCurrentProjectId(null);
      }
      try {
        await projectApi.deleteProject(projectId);
        clearLastOpenedWorkspaceId(projectId);
        
        forgetProjectSessionCache(projectId);
        removeFromStore(projectId);
        if (isCurrentProject || location.pathname === `/workspaces/${encodeURIComponent(projectId)}/manage`) {
          const remaining = useShellStore.getState().projects;
          const next = remaining.find(project => project.id === effectiveProjectId) ?? remaining[0];
          if (next) {
            navigate(resolveSessionsEntryPath(next.id), {
              replace: true,
            });
          } else {
            navigate("/", { replace: true });
          }
        }
      } catch (error) {
        if (isCurrentProject) {
          removingProjectIdRef.current = null;
          setCurrentProjectId(projectId);
        }
        throw error;
      }
    },
    [
      effectiveProjectId,
      location.pathname,

      setCurrentProjectId,
      removeFromStore,
      navigate,
    ],
  );

  const integratedSessions = isSessionsRoute;

  return (
    <WorkbenchShellProvider integratedSessions={integratedSessions}>
      <SessionEnvironmentProvider
        sessionId={chromeMode === "global" ? null : selectedSessionId}
        projectId={effectiveProjectId}
      >
      <div
        className="workbench-shell"
        ref={attachMenuCommands}
        data-chrome-mode={chromeMode}
        data-has-project={!!effectiveProjectId}
        data-active-panel={activePanel ?? undefined}
      >
        <WorkbenchHeader
          chromeMode={chromeMode}
          activePanel={activePanel}
          onPanelToggle={handlePanelToggle}
          hasProject={!!effectiveProjectId}
          projectName={projectName}
          currentProjectId={effectiveProjectId}
          projects={projects}
          onProjectSwitch={(id) => navigate(resolveSessionsEntryPath(id))}
          onCreateProject={() => setCreateDialogOpen(true)}
          onRemoveProject={handleRemoveProject}
          
          showWorkspaceSwitcher={false}
        />
        <div className="workbench-shell__body" ref={syncShellState}>
          <WorkbenchSidebar
            collapsed={sidebarCollapsed}
            onToggleCollapsed={toggleSidebar}
            currentProjectId={effectiveProjectId}
            projects={projects}
            onCreateProject={() => setCreateDialogOpen(true)}
            onRemoveProject={handleRemoveProject}
          />
          <div className="workbench-island">
          <div className="island-body">
            <div className="flex min-h-0 flex-1 flex-col workbench-island__chat">
              {effectiveProjectId && isSessionsRoute ? (
                <Suspense fallback={<PageLoading />}>
                  <SessionsPage />
                </Suspense>
              ) : null}
              <div
                className={
                  isCachedPanel ? "hidden" : "flex-1 min-h-0 flex flex-col"
                }
              >
                {startupRedirect && atHome ? <Navigate to={startupRedirect} replace /> : startupPending && atHome && defaultHome === "last-project" ? <PageLoading /> : <Outlet
                  context={{ onCreateProject: () => setCreateDialogOpen(true), onRemoveProject: handleRemoveProject }}
                />}
              </div>
            </div>
          </div>
          </div>
        </div>
        <TerminalDrawer
          projectId={effectiveProjectId}
          sessionId={selectedSessionId}
        />
        <GitSyncHost />
        <ProjectCreateDialog
          open={createDialogOpen}
          onClose={() => setCreateDialogOpen(false)}
        />
      </div>
      </SessionEnvironmentProvider>
    </WorkbenchShellProvider>
  );
}
