import clsx from "clsx";
import { memo, type ReactNode } from "react";
import { Tooltip } from "@/shared/ui/ui/Tooltip";
import type { ToolbarIcon } from "./toolbarNavItems";

export interface ToolbarIconButtonProps {
  icon: ToolbarIcon;
  label: string;
  onClick: () => void;
  
  pressed?: boolean;
  
  expanded?: boolean;
  disabled?: boolean;
  className?: string;
  
  badge?: ReactNode;
}





export const ToolbarIconButton = memo(function ToolbarIconButton({
  icon: Icon,
  label,
  onClick,
  pressed,
  expanded,
  disabled = false,
  className,
  badge,
}: ToolbarIconButtonProps) {
  return (
    <Tooltip content={label}>
      <button
        type="button"
        className={clsx("wh-btn", (pressed || expanded) && "active", className)}
        aria-label={label}
        aria-pressed={pressed}
        aria-expanded={expanded}
        disabled={disabled}
        onClick={onClick}
      >
        <Icon size={16} aria-hidden="true" />
        {badge}
      </button>
    </Tooltip>
  );
});
