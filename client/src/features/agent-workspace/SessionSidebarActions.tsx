import { Archive, PanelLeftClose, PanelLeftOpen } from "@/shared/ui/icons";
import { FolderTree, SquarePen } from "lucide-react";
import { Button } from "@/shared/ui/ui/Button";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { useLocale } from "../../shared/hooks/useLocale";

export function SessionSidebarActions({
  collapsed, onTogglePanel, sidebarView, onSidebarViewChange,
  onNewSession, onClearInactive,
}: {
  collapsed: boolean;
  onTogglePanel?: () => void;
  sidebarView: "sessions" | "workspace";
  onSidebarViewChange?: (view: "sessions" | "workspace") => void;
  onNewSession?: () => void;
  onClearInactive: () => void;
}) {
  const { t } = useLocale();
  const workspace = sidebarView === "workspace";
  const toggleLabel = t(collapsed ? "appExpandSidebar" : "appCollapseSidebar");
  const viewLabel = t(workspace ? "sidebarSwitchToSessions" : "sidebarSwitchToWorkspace");

  return (
    <>
      <Tooltip content={toggleLabel}>
        <Button iconOnly variant="ghost" size="sm" className="wh-btn"
          aria-label={toggleLabel} aria-expanded={!collapsed} onClick={onTogglePanel}>
          {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={15} />}
        </Button>
      </Tooltip>
      {onNewSession && <Tooltip content={t("sessionNewChat")}>
        <Button iconOnly variant="ghost" size="sm" className="wh-btn"
          aria-label={t("sessionNewChat")} onClick={onNewSession}>
          <SquarePen size={15} />
        </Button>
      </Tooltip>}
      {onSidebarViewChange && <Tooltip content={viewLabel}>
        <Button iconOnly variant="ghost" size="sm"
          className="wh-btn wh-view-btn"
          aria-label={viewLabel}
          aria-pressed={workspace}
          onClick={() => onSidebarViewChange(workspace ? "sessions" : "workspace")}>
          <FolderTree size={15} aria-hidden="true" />
        </Button>
      </Tooltip>}
      <Tooltip content={t("sessionClearInactive")}>
        <Button iconOnly variant="ghost" size="sm" className="wh-btn"
          aria-label={t("sessionClearInactive")} aria-haspopup="dialog" onClick={onClearInactive}>
          <Archive size={15} />
        </Button>
      </Tooltip>
    </>
  );
}
