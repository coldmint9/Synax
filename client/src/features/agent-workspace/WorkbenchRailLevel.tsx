import { ChevronDown } from "lucide-react";
import { useId, type ReactNode } from "react";
import { useSeatCollapsed } from "./seatDisclosure";


export const RAIL_LEVEL_STORAGE_KEYS = {
  projects: "synax-workbench-projects-collapsed",
  flowBots: "synax-workbench-flow-bots-collapsed",
} as const;

interface Props {
  label: string;
  storageKey: string;
  testId?: string;
  collapsedIndicator?: ReactNode;
  children: ReactNode;
}





export function WorkbenchRailLevel({
  label,
  storageKey,
  testId,
  collapsedIndicator,
  children,
}: Props) {
  const rowsId = useId();
  const [collapsed, setCollapsed] = useSeatCollapsed(storageKey);

  return (
    <section
      className="workspace-sidebar__level"
      data-testid={testId}
      aria-label={label}
    >
      <button
        type="button"
        className="workspace-sidebar__level-label"
        aria-expanded={!collapsed}
        aria-controls={rowsId}
        onClick={() => setCollapsed(!collapsed)}
      >
        {label}
        {collapsed && collapsedIndicator}
        <ChevronDown
          size={11}
          aria-hidden="true"
          className="workspace-sidebar__level-disclosure"
        />
      </button>
      <div id={rowsId} hidden={collapsed} aria-hidden={collapsed || undefined}>
        {collapsed ? null : children}
      </div>
    </section>
  );
}
