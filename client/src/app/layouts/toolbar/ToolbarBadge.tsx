import clsx from "clsx";
import { forwardRef, memo, type HTMLAttributes } from "react";

export interface ToolbarBadgeProps
  extends Omit<HTMLAttributes<HTMLSpanElement>, "children" | "aria-hidden"> {
  
  count?: number;
  
  dot?: boolean;
  
  status?: string;
  
  tone?: "accent" | "attention";
}





export const ToolbarBadge = memo(
  forwardRef<HTMLSpanElement, ToolbarBadgeProps>(function ToolbarBadge(
    { count = 0, dot = false, status, tone = "accent", className, ...props },
    ref,
  ) {
    if (!dot && count <= 0) return null;
    return (
      <span
        {...props}
        ref={ref}
        aria-hidden="true"
        data-status={status}
        className={clsx(
          "wh-badge",
          dot ? "wh-badge--dot" : "wh-badge--count",
          tone === "attention" && "wh-badge--attention",
          className,
        )}
      >
        {dot ? null : count > 99 ? "99+" : count}
      </span>
    );
  }),
);
