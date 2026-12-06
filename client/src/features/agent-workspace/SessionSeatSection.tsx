import { ChevronDown } from "lucide-react";
import { useCallback, useId, type ReactNode } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import type { SessionAction, SessionActionTarget } from "./SessionActionsDialog";
import { SessionTreeItem } from "./SessionTreeItem";
import type { SessionTreeNode } from "./useSessionList";
import { useSeatCollapsed } from "./seatDisclosure";

interface Props {
  label: string;
  icon: ReactNode;
  
  storageKey: string;
  
  className: string;
  sessions: readonly AgentSession[];
  selectedId: string | null;
  onSelect: (session: AgentSession) => void;
  onTogglePin: (session: AgentSession) => void;
  
  onSessionAction?: (kind: SessionAction, session: SessionActionTarget) => void;
  
  onArchive?: (session: AgentSession) => void;
}






export function SessionSeatSection({
  label,
  icon,
  storageKey,
  className,
  sessions,
  selectedId,
  onSelect,
  onTogglePin,
  onSessionAction,
  onArchive,
}: Props) {
  const rowsId = useId();
  
  const [collapsed, setCollapsed] = useSeatCollapsed(storageKey);

  const toggle = useCallback(() => setCollapsed(!collapsed), [collapsed, setCollapsed]);

  if (sessions.length === 0) return null;

  return (
    <section className={`workspace-sidebar__seat ${className}`} aria-label={label}>
      <button
        type="button"
        className="list-section-label session-list-section-toggle workspace-sidebar__seat-label"
        onClick={toggle}
        aria-expanded={!collapsed}
        aria-controls={rowsId}
      >
        <ChevronDown
          size={13}
          className="session-list-section-chevron"
          aria-hidden="true"
        />
        {icon}
        {label}
        <span className="text-muted-foreground/60">· {sessions.length}</span>
      </button>
      <div
        id={rowsId}
        className="session-list-section-content"
        data-collapsed={collapsed || undefined}
        aria-hidden={collapsed || undefined}
        inert={collapsed}
      >
        <div className="session-list-section-rows">
          <div className="workspace-sidebar__sessions workspace-sidebar__seat-rows">
            {sessions.map((session) => {
              const node: SessionTreeNode = {
                session,
                depth: 0,
                children: [],
                expanded: false,
              };
              return (
                <SessionTreeItem
                  key={session.id}
                  node={node}
                  isSelected={session.id === selectedId}
                  onSelect={() => onSelect(session)}
                  onToggleExpand={() => undefined}
                  onDelete={
                    onArchive ? () => onArchive(session) : undefined
                  }
                  onTogglePin={() => onTogglePin(session)}
                  onSessionAction={onSessionAction}
                />
              );
            })}
          </div>
        </div>
      </div>
    </section>
  );
}
