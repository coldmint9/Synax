import {
  app,
  Notification,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";

import {
  SESSION_NOTIFICATION_KINDS,
  type SessionNotificationKind,
  type SessionNotificationPayload,
  type SessionNotificationTarget,
} from "../../packages/contracts/session-notifications.js";
export type { SessionNotificationKind, SessionNotificationTarget } from "../../packages/contracts/session-notifications.js";

const NOTIFICATION_KINDS = new Set<string>(SESSION_NOTIFICATION_KINDS);
const identifier = (value: unknown): value is string =>
  typeof value === "string" && /^[a-zA-Z0-9_-]{1,200}$/.test(value);
function parseNotification(value: unknown): SessionNotificationPayload | null {
  if (!value || typeof value !== "object") return null;
  const item = value as Record<string, unknown>;
  if (
    !identifier(item.projectId) ||
    !identifier(item.sessionId) ||
    typeof item.id !== "string" ||
    !item.id ||
    item.id.length > 512 ||
    !NOTIFICATION_KINDS.has(String(item.kind)) ||
    typeof item.title !== "string" ||
    !item.title.trim() ||
    typeof item.body !== "string"
  )
    return null;
  
  const clean = (text: string, limit: number) =>
    Array.from(text.replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ""))
      .slice(0, limit)
      .join("");
  return {
    id: item.id,
    projectId: item.projectId,
    sessionId: item.sessionId,
    kind: item.kind as SessionNotificationKind,
    title: clean(item.title, 120),
    body: clean(item.body, 360),
  };
}

export function isTrustedNotificationSender(
  event: IpcMainEvent | IpcMainInvokeEvent,
  window: BrowserWindow | null,
  isDev: boolean,
  webPort: string,
): boolean {
  if (
    !window ||
    window.isDestroyed() ||
    event.sender !== window.webContents ||
    event.senderFrame !== window.webContents.mainFrame
  )
    return false;
  const url = event.senderFrame?.url ?? "";
  if (url.startsWith("app://./")) return true;
  try {
    return isDev && new URL(url).origin === `http://localhost:${webPort}`;
  } catch {
    return false;
  }
}










interface ActiveNotice {
  readonly notification: Notification;
  retired: boolean;
  
  activated: boolean;
}


function isInFront(window: BrowserWindow | null): boolean {
  if (!window) return false;
  return !window.isDestroyed() && window.isFocused();
}


export class SessionNotifications {
  private enabled = false;
  private rendererReady = false;
  private seen = new Set<string>();
  private active = new Map<string, ActiveNotice>();
  private unread = new Set<string>();
  private pending: SessionNotificationTarget | null = null;

  constructor(
    private getWindow: () => BrowserWindow | null,
    private ensureWindow: () => Promise<BrowserWindow | null>,
    private icon: string,
  ) {}

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.pending = null;
      this.clearBadge();
      for (const sessionId of [...this.active.keys()]) this.dismiss(sessionId);
    }
  }

  setRendererReady(ready: boolean): void {
    this.rendererReady = ready;
    if (ready) this.deliverPending();
  }

  dismiss(sessionId: string): void {
    if (this.unread.delete(sessionId)) this.updateBadge();
    const notice = this.active.get(sessionId);
    if (!notice) return;
    this.active.delete(sessionId);
    notice.retired = true;
    notice.notification.close();
  }

  clearBadge(): void {
    this.unread.clear();
    this.updateBadge();
  }

  private updateBadge(): void {
    if (process.platform === "darwin")
      app.dock?.setBadge(this.unread.size ? String(this.unread.size) : "");
  }

  show(value: unknown): boolean {
    const payload = parseNotification(value);
    const window = this.getWindow();
    if (
      !payload ||
      !this.enabled ||
      !Notification.isSupported() ||
      this.seen.has(payload.id) ||
      isInFront(window)
    )
      return false;
    
    
    
    this.dismiss(payload.sessionId);
    try {
      const notification = new Notification({
        title: payload.title,
        body: payload.body,
        
        silent: false,
        
        
        
        ...(process.platform === "darwin"
          ? {
              actions: [{ type: "button" as const, text: "回复" }],
              sound: "default",
            }
          : { icon: this.icon }),
      });
      const target: SessionNotificationTarget = {
        projectId: payload.projectId,
        sessionId: payload.sessionId,
        kind: payload.kind,
      };
      const notice: ActiveNotice = {
        notification,
        retired: false,
        activated: false,
      };
      const remove = () => {
        if (this.active.get(payload.sessionId) === notice)
          this.active.delete(payload.sessionId);
      };
      const activate = () => {
        if (!this.enabled || notice.retired || notice.activated) return;
        notice.activated = true;
        void this.activate(target).catch(() => {
          console.warn("[notifications] Could not activate the session window");
        });
      };
      notification.on("click", activate);
      
      notification.on("action", activate);
      
      
      notification.on("close", remove);
      notification.on("failed", () => {
        const current = this.active.get(payload.sessionId) === notice;
        if (current && this.unread.delete(payload.sessionId)) this.updateBadge();
        notice.retired = true;
        remove();
        this.seen.delete(payload.id);
        console.warn("[notifications] Native notification delivery failed");
      });
      this.active.set(payload.sessionId, notice);
      
      
      this.unread.add(payload.sessionId);
      this.updateBadge();
      this.seen.add(payload.id);
      if (this.seen.size > 512)
        this.seen.delete(this.seen.values().next().value!);
      notification.show();
      
      if (this.active.size > 64) this.dismiss(this.active.keys().next().value!);
      return true;
    } catch {
      if (this.unread.delete(payload.sessionId)) this.updateBadge();
      this.active.delete(payload.sessionId);
      this.seen.delete(payload.id);
      console.warn("[notifications] Native notification unavailable");
      return false;
    }
  }

  private async activate(target: SessionNotificationTarget): Promise<void> {
    this.pending = target;
    let window = this.getWindow();
    if (!window || window.isDestroyed()) window = await this.ensureWindow();
    if (!this.enabled || !window || window.isDestroyed()) return;
    this.clearBadge();
    if (window.isMinimized()) window.restore();
    window.show();
    window.focus();
    this.deliverPending();
  }

  private deliverPending(): void {
    const window = this.getWindow();
    if (
      !this.pending ||
      !this.rendererReady ||
      !window ||
      window.isDestroyed() ||
      window.webContents.isDestroyed()
    )
      return;
    window.webContents.send("notifications:open-session", this.pending);
    this.pending = null;
  }

  dispose(): void {
    this.setEnabled(false);
    this.rendererReady = false;
    this.seen.clear();
  }
}
