import { useNavigate } from "react-router-dom";
import { Check, ChevronDown, Folder } from "lucide-react";
import { Popover, PopoverButton, PopoverPanel } from "@/shared/ui/ui/Popover";
import { useLocale } from "../../shared/hooks/useLocale";
import { useShellStore } from "../../shared/state/shellStore";
import { useWorkspaceCopy } from "../workspace/workspaceCopy";
import { newSessionPath } from "./sessionRoutes";
import "./newSessionWorkspacePicker.css";









export function NewSessionWorkspacePicker({
  projectId,
  disabled,
}: {
  projectId: string;
  
  disabled?: boolean;
}) {
  const copy = useWorkspaceCopy();
  const { locale } = useLocale();
  const zh = locale === "zh";
  const navigate = useNavigate();
  const projects = useShellStore((state) => state.projects);
  const current = projects.find((project) => project.id === projectId);
  const label = zh ? "选择工作区" : "Choose workspace";

  return (
    <Popover>
      {({ close }) => (
        <>
          <PopoverButton
            className="new-session-workspace"
            disabled={disabled}
            aria-label={current ? `${label}: ${current.name}` : label}
          >
            <Folder size={13} aria-hidden="true" />
            <span className="new-session-workspace__name" title={current?.name}>
              {current?.name ?? copy.workspaces}
            </span>
            <ChevronDown size={12} aria-hidden="true" />
          </PopoverButton>
          <PopoverPanel
            anchor={{ to: "bottom start", gap: 10, padding: 8 }}
            focus
            role="dialog"
            aria-label={label}
            className="new-session-workspace-panel"
          >
            <div
              className="new-session-workspace-panel__list"
              role="group"
              aria-label={copy.workspaces}
            >
              {projects.map((project) => (
                <button
                  key={project.id}
                  type="button"
                  className="new-session-workspace-panel__row"
                  data-current={project.id === projectId || undefined}
                  aria-current={project.id === projectId ? "true" : undefined}
                  onClick={() => {
                    close();
                    if (project.id !== projectId) {
                      navigate(newSessionPath(project.id));
                    }
                  }}
                >
                  <Folder size={14} aria-hidden="true" />
                  <span
                    className="new-session-workspace-panel__name"
                    title={project.name}
                  >
                    {project.name}
                  </span>
                  {project.id === projectId && (
                    <Check size={13} aria-label={copy.currentWorkspace} />
                  )}
                </button>
              ))}
            </div>
          </PopoverPanel>
        </>
      )}
    </Popover>
  );
}
