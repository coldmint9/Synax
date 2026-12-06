import { useCallback, useRef } from "react";
import { Bell } from "@/shared/ui/icons";
import {
  Popover,
  PopoverButton,
  PopoverPanel,
} from "@/shared/ui/ui/Popover";
import { useNotificationStore } from "../../state/notificationStore";
import { NotificationPanel } from "./NotificationPanel";

export function NotificationBell() {
  const unreadCount = useNotificationStore((s) => s.unreadCount);

  return (
    <Popover>
      <PopoverButton aria-label="通知" className="wh-btn relative">
        <Bell size={14} />
        {unreadCount > 0 && (
          <span className="absolute -top-0.5 -right-0.5 flex h-3.5 min-w-3.5 items-center justify-center rounded-full bg-destructive px-1 text-[9px] font-medium text-destructive-foreground">
            {unreadCount > 99 ? "99+" : unreadCount}
          </span>
        )}
      </PopoverButton>
      <PopoverPanel
        anchor={{ to: "bottom", gap: 8, padding: 8 }}
        focus
        role="dialog"
        aria-label="通知"
      >
        <NotificationContent />
      </PopoverPanel>
    </Popover>
  );
}


function NotificationContent() {
  const unreadCount = useNotificationStore((s) => s.unreadCount);
  const count = useNotificationStore((s) => s.notifications.length);
  const lastCounts = useRef<{ unread: number; total: number } | null>(null);

  
  
  
  
  const keepFocus = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node) return;
      const previous = lastCounts.current;
      lastCounts.current = { unread: unreadCount, total: count };
      if (!previous) return;
      if (previous.unread === unreadCount && previous.total === count) return;
      if (document.activeElement === document.body) node.focus();
    },
    [unreadCount, count],
  );

  return <div ref={keepFocus} tabIndex={-1} className="outline-none"><NotificationPanel /></div>;
}
