import { useCallback, useSyncExternalStore } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { useShellStore } from "../../shared/state/shellStore";
import { useThemeStore } from "../../shared/state/themeStore";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "../../features/agent-workspace/state/sessionWorkspaceStore";
import { resolveSessionsEntryPath } from "../../features/agent-workspace/sessionLastVisit";
import { newSessionPath } from "../../features/agent-workspace/sessionRoutes";
import { refreshWorkspace } from "../../features/agent-workspace/workspaceRefresh";
import { useTerminalStore } from "../../features/terminal/terminalStore";
import type { Cleanup } from "../../shared/core/dom";

interface ElectronMenuProject {
  id: string;
  name: string;
}


interface ElectronMenuState {
  projectId: string | null;
  hasSession: boolean;
  hasViewer: boolean;
  inWork: boolean;
  dark: boolean;
  locale: "zh" | "en";
}

interface ElectronMenuApi {
  onMenuNavigate?: (callback: (path: string) => void) => () => void;
  onMenuAction?: (callback: (action: string) => void) => () => void;
  updateMenuState?: (state: ElectronMenuState) => void;
  updateProjects?: (projects: ElectronMenuProject[]) => void;
}



const api: ElectronMenuApi | undefined =
  typeof window === "undefined"
    ? undefined
    : (window as Window & { electronAPI?: ElectronMenuApi }).electronAPI;










export function closeActiveTab(): void {
  const terminal = useTerminalStore.getState();
  const terminalFocused = Boolean(
    document.activeElement?.closest?.(".terminal-drawer, .terminal-legacy"),
  );
  if (terminal.open && terminalFocused && terminal.activeId) {
    terminal.closeTab(terminal.activeId);
    return;
  }
  const workspace = useSessionWorkspaceStore.getState();
  const { activeTabId } = workspaceLayoutOf(workspace);
  if (activeTabId)
    workspace.closeTab(workspace.activeWorkspaceId, activeTabId);
}





interface StoreSource<S> {
  getState: () => S;
  subscribe: (listener: (state: S, previousState: S) => void) => () => void;
}


function watchStore<S, T>(
  store: StoreSource<S>,
  select: (state: S) => T,
  onChange: () => void,
): Cleanup {
  let current = select(store.getState());
  return store.subscribe((state) => {
    const next = select(state);
    if (Object.is(next, current)) return;
    current = next;
    onChange();
  });
}

function projectIdAt(pathname: string): string | null {
  return (
    pathname.match(/^\/projects\/([^/]+)/)?.[1] ??
    useShellStore.getState().currentProjectId
  );
}

function readMenuState(pathname: string): ElectronMenuState {
  const inWork = pathname.includes("/sessions");
  return {
    projectId: projectIdAt(pathname),
    hasSession: Boolean(useAgentSessionStore.getState().selectedSessionId),
    hasViewer:
      inWork &&
      Boolean(workspaceLayoutOf(useSessionWorkspaceStore.getState()).activeTabId),
    inWork,
    dark: useThemeStore.getState().resolvedTheme === "dark",
    locale: useShellStore.getState().preferences.locale,
  };
}

function sameMenuState(a: ElectronMenuState, b: ElectronMenuState): boolean {
  return (
    a.projectId === b.projectId &&
    a.hasSession === b.hasSession &&
    a.hasViewer === b.hasViewer &&
    a.inWork === b.inWork &&
    a.dark === b.dark &&
    a.locale === b.locale
  );
}

function sameProjects(
  a: ElectronMenuProject[],
  b: ElectronMenuProject[],
): boolean {
  return (
    a.length === b.length &&
    a.every(
      (project, index) =>
        project.id === b[index].id && project.name === b[index].name,
    )
  );
}

const menuListeners = new Set<() => void>();
let currentPathname =
  typeof window === "undefined" ? "" : window.location.pathname;
let menuSnapshot: ElectronMenuState = readMenuState(currentPathname);

let lastReportedMenuState: ElectronMenuState | null = null;
let lastReportedProjects: ElectronMenuProject[] | null = null;
let stopMenuSources: Cleanup[] = [];

