import { useCallback, useRef, type ReactNode } from "react";
import "./workspaceDashboardLayout.css";
import { useDashboardMinimumHeight } from "./useDashboardMinimumHeight";


export function DashboardPanel({
  id,
  children,
}: {
  id: string;
  children: ReactNode;
}) {
  return (
    <section data-dashboard-panel={id} className="dashboard-panel">
      <div className="dashboard-panel-content">{children}</div>
    </section>
  );
}




export function WorkspaceDashboardLayout({ children }: { children: ReactNode }) {
  const viewport = useRef<HTMLDivElement>(null);
  useDashboardMinimumHeight(viewport);
  
  
  const attachViewport = useCallback(
    (node: HTMLDivElement | null) => {
      viewport.current = node;
      if (!node) return undefined;
      return () => {
        viewport.current = null;
      };
    },
    [],
  );

  return (
    <div
      ref={attachViewport}
      className="workspace-dashboard workspace-dashboard--custom min-h-0 flex-1"
    >
      {children}
    </div>
  );
}
