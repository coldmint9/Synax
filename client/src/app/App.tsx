import { PageLoading } from "./layouts/CachedWorkbenchPage";
import { GlobalSearch } from "../features/global-search/GlobalSearch";
import { Navigate, Route, Routes } from "react-router-dom";
import { lazy, Suspense } from "react";
import WorkbenchLayout from "./layouts/WorkbenchLayout";
const HomePage = lazy(() => import("../features/home/HomePage"));
const AgentLoopTestPage = lazy(() => import("./pages/AgentLoopTestPage"));
const GitWorkbenchPage = lazy(() => import("../features/git/GitWorkbenchPage"));
const AboutPage = lazy(() => import("./pages/AboutPage"));
const FlowPage = lazy(() => import("../features/flow/ui/FlowPage"));
import { FlowEntryRoute } from "../features/flow/ui/FlowEntryRoute";
const GlobalSettingsPage = lazy(() => import("../features/settings/GlobalSettingsPage"));
const MemoryPage = lazy(() => import("../features/memory/MemoryPage"));
const ProjectSettingsPage = lazy(() => import("../features/settings/ProjectSettingsPage"));
const WorkspaceManagementPage = lazy(() => import("../features/workspace/WorkspaceManagementPage"));
import { useElectronMenu } from "../adapters/electron/electron-menu";
import { useTabKeyBehavior } from "../shared/hooks/useTabKeyBehavior";
import { WorkspaceFileMutationHost } from "../features/agent-workspace/WorkspaceFileMutationHost";
import { ContextMenuProvider } from "../shared/ui/context-menu/ContextMenuProvider";
import "../features/settings/components/appearance.css";
import { startProjectRecovery, useShellStore } from '../shared/state/shellStore';
import { applyKeepRunningOnLock } from '../adapters/electron/keep-running-on-lock';
import { useDialogInertRecovery } from "../shared/ui/ui/useDialogInertRecovery";
import { ImagePreviewHost } from "../shared/ui/image-viewer/ImagePreviewHost";
import { installMotionPacing } from "../shared/lib/motionPacing";

const inBrowser =
  typeof window !== "undefined" && typeof document !== "undefined";


interface DesktopShellApi {
  platform?: string;
}

function desktopShellApi(): DesktopShellApi | undefined {
  if (!inBrowser) return undefined;
  return (window as Window & { electronAPI?: DesktopShellApi }).electronAPI;
}










function startDesktopShell(): () => void {
  const stops: Array<() => void> = [];

  if (inBrowser && navigator.userAgent.includes("Electron")) {
    const desktop = desktopShellApi();
    document.documentElement.classList.add("electron");
    
    
    
    
    stops.push(
      useShellStore.subscribe((state, previous) => {
        if (
          state.preferences.keepRunningOnLock ===
          previous.preferences.keepRunningOnLock
        )
          return;
        void applyKeepRunningOnLock(
          state.preferences.keepRunningOnLock,
        ).catch(() => undefined);
      }),
    );
    const platform = desktop?.platform;
    if (platform === "darwin") {
      document.documentElement.classList.add("electron-macos");
    } else if (platform === "win32") {
      document.documentElement.classList.add("electron-windows");
    }
  }

  stops.push(startProjectRecovery());
  
  
  if (inBrowser) stops.push(installMotionPacing());

  return () => {
    for (const stop of stops) stop();
  };
}

const stopDesktopShell = startDesktopShell();
if (import.meta.hot) import.meta.hot.dispose(stopDesktopShell);

export default function App() {
  useTabKeyBehavior();
  useElectronMenu();
  
  useDialogInertRecovery();

  return (
    <ContextMenuProvider>
      <WorkspaceFileMutationHost />
      <GlobalSearch />
      <div className="app-viewport flex flex-col overflow-hidden bg-background text-foreground">
        <div className="min-h-0 flex-1">
          <Routes>
            <Route element={<WorkbenchLayout />}>
              <Route path="/" element={<Suspense fallback={<PageLoading />}><HomePage /></Suspense>} />
              <Route path="/settings" element={<Suspense fallback={<PageLoading />}><GlobalSettingsPage /></Suspense>} />
              <Route path="/memory" element={<Suspense fallback={<PageLoading />}><MemoryPage /></Suspense>} />
              <Route path="/about" element={<Suspense fallback={<PageLoading />}><AboutPage /></Suspense>} />
              <Route
                path="/flow"
                element={
                  <FlowEntryRoute>
                    <Suspense fallback={<PageLoading />}><FlowPage /></Suspense>
                  </FlowEntryRoute>
                }
              />
              <Route path="/workspaces/:workspaceId/manage" element={<Suspense fallback={<PageLoading />}><WorkspaceManagementPage /></Suspense>} />
              <Route
                path="/projects/:projectId"
                element={<Navigate to="sessions" replace />}
              />
              <Route
                path="/projects/:projectId/git"
                element={<Suspense fallback={<PageLoading />}><GitWorkbenchPage /></Suspense>}
              />
              <Route path="/projects/:projectId/sessions" element={null} />
              <Route path="/projects/:projectId/sessions/new" element={null} />
              <Route
                path="/projects/:projectId/sessions/workflows"
                element={null}
              />
              <Route
                path="/projects/:projectId/sessions/skills"
                element={null}
              />
              <Route
                path="/projects/:projectId/sessions/sources"
                element={null}
              />
              <Route
                path="/projects/:projectId/settings"
                element={<Suspense fallback={<PageLoading />}><ProjectSettingsPage /></Suspense>}
              />
            </Route>
            <Route path="/agent-loop-test" element={<Suspense fallback={<PageLoading />}><AgentLoopTestPage /></Suspense>} />
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </div>
      </div>
      <ImagePreviewHost />
    </ContextMenuProvider>
  );
}
