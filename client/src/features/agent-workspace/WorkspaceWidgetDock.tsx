import { memo } from "react";
import { SessionWorkspacePanel } from "./SessionWorkspacePanel";


export const WorkspaceWidgetDock = memo(function WorkspaceWidgetDock({
  sessionId,
}: {
  sessionId: string | null;
}) {
  return (
    <div className="work-widget-dock">
      <div className="work-widget-content">
        <div className="work-widget-canvas">
          <SessionWorkspacePanel sessionId={sessionId} mode="dashboard" />
        </div>
      </div>
    </div>
  );
});