function publishMenuState(): void {
  const next = readMenuState(currentPathname);
  if (!sameMenuState(menuSnapshot, next)) {
    menuSnapshot = next;
    for (const listener of menuListeners) listener();
  }
  if (!api) return;
  const projects = useShellStore
    .getState()
    .projects.map(({ id, name }) => ({ id, name }));
  if (!lastReportedProjects || !sameProjects(lastReportedProjects, projects)) {
    lastReportedProjects = projects;
    api.updateProjects?.(projects);
  }
  if (!lastReportedMenuState || !sameMenuState(lastReportedMenuState, next)) {
    lastReportedMenuState = next;
    api.updateMenuState?.(next);
  }
}

function watchMenuSources(): Cleanup[] {
  return [
    watchStore(useShellStore, (state) => state.projects, publishMenuState),
    watchStore(
      useShellStore,
      (state) => state.currentProjectId,
      publishMenuState,
    ),
    watchStore(
      useShellStore,
      (state) => state.preferences.locale,
      publishMenuState,
    ),
    watchStore(
      useThemeStore,
      (state) => state.resolvedTheme,
      publishMenuState,
    ),
    watchStore(
      useAgentSessionStore,
      (state) => state.selectedSessionId,
      publishMenuState,
    ),
    watchStore(
      useSessionWorkspaceStore,
      (state) => workspaceLayoutOf(state).activeTabId,
      publishMenuState,
    ),
  ];
}

function subscribeMenuState(pathname: string, listener: () => void): Cleanup {
  
  if (!api) return () => {};
  menuListeners.add(listener);
  if (menuListeners.size === 1) stopMenuSources = watchMenuSources();
  currentPathname = pathname;
  publishMenuState();
  return () => {
    menuListeners.delete(listener);
    if (menuListeners.size > 0) return;
    for (const stop of stopMenuSources) stop();
    stopMenuSources = [];
  };
}

function getMenuSnapshot(): ElectronMenuState {
  return menuSnapshot;
}





function runMenuAction(
  action: string,
  navigate: (path: string) => void,
  pathname: string,
): void {
  const projectId = projectIdAt(pathname);
  switch (action) {
    case "terminal:new":
    case "terminal:toggle":
      document.dispatchEvent(new CustomEvent(action));
      break;
    case "project:import":
      document.dispatchEvent(new CustomEvent("menu:import-project"));
      break;
    case "session:new":
      if (projectId) navigate(newSessionPath(projectId));
      break;
    case "search:sessions":
      document.dispatchEvent(new CustomEvent("menu:search-sessions"));
      break;
    case "tab:close":
      closeActiveTab();
      break;
    case "view:conversation": {
      const sessionId = useAgentSessionStore.getState().selectedSessionId;
      if (sessionId)
        useSessionWorkspaceStore.getState().showDashboard(sessionId);
      if (projectId) navigate(resolveSessionsEntryPath(projectId));
      break;
    }
    case "toggle:sidebar":
      document.dispatchEvent(new CustomEvent("menu:toggle-sidebar"));
      break;
    case "workspace:refresh": {
      const sessionId = useAgentSessionStore.getState().selectedSessionId;
      if (sessionId) refreshWorkspace(sessionId);
      break;
    }
    case "theme:toggle":
      useThemeStore.getState().toggleMode();
      break;
  }
}

function attachMenuCommands(
  navigate: (path: string) => void,
  pathname: string,
): Cleanup | undefined {
  if (!api) return undefined;
  const stopNavigate = api.onMenuNavigate?.((path) => navigate(path));
  const stopAction = api.onMenuAction?.((action) =>
    runMenuAction(action, navigate, pathname),
  );
  return () => {
    stopNavigate?.();
    stopAction?.();
  };
}









export function useElectronMenu(): void {
  const navigate = useNavigate();
  const pathname = useLocation().pathname;
  
  
  const subscribe = useCallback(
    (listener: () => void) => {
      const stopCommands = attachMenuCommands(navigate, pathname);
      const stopMenu = subscribeMenuState(pathname, listener);
      return () => {
        stopCommands?.();
        stopMenu();
      };
    },
    [navigate, pathname],
  );
  useSyncExternalStore(subscribe, getMenuSnapshot, getMenuSnapshot);
}
