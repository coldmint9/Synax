import {
  Activity,
  useId,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useLocale } from "../../shared/hooks/useLocale";
import "./sessionSidePanel.css";


export interface SessionSidePanelView {
  id: string;
  label: string;
  content: ReactNode;
  width: number;
  group?: string;
  badge?: number;
  collapsed?: boolean;
  fullscreen?: boolean;
  resizing?: boolean;
  onResize: (event: PointerEvent<HTMLDivElement>) => void;
  onResizeKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}

export function SessionSidePanel({
  id,
  views,
  activeViewId,
  minWidth,
  maxWidth,
  onSelectView,
}: {
  id?: string;
  views: SessionSidePanelView[];
  activeViewId: string | null;
  minWidth: number;
  maxWidth: number;
  onSelectView?: (id: string) => void;
}) {
  const contentId = useId();
  const tabId = useId();
  const zh = useLocale().locale === "zh";
  const active = views.find((view) => view.id === activeViewId);
  const fullscreen = Boolean(active?.fullscreen);
  const collapsed = Boolean(active?.collapsed);
  const homeViews = active?.group
    ? views.filter((view) => view.group === active.group)
    : [];

  return (
    <aside
      id={id}
      className="session-side-panel"
      hidden={!active}
      aria-label={active?.label}
      data-view={active?.id}
      data-collapsed={collapsed ? "true" : undefined}
      data-fullscreen={fullscreen ? "true" : undefined}
      data-resizing={active?.resizing ? "true" : undefined}
      style={
        active && !fullscreen
          ? { width: collapsed ? 0 : active.width }
          : undefined
      }
    >
      <div
        id={contentId}
        className="session-side-panel-content"
        aria-hidden={collapsed}
        inert={collapsed}
      >
        {homeViews.length > 1 ? (
          <div className="session-side-panel-tabs" role="tablist" aria-label={zh ? "右侧面板" : "Right panel"}>
            {homeViews.map((view) => (
              <button
                key={view.id}
                type="button"
                role="tab"
                id={`${tabId}-${view.id}`}
                aria-selected={view.id === activeViewId}
                aria-controls={contentId}
                className="session-side-panel-tab"
                onClick={() => onSelectView?.(view.id)}
              >
                <span>{view.label}</span>
                {view.badge ? <em>{view.badge}</em> : null}
              </button>
            ))}
          </div>
        ) : null}
        {views.map((view) => (
          <Activity
            key={view.id}
            mode={view.id === activeViewId ? "visible" : "hidden"}
          >
            <div className="session-side-panel-view">
              {view.content}
            </div>
          </Activity>
        ))}
      </div>
      {active && !collapsed && !fullscreen ? (
        <div
          className="session-panel-resizer session-panel-resizer--right"
          onPointerDown={active.onResize}
          onKeyDown={active.onResizeKeyDown}
          tabIndex={0}
          role="separator"
          aria-label={zh ? `调整${active.label}宽度` : `Resize ${active.label}`}
          aria-controls={contentId}
          aria-orientation="vertical"
          aria-valuemin={minWidth}
          aria-valuemax={maxWidth}
          aria-valuenow={active.width}
        />
      ) : null}
    </aside>
  );
}
