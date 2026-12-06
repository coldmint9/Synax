import { create } from 'zustand'
import { getApiOrigin } from '../../adapters/transport/originConfig'
import { useNotificationStore } from '../state/notificationStore'
import { setRuntimeConnectivityQuiet } from './motionPacing'

export const API_CONNECTIVITY_NOTIFICATION_ID = 'api-connectivity'

const HEALTH_PATH = '/api/health'






const STARTUP_GRACE_MS = 15_000

const FAILURE_THRESHOLD = 3

const HEARTBEAT_MS = 10_000





const HIDDEN_IDLE_HEARTBEAT_MS = 60_000

let busyProbe: () => boolean = () => false

export function setApiHeartbeatBusyProbe(probe: () => boolean): void {
  busyProbe = probe
}
function heartbeatDelay(): number {
  if (typeof document === 'undefined' || document.visibilityState !== 'hidden') return HEARTBEAT_MS
  try {
    return busyProbe() ? HEARTBEAT_MS : HIDDEN_IDLE_HEARTBEAT_MS
  } catch {
    return HEARTBEAT_MS
  }
}

const RECOVERY_PROBE_MS = 2_000
const RECOVERY_PROBE_MAX_MS = 10_000

const PROBE_TIMEOUT_MS = 10_000

const DESKTOP_PROBE_TIMEOUT_MS = PROBE_TIMEOUT_MS + 5_000


const loadedAt = Date.now()

export type ApiReachability = 'unknown' | 'reachable' | 'degraded' | 'unreachable'

type ApiRecoveryListener = () => void
const apiRecoveryListeners = new Set<ApiRecoveryListener>()


export function onApiRecovery(listener: ApiRecoveryListener): () => void {
  apiRecoveryListeners.add(listener)
  return () => apiRecoveryListeners.delete(listener)
}

interface ApiConnectivityState {
  browserOnline: boolean
  apiReachable: ApiReachability
  failureCount: number
  lastCheckedAt: number | null
  recoveryVersion: number

  setBrowserOnline: (online: boolean) => void
  markFailure: (confirmed?: boolean) => void
  markSuccess: (resumed?: boolean) => void
  
  isDisconnected: () => boolean
}

export const useApiConnectivityStore = create<ApiConnectivityState>((set, get) => ({
  browserOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
  apiReachable: 'unknown',
  failureCount: 0,
  lastCheckedAt: null,
  recoveryVersion: 0,

  setBrowserOnline: (online) => {
    set({ browserOnline: online })
    if (!online) get().markFailure(false)
  },

  




  markFailure: (confirmed = false) => {
    set(s => {
      const failureCount = s.failureCount + 1
      const warmingUp = Date.now() - loadedAt < STARTUP_GRACE_MS
      const latched = s.apiReachable === 'unreachable' ||
        (confirmed && !warmingUp && failureCount >= FAILURE_THRESHOLD)
      return {
        apiReachable: latched ? 'unreachable' : 'degraded',
        failureCount,
        lastCheckedAt: Date.now(),
      }
    })
  },

  isDisconnected: () => get().apiReachable === 'unreachable',

  markSuccess: (_resumed = false) => {
    const previousReachability = get().apiReachable
    const wasUnreachable = ['unreachable', 'degraded'].includes(previousReachability)
    const resumed = _resumed
    set(s => ({
      apiReachable: 'reachable',
      failureCount: 0,
      lastCheckedAt: Date.now(),
      recoveryVersion: s.recoveryVersion + (wasUnreachable || resumed ? 1 : 0),
    }))
    if (wasUnreachable) {
      useNotificationStore.getState().dismiss(API_CONNECTIVITY_NOTIFICATION_ID)
      queueMicrotask(() => {
        for (const listener of apiRecoveryListeners) listener()
      })
    }
  },
}))

export { createOfflineError, isOfflineError } from './appError'






export function notifyConnectivityFailure(_message: string, _bump = true): void {}

let pendingProbe: Promise<boolean> | null = null
let resumeRequested = false

export function probeApiHealth(resumed = false): Promise<boolean> {
  resumeRequested ||= resumed
  if (!pendingProbe) {
    pendingProbe = runHealthProbe().finally(() => {
      pendingProbe = null
      resumeRequested = false
    })
  }
  return pendingProbe
}

function settleProbe(ok: boolean): boolean {
  const store = useApiConnectivityStore.getState()
  if (ok) {
    store.markSuccess(resumeRequested && store.apiReachable !== 'reachable')
    return true
  }
  store.markFailure(true)
  return false
}







