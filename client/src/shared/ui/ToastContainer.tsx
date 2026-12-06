import { Toast } from '@animate-ui/react/primitives/base-ui/toast'
import { AlertCircle, AlertTriangle, Archive, CheckCircle2, Info, X } from '@/shared/ui/icons'
import {
  useNotificationStore,
  type NotificationAction,
  type NotificationType,
} from '../state/notificationStore'
import { MAX_VISIBLE_TOASTS, useNotificationToasts } from './notifications/useNotificationToasts'

type ToastItem = ReturnType<typeof Toast.useToastManager>['toasts'][number]

const ICONS: Record<NotificationType, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  error: AlertCircle,
  warning: AlertTriangle,
}

const ICON_STYLES: Record<NotificationType, string> = {
  info: 'text-info',
  success: 'text-success',
  error: 'text-danger',
  warning: 'text-warning',
}


const VARIANT_STYLES: Record<NonNullable<NotificationAction['variant']>, string> = {
  default: 'text-primary hover:text-primary/80',
  primary: 'text-success hover:text-success',
  danger: 'text-destructive hover:text-destructive/80',
}





const TOAST_CLASS =
  'absolute inset-x-0 top-0 rounded-xl border border-black/10 bg-card text-card-foreground shadow-overlay outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring dark:border-white/15'

const CONTENT_CLASS =
  'flex items-start gap-2 px-3 py-2 [&[data-behind]:not([data-expanded])]:opacity-0'

function notificationTypeOf(type: string | undefined): NotificationType {
  return type === 'success' || type === 'error' || type === 'warning' ? type : 'info'
}





export function ToastContainer() {
  return (
    <Toast.Provider limit={MAX_VISIBLE_TOASTS} progressBar={false}>
      <NotificationToastBridge />
      <Toast.Portal>
        <Toast.Viewport
          data-synax-toast="container"
          aria-label="通知"
          className="fixed left-1/2 top-14 z-[100] w-[340px] max-w-[calc(100vw-24px)] -translate-x-1/2"
        >
          <ToastStack />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  )
}

function NotificationToastBridge() {
  useNotificationToasts()
  return null
}

function ToastStack() {
  const { toasts } = Toast.useToastManager()
  return toasts.map((toast, index) => (
    
    <ToastRow key={toast.id} toast={toast} depth={toasts.length - index} />
  ))
}

function ToastRow({ toast, depth }: { toast: ToastItem; depth: number }) {
  const dismiss = useNotificationStore(state => state.dismiss)
  
  const notification = useNotificationStore(state =>
    state.notifications.find(entry => entry.id === toast.id),
  )
  const type = notificationTypeOf(toast.type)
  const Icon = notification?.layout === 'archive' ? Archive : ICONS[type]
  const actions = notification?.actions
  const singleAction = notification?.action

  const run = (action: NotificationAction) => {
    action.onClick()
    dismiss(toast.id)
  }

  return (
    <Toast.Root
      toast={toast}
      swipeDirection="up"
      data-synax-toast="item"
      style={{ zIndex: depth }}
      className={TOAST_CLASS}
    >
      <Toast.Content className={CONTENT_CLASS}>
        <span
          data-slot="toast-icon"
          aria-hidden="true"
          className={`mt-0.5 shrink-0 ${ICON_STYLES[type]}`}
        >
          <Icon size={14} />
        </span>
        <div className="min-w-0 flex-1">
          <Toast.Title className="line-clamp-3 break-words text-xs font-normal leading-5 text-inherit">
            {toast.title}
          </Toast.Title>
          {toast.description ? (
            <Toast.Description
              title={String(toast.description)}
              className="mt-0.5 line-clamp-2 break-words text-[10px] leading-4 text-muted-foreground"
            >
              {toast.description}
            </Toast.Description>
          ) : null}
          {actions?.length ? (
            <div className="mt-1.5 flex items-center gap-3">
              {actions.map((action, index) => (
                <button
                  key={index}
                  type="button"
                  onClick={() => run(action)}
                  className={`text-[11px] font-medium transition-colors ${VARIANT_STYLES[action.variant ?? 'default']}`}
                >
                  {action.label}
                </button>
              ))}
            </div>
          ) : singleAction ? (
            <button
              type="button"
              onClick={() => run(singleAction)}
              className="mt-1.5 text-[11px] font-medium text-primary transition-colors hover:text-primary/80"
            >
              {singleAction.label} →
            </button>
          ) : null}
        </div>
        <Toast.Close
          aria-label="关闭通知"
          className="shrink-0 rounded-md p-0.5 text-muted-foreground/70 transition-colors hover:text-foreground"
        >
          <X size={12} />
        </Toast.Close>
      </Toast.Content>
    </Toast.Root>
  )
}
