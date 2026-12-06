import { useCallback, useRef, useSyncExternalStore } from "react";
import { useShellStore } from "../state/shellStore";
import { useNotificationStore } from "../state/notificationStore";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { subscribe } from "../../adapters/transport/runtimeEventBus";
import {
  desktopNotificationBridge,
  notificationKind,
  notificationMarker,
  quietSessionNotification,
  sessionNotificationPayload,
  SessionNotificationTracker,
  validNotificationTarget,
  type SessionNotificationTarget,
  type SessionNotificationPayload,
} from "../lib/notifications/sessionNotifications";


const tracker = new SessionNotificationTracker();
const browserNotices = new Map<string, Notification>();
function dismiss(sessionId: string): void {
  desktopNotificationBridge()?.dismissDesktopNotification(sessionId);
  const notice = browserNotices.get(sessionId);
  browserNotices.delete(sessionId);
  notice?.close();
}
async function sendNotification(
  payload: SessionNotificationPayload,
  onOpen: (target: SessionNotificationTarget) => void,
): Promise<void> {
  if (!useShellStore.getState().preferences.notifications) return;
  const native = desktopNotificationBridge();
  if (native) {
    await native.showDesktopNotification(payload);
    return;
  }
  
  
  
  if (document.hasFocus()) return;
  
  if (typeof Notification === "undefined" || Notification.permission !== "granted")
    return;
  dismiss(payload.sessionId);
  const notice = new Notification(payload.title, {
    body: payload.body,
    icon: "/synax-icon.png",
    tag: payload.id,
    
    silent: false,
  });
  browserNotices.set(payload.sessionId, notice);
  notice.onclick = () => {
    if (
      !useShellStore.getState().preferences.notifications ||
      browserNotices.get(payload.sessionId) !== notice
    )
      return;
    window.focus();
    onOpen(payload);
    dismiss(payload.sessionId);
  };
  notice.onclose = () => {
    if (browserNotices.get(payload.sessionId) === notice)
      browserNotices.delete(payload.sessionId);
  };
  if (browserNotices.size > 64) dismiss(browserNotices.keys().next().value!);
}


const noSnapshot = () => null;

interface NotificationSettings {
  enabled: boolean;
  locale: "zh" | "en";
}

function readSettings(): NotificationSettings {
  const { notifications, locale } = useShellStore.getState().preferences;
  return { enabled: notifications, locale };
}







function syncSettings(
  { enabled, locale }: NotificationSettings,
  turnedOn: boolean,
): void {
  const native = desktopNotificationBridge();
  native?.setDesktopNotificationsEnabled(enabled, locale);
  if (!enabled) for (const id of browserNotices.keys()) dismiss(id);
  
  if (!native && enabled && turnedOn) {
    const zh = useShellStore.getState().preferences.locale === "zh";
    if (
      typeof Notification === "undefined" ||
      Notification.permission === "denied"
    ) {
      useShellStore.getState().setNotifications(false);
      useNotificationStore
        .getState()
        .push({
          type: "warning",
          duration: 5000,
          message: zh
            ? "浏览器通知不可用，请检查浏览器的通知权限。"
            : "Browser notifications are unavailable. Check the browser's notification permissions.",
        });
    } else if (Notification.permission === "default") {
      void Notification.requestPermission()
        .then((permission) => {
          if (permission !== "granted")
            useShellStore.getState().setNotifications(false);
        })
        .catch(() => useShellStore.getState().setNotifications(false));
    }
  }
}

export function useDesktopNotification(
  onOpenSession: (target: SessionNotificationTarget) => void,
) {
  const onOpen = useRef(onOpenSession);
  onOpen.current = onOpenSession;

  const subscribeNativeOpen = useCallback(() => {
    const native = desktopNotificationBridge();
    if (!native) return () => {};
    return native.onDesktopNotificationOpen((target) => {
      if (
        validNotificationTarget(target) &&
        useShellStore.getState().preferences.notifications
      )
        onOpen.current(target);
    });
  }, []);
  useSyncExternalStore(subscribeNativeOpen, noSnapshot, noSnapshot);

  
  
  const subscribeSettings = useCallback(() => {
    let previous = readSettings();
    syncSettings(previous, false);
    return useShellStore.subscribe(() => {
      const next = readSettings();
      if (next.enabled === previous.enabled && next.locale === previous.locale)
        return;
      const turnedOn = next.enabled && !previous.enabled;
      previous = next;
      syncSettings(next, turnedOn);
    });
  }, []);
  useSyncExternalStore(subscribeSettings, noSnapshot, noSnapshot);

  const subscribeSessionEvents = useCallback(() => {
    let listening = true;
    const unsubscribe = subscribe({
      events: {
        session_deleted: (event) => {
          try {
            const { sessionId } = JSON.parse(event.data);
            if (typeof sessionId !== "string") return;
            tracker.remove(sessionId);
            dismiss(sessionId);
          } catch {
          }
        },
        session_archived: (event) => {
          try {
            const { sessionId } = JSON.parse(event.data);
            if (typeof sessionId !== "string") return;
            tracker.remove(sessionId);
            dismiss(sessionId);
          } catch {
          }
        },
        session_changed: (event) => {
          let data: { sessionId?: unknown; patch?: Record<string, unknown> };
          try {
            data = JSON.parse(event.data);
          } catch {
            return;
          }
          if (
            !data ||
            typeof data.sessionId !== "string" ||
            !/^[a-zA-Z0-9_-]{1,200}$/.test(data.sessionId) ||
            !data.patch ||
            typeof data.patch !== "object"
          )
            return;
          const id = data.sessionId;
          const state = tracker.observe(id, data.patch);
          if (!state || state.handled || state.resolving) return;
          const kind = notificationKind(state.status);
          dismiss(id);
          if (!kind || !useShellStore.getState().preferences.notifications) {
            state.handled = true;
            return;
          }
          state.resolving = true;
          
          void agentRuntimeApi
            .getSession(id)
            .then(({ session }) => session)
            .catch(() =>
              useAgentSessionStore
                .getState()
                .sessions.find((session) => session.id === id),
            )
            .then(async (session) => {
              if (!listening || !tracker.isCurrent(id, state)) return;
              state.handled = true;
              if (
                !session ||
                session.id !== id ||
                session.status !== state.status ||
                !useShellStore.getState().preferences.notifications
              )
                return;
              if (
                state.marker &&
                state.marker !== notificationMarker(state.status, session)
              )
                return;
              state.marker ??= notificationMarker(state.status, session);
              if (quietSessionNotification(session, kind)) return;
              const payload = sessionNotificationPayload(
                session,
                kind,
                useShellStore.getState().preferences.locale,
                state.sequence,
              );
              if (validNotificationTarget(payload))
                await sendNotification(payload, (target) =>
                  onOpen.current(target),
                );
            })
            .catch(() => {
            })
            .finally(() => {
              state.resolving = false;
            });
        },
      },
    });
    return () => {
      listening = false;
      unsubscribe();
    };
  }, []);
  useSyncExternalStore(subscribeSessionEvents, noSnapshot, noSnapshot);
}