function desktopHealthCheck(): Promise<boolean> | null {
  if (typeof window === 'undefined') return null
  const check = (window as Window & {
    electronAPI?: { checkApiHealth?: () => Promise<boolean> }
  }).electronAPI?.checkApiHealth
  if (typeof check !== 'function') return null
  return new Promise<boolean>(resolve => {
    const timer = setTimeout(() => resolve(false), DESKTOP_PROBE_TIMEOUT_MS)
    check()
      .then(ok => resolve(ok === true), () => resolve(false))
      .finally(() => clearTimeout(timer))
  })
}

async function runHealthProbe(): Promise<boolean> {
  const desktop = desktopHealthCheck()
  if (desktop) return settleProbe(await desktop)
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS)
  try {
    const resp = await fetch(`${getApiOrigin()}${HEALTH_PATH}`, {
      method: 'GET',
      signal: controller.signal,
      cache: 'no-store',
    })
    return settleProbe(resp.ok)
  } catch {
    return settleProbe(false)
  } finally {
    clearTimeout(timer)
  }
}

let monitorStarted = false
let probeTimer: ReturnType<typeof setTimeout> | null = null

export function startApiConnectivityMonitor(): () => void {
  if (monitorStarted || typeof window === 'undefined') return () => {}
  monitorStarted = true

  
  
  
  const updateMotion = () => {
    const state = useApiConnectivityStore.getState()
    setRuntimeConnectivityQuiet(
      document.hidden || !state.browserOnline || state.apiReachable === 'unreachable',
    )
  }
  const stopMotion = useApiConnectivityStore.subscribe(updateMotion)
  document.addEventListener('visibilitychange', updateMotion)
  updateMotion()
  const store = useApiConnectivityStore.getState()
  let lastTickAt = Date.now()
  let lastResumeAt = -Infinity
  let attempts = 0
  let stopped = false

  const onResume = (): Promise<boolean> | undefined => {
    store.setBrowserOnline(navigator.onLine)
    if (Date.now() - lastResumeAt < 1000) return undefined
    lastResumeAt = Date.now()
    return probeApiHealth(true)
  }
  const onVisibility = () => {
    if (document.visibilityState === 'visible') void onResume()
  }
  const onOffline = () => {
    store.setBrowserOnline(false)
    void probeApiHealth()
  }

  window.addEventListener('online', onResume)
  window.addEventListener('offline', onOffline)
  window.addEventListener('focus', onResume)
  window.addEventListener('pageshow', onResume)
  document.addEventListener('visibilitychange', onVisibility)

  
  const delayAfterProbe = () => {
    if (useApiConnectivityStore.getState().apiReachable === 'reachable') {
      attempts = 0
      return heartbeatDelay()
    }
    attempts += 1
    return Math.min(RECOVERY_PROBE_MS * 2 ** Math.min(attempts - 1, 3), RECOVERY_PROBE_MAX_MS)
  }

  const schedule = (delay: number) => {
    if (stopped) return
    if (probeTimer) clearTimeout(probeTimer)
    probeTimer = setTimeout(() => void tick(), delay)
  }

  
  const stopDegradedProbe = useApiConnectivityStore.subscribe((state, previous) => {
    if (state.apiReachable === 'reachable' || state.apiReachable === previous.apiReachable) return
    schedule(RECOVERY_PROBE_MS)
  })

  const tick = async () => {
    probeTimer = null
    if (stopped) return
    const now = Date.now()
    
    const wasSuspended = now - lastTickAt > HEARTBEAT_MS * 2
    lastTickAt = now
    if (document.visibilityState !== 'hidden') {
      if (wasSuspended) await onResume()
      else if (useApiConnectivityStore.getState().apiReachable !== 'reachable') await probeApiHealth()
    }
    schedule(delayAfterProbe())
  }

  void probeApiHealth()
  schedule(HEARTBEAT_MS)

  return () => {
    stopped = true
    if (probeTimer) clearTimeout(probeTimer)
    probeTimer = null
    stopDegradedProbe()
    stopMotion()
    document.removeEventListener('visibilitychange', updateMotion)
    setRuntimeConnectivityQuiet(false)
    window.removeEventListener('online', onResume)
    window.removeEventListener('offline', onOffline)
    window.removeEventListener('focus', onResume)
    window.removeEventListener('pageshow', onResume)
    document.removeEventListener('visibilitychange', onVisibility)
    monitorStarted = false
  }
}
