import { useState, useSyncExternalStore } from 'react'
import './computer-use-settings.css'
import { openComputerUsePermission } from '../useComputerUseStatus'
import { acquirePoller } from '../../../shared/core/scheduler'
import { AlertTriangle, ShieldCheck } from '@/shared/ui/icons'
import { MonitorCog } from 'lucide-react'
import { Badge } from '@/shared/ui/ui/Display'
import { SettingsCard } from './SettingsCard'
import { ComputerUsePermissionTip } from './ComputerUsePermissionTip'
import type { ComputerUseSettings as Config } from '../../../shared/contracts/project-settings'

type Status = { state: string; error: string | null }
const DEFAULT: Config = { enabled: true, strategy: 'auto', perception: 'disabled' }


const STATUS_POLL_MS = 5_000
const STATUS_POLLER_KEY = 'computer-use-status'


let driverState: Status | null = null
const statusListeners = new Set<() => void>()
let releaseStatusPoller: (() => void) | null = null

let statusGeneration = 0

function statusApi() {
  return (window as Window & { electronAPI?: { getComputerUseStatus?: () => Promise<Status> } }).electronAPI
}

function refreshDriverStatus(): void {
  const api = statusApi()
  const getStatus = api?.getComputerUseStatus
  if (!api || !getStatus) return
  const generation = statusGeneration
  void getStatus.call(api).then(
    state => {
      if (generation !== statusGeneration) return
      driverState = state
      for (const listener of statusListeners) listener()
    },
    () => {},
  )
}

function subscribeDriverStatus(listener: () => void): () => void {
  statusListeners.add(listener)
  if (statusListeners.size === 1 && statusApi()?.getComputerUseStatus) {
    refreshDriverStatus()
    releaseStatusPoller = acquirePoller(STATUS_POLLER_KEY, STATUS_POLL_MS, refreshDriverStatus, { onResume: refreshDriverStatus })
  }
  return () => {
    if (!statusListeners.delete(listener)) return
    if (statusListeners.size > 0) return
    releaseStatusPoller?.()
    releaseStatusPoller = null
    
    statusGeneration += 1
    driverState = null
  }
}

function driverStatusSnapshot(): Status | null {
  return driverState
}

type DriverTone = 'ready' | 'pending' | 'danger' | 'muted'

function driverStatus(state: string | undefined, zh: boolean): { label: string; tone: DriverTone } {
  switch (state) {
    case 'ready': return { label: zh ? '已就绪' : 'Ready', tone: 'ready' }
    case 'starting': return { label: zh ? '启动中' : 'Starting', tone: 'pending' }
    case 'restarting': return { label: zh ? '重启中' : 'Restarting', tone: 'pending' }
    case 'stopped': return { label: zh ? '已停止' : 'Stopped', tone: 'muted' }
    case 'unavailable': return { label: zh ? '不可用' : 'Unavailable', tone: 'danger' }
    default: return { label: zh ? '非桌面应用' : 'Not in desktop app', tone: 'muted' }
  }
}

