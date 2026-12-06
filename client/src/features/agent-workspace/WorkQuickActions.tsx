import { Menu } from "lucide-react";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import { useLocale } from "../../shared/hooks/useLocale";
import { SessionToolbarActionsContent } from "./SessionToolbarPortal";


export function WorkQuickActions({
  expanded,
  onToggle,
  controlsId,
}: {
  expanded: boolean;
  onToggle: () => void;
  controlsId: string;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  const label = expanded
    ? zh
      ? "收起工作组件"
      : "Collapse work widgets"
    : zh
      ? "展开工作组件"
      : "Expand work widgets";
  return (
    <SessionToolbarActionsContent>
      <Tooltip content={label}>
        <button
          type="button"
          className={`wh-btn ${expanded ? "active" : ""}`}
          onClick={onToggle}
          aria-label={label}
          aria-expanded={expanded}
          aria-controls={controlsId}
        >
          <Menu size={16} aria-hidden="true" />
        </button>
      </Tooltip>
    </SessionToolbarActionsContent>
  );
}
