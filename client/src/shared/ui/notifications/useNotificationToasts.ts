import { useCallback, useRef, useSyncExternalStore } from 'react'
import { Toast } from '@animate-ui/react/primitives/base-ui/toast'
import { useNotificationStore, type Notification } from '../../state/notificationStore'


export const MAX_VISIBLE_TOASTS = 3


const DEFAULT_TOAST_TIMEOUT = 5000


function toastSignature(notification: Notification): string {
  return [
    notification.type,
    notification.message,
    notification.detail ?? '',
    notification.duration ?? DEFAULT_TOAST_TIMEOUT,
  ].join('\u0000')
}

function toastOptions(notification: Notification) {
  return {
    title: notification.message,
    description: notification.detail,
    type: notification.type,
    timeout: notification.duration ?? DEFAULT_TOAST_TIMEOUT,
    priority: notification.type === 'error' ? ('high' as const) : ('low' as const),
  }
}


function dismissIfVisible(id: string): void {
  const store = useNotificationStore.getState()
  const current = store.notifications.find(notification => notification.id === id)
  if (current?.visible) store.dismiss(id)
}

type ToastManager = ReturnType<typeof Toast.useToastManager>









function syncToastStack(
  notifications: readonly Notification[],
  shown: Map<string, string>,
  add: ToastManager['add'],
  close: ToastManager['close'],
): void {
  const wanted = new Map<string, Notification>()
  for (const notification of notifications) {
    if (notification.visible) wanted.set(notification.id, notification)
  }

  for (const id of [...shown.keys()]) {
    if (wanted.has(id)) continue
    shown.delete(id)
    close(id)
  }

  for (const [id, notification] of wanted) {
    const signature = toastSignature(notification)
    if (shown.get(id) === signature) continue
    shown.set(id, signature)
    
    add({ ...toastOptions(notification), id, onClose: () => dismissIfVisible(id) })
  }
}


function notificationsSnapshot(): Notification[] {
  return useNotificationStore.getState().notifications
}








export function useNotificationToasts(): void {
  const { add, close } = Toast.useToastManager()
  const shown = useRef(new Map<string, string>())

  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      syncToastStack(useNotificationStore.getState().notifications, shown.current, add, close)
      return useNotificationStore.subscribe(state => {
        syncToastStack(state.notifications, shown.current, add, close)
        onStoreChange()
      })
    },
    [add, close],
  )

  useSyncExternalStore(subscribe, notificationsSnapshot, notificationsSnapshot)
}
