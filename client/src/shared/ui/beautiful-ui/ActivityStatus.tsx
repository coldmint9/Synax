
import { Archive, Check, Clock3, LoaderCircle, X, type IconComponent } from '@/shared/ui/icons'
import { Ban, Circle, ShieldAlert } from 'lucide-react'
import { useLocale } from '../../hooks/useLocale'
import type { I18nKey } from '../../lib/i18n'

const STATES: Record<string, { icon: IconComponent; label: I18nKey; tone: string }> = {
  running: { icon: LoaderCircle, label: 'activityStatusRunning', tone: 'active' },
  stopping: { icon: LoaderCircle, label: 'activityStatusRunning', tone: 'active' },
  completed: { icon: Check, label: 'activityStatusCompleted', tone: 'success' },
  failed: { icon: X, label: 'activityStatusFailed', tone: 'danger' },
  denied: { icon: ShieldAlert, label: 'activityStatusDenied', tone: 'warning' },
  waiting_permission: { icon: ShieldAlert, label: 'activityStatusPermission', tone: 'warning' },
  waiting_input: { icon: Clock3, label: 'activityStatusInput', tone: 'warning' },
  interrupted: { icon: Ban, label: 'activityStatusInterrupted', tone: 'warning' },
  cancelled: { icon: Ban, label: 'activityStatusCancelled', tone: 'muted' },
  blocked: { icon: Clock3, label: 'activityStatusBlocked', tone: 'muted' },
  compacted: { icon: Archive, label: 'activityStatusCompacted', tone: 'muted' },
  queued: { icon: Clock3, label: 'activityStatusQueued', tone: 'muted' },
  pending: { icon: Circle, label: 'activityStatusPending', tone: 'muted' },
  idle: { icon: Circle, label: 'activityStatusIdle', tone: 'muted' },
}

export function ActivityStatus({ status, compact = false, label }: { status: string; compact?: boolean; label?: string }) {
  const { t } = useLocale()
  const state = STATES[status]
  const Icon = state?.icon ?? Circle
  const text = label ?? (state ? t(state.label) : status)

  return (
    <span
      className="bui-status"
      data-tone={state?.tone ?? 'muted'}
      data-state={status}
      data-compact={compact || undefined}
      title={text}
      aria-label={compact ? text : undefined}
    >
      <Icon size={12} strokeWidth={1.8} aria-hidden="true" className={status === 'running' || status === 'stopping' ? 'bui-status-spinner' : undefined} />
      {!compact && <span>{text}</span>}
    </span>
  )
}