export function ComputerUseSettings({ value, onSave, locale, globalEnabled = false }: {
  value?: Config
  globalEnabled?: boolean
  onSave: (value: Config) => Promise<unknown>
  locale: string
}) {
  const zh = locale.startsWith('zh')
  const current = value ?? DEFAULT
  const status = useSyncExternalStore(subscribeDriverStatus, driverStatusSnapshot, () => null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const statusView = globalEnabled && current.enabled ? driverStatus(status?.state, zh) : { label: zh ? '已关闭' : 'Off', tone: 'muted' }
  const permissionIssue = globalEnabled && current.enabled && /Accessibility|Screen Recording|permission/i.test(status?.error ?? '')

  async function save(next: Config) {
    setSaving(true)
    setError(null)
    try { await onSave(next) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setSaving(false) }
  }

  return (
    <SettingsCard title={zh ? '电脑操作' : 'Computer Use'} badge={<Badge size="sm" tone="accent">Beta</Badge>} description={zh ? '项目许可受全局总开关控制。' : 'Project access requires the global switch to be enabled.'}>
      <div className="computer-use-settings computer-use-settings--compact">
        <div className="computer-use-overview" role="status" aria-live="polite">
          <div className="computer-use-overview__icon" aria-hidden="true"><MonitorCog size={20} strokeWidth={1.8} /></div>
          <div className="computer-use-overview__copy">
            <div className="computer-use-overview__topline">
              <span className="computer-use-overview__eyebrow">{zh ? '项目覆盖' : 'Project override'}</span>
              <span className={`computer-use-status computer-use-status--${statusView.tone}`}><span className="computer-use-status__dot" aria-hidden="true" />{statusView.label}</span>
            </div>
            <p>{!globalEnabled ? (zh ? '全局总开关已关闭，此项目不可使用电脑操作。' : 'The global switch is off. Computer Use is unavailable to this project.') : (zh ? '此项目可单独禁用电脑操作或调整操作偏好。' : 'Disable access or customize preferences for this project.')}</p>
          </div>
        </div>

        {!globalEnabled ? <a className="computer-use-link" href="/settings?section=computerUse">{zh ? '前往全局电脑操作设置 ↗' : 'Open global Computer Use settings ↗'}</a> : null}

        {permissionIssue ? (
          <div className="computer-use-alert" data-error-toast-tone="warning" role="alert">
            <div className="computer-use-alert__icon" aria-hidden="true"><AlertTriangle size={17} /></div>
            <div className="computer-use-alert__copy">
              <strong>{zh ? '需要桌面权限' : 'Desktop permissions required'}</strong>
              <p>{zh ? '请通过链接设置设备控制和数据访问（旧版称辅助功能）及屏幕录制权限。' : 'Computer Use needs Accessibility and Screen Recording access to control the desktop.'}</p>
              <ComputerUsePermissionTip
                zh={zh}
                onOpenPermission={target => { void openComputerUsePermission(target).catch(err => setError(String(err))) }}
              />
            </div>
          </div>
        ) : null}

        <section className="computer-use-panel" aria-labelledby="computer-use-project-heading">
          <div className="computer-use-panel__header">
            <div>
              <h3 id="computer-use-project-heading">{zh ? '项目设置' : 'Project settings'}</h3>
            </div>
            <ShieldCheck size={18} aria-hidden="true" />
          </div>
          <div className="computer-use-rows">
            <label className="computer-use-row computer-use-row--toggle">
              <span className="computer-use-field-copy"><span className="computer-use-field-title">{zh ? '允许此项目使用电脑操作' : 'Allow Computer Use in this project'}</span><span className="computer-use-field-description">{zh ? '允许代理在此项目中观察并操作桌面。' : 'Allow agents to observe and operate the desktop in this project.'}</span></span>
              <span className="computer-use-control"><input className="computer-use-switch" type="checkbox" checked={globalEnabled && current.enabled} disabled={saving || !globalEnabled} onChange={e => void save({ ...current, enabled: e.target.checked })} /></span>
            </label>
            <label className="computer-use-row">
              <span className="computer-use-field-copy"><span className="computer-use-field-title">{zh ? '策略' : 'Strategy'}</span></span>
              <span className="computer-use-control"><select className="computer-use-select" aria-label={zh ? '电脑操作策略' : 'Computer Use strategy'} value={current.strategy} disabled={saving || !globalEnabled || !current.enabled} onChange={e => void save({ ...current, strategy: e.target.value as Config['strategy'] })}><option value="auto">{zh ? '自动（Direct Cua）' : 'Auto (Direct Cua)'}</option><option value="direct">Direct Cua</option><option value="jev" disabled={!current.jev?.enabled}>{zh ? 'Jev 辅助' : 'Jev assisted'}</option></select></span>
            </label>
          </div>
        </section>

        <section className="computer-use-panel computer-use-panel--advanced" aria-labelledby="computer-use-project-jev-heading">
          <div className="computer-use-panel__header">
            <div>
              <div className="computer-use-panel__title-row"><h3 id="computer-use-project-jev-heading">{zh ? 'Jev 辅助' : 'Jev assistance'}</h3><span className="computer-use-chip">{zh ? '可选' : 'Optional'}</span></div>
              <p>{zh ? '项目级开关会覆盖全局 Jev 配置。' : 'The project-level switch overrides the global Jev configuration.'}</p>
            </div>
            <input className="computer-use-switch" type="checkbox" checked={current.jev?.enabled ?? false} disabled={saving} aria-label={zh ? '启用 Jev 辅助' : 'Enable Jev assistance'} onChange={e => void save({ ...current, jev: { ...current.jev, enabled: e.target.checked, fallback: current.jev?.fallback ?? 'fail_closed' }, strategy: !e.target.checked && current.strategy === 'jev' ? 'auto' : current.strategy })} />
          </div>
          {current.jev?.enabled ? (
            <div className="computer-use-rows">
              <label className="computer-use-row">
                <span className="computer-use-field-copy"><span className="computer-use-field-title">{zh ? '失败时的处理' : 'Failure behavior'}</span></span>
                <span className="computer-use-control"><select className="computer-use-select" aria-label={zh ? 'Jev 失败策略' : 'Jev failure policy'} value={current.jev.fallback} disabled={saving} onChange={e => void save({ ...current, jev: { ...current.jev!, fallback: e.target.value as 'direct' | 'fail_closed' } })}><option value="fail_closed">{zh ? '停止操作' : 'Stop actions'}</option><option value="direct">{zh ? '允许直接使用 Cua' : 'Allow Direct Cua'}</option></select></span>
              </label>
            </div>
          ) : <p className="computer-use-panel__empty">{zh ? '开启后可在项目级别配置失败策略。' : 'Enable Jev to configure failure behavior for this project.'}</p>}
        </section>

        {error ? <div className="computer-use-form-error" role="alert"><AlertTriangle size={15} aria-hidden="true" />{error}</div> : null}
      </div>
    </SettingsCard>
  )
}
