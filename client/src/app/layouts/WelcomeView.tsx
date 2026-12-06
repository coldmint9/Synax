import { Navigate, useOutletContext } from "react-router-dom";
import { Plus } from "@/shared/ui/icons";
import { FolderCode } from "lucide-react";
import { IconSurface } from "../../shared/ui/IconSurface";
import { useShellStore } from "../../shared/state/shellStore";
import { useLocale } from "../../shared/hooks/useLocale";
import { resolveSessionsEntryPath } from "../../features/agent-workspace/sessionLastVisit";
import { resolveStartupWorkspaceId } from "../../features/workspace/lastOpenedWorkspace";

interface WorkbenchContext {
  onCreateProject: () => void;
}


function requestProjects(node: HTMLSpanElement | null) {
  if (node) void useShellStore.getState().ensureProjects();
}

export function WelcomeView() {
  const { onCreateProject } = useOutletContext<WorkbenchContext>();
  const { t } = useLocale();
  const projects = useShellStore((s) => s.projects);
  const projectsLoaded = useShellStore((s) => s.projectsLoaded);
  const defaultHome = useShellStore((s) => s.preferences.defaultHome);

  if (!projectsLoaded) {
    return <span ref={requestProjects} hidden aria-hidden="true" />;
  }

  if (defaultHome !== "global-home") {
    
    const workspaceId = resolveStartupWorkspaceId(projects);
    if (workspaceId) {
      return <Navigate to={resolveSessionsEntryPath(workspaceId)} replace />;
    }
  }

  return (
    <div className="flex h-full items-center justify-center">
      <div className="text-center">
        <IconSurface tone="muted" size="xl" className="mx-auto rounded-2xl">
          <FolderCode size={24} />
        </IconSurface>
        <p className="mt-4 text-sm font-medium text-foreground">
          {t("welcomeImportHint")}
        </p>
        <button
          type="button"
          className="mt-5 inline-flex items-center gap-1.5 rounded-lg bg-primary px-4 py-2 text-xs font-medium text-primary-foreground transition hover:bg-primary/90"
          onClick={onCreateProject}
        >
          <Plus size={13} />
          {t("appImportProject")}
        </button>
      </div>
    </div>
  );
}
