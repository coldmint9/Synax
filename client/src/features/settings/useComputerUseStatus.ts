import { useCallback, useSyncExternalStore } from 'react'
import { acquirePoller } from '../../shared/core/scheduler'

export type ComputerUseStatus = { state: string; error: string | null }
export type ComputerUsePermissionTarget = 'accessibility' | 'screen-recording'
export type ComputerUsePermissions = {
  platform: string
  macOSMajorVersion: number | null
  accessibility: boolean | null
  screenRecording: boolean | null
  error: string | null
}

type ElectronComputerUseBridge = {
  getComputerUseStatus?: () => Promise<ComputerUseStatus>
  getComputerUsePermissions?: () => Promise<ComputerUsePermissions>
}

function computerUseBridge(): ElectronComputerUseBridge | undefined {
  return (window as Window & { electronAPI?: ElectronComputerUseBridge }).electronAPI
}

function createComputerUsePoll<T>(
  key: string,
  reader: (bridge: ElectronComputerUseBridge) => (() => Promise<T>) | undefined,
) {
  let snapshot: T | null = null
  let generation = 0
  const listeners = new Set<() => void>()

  function refresh() {
    const current = generation
    const api = computerUseBridge()
    if (!api) return
    void reader(api)?.call(api).then(next => {
      if (current !== generation || next === snapshot) return
      snapshot = next
      for (const listener of [...listeners]) listener()
    }).catch(() => {})
  }

  return {
    refresh,
    getSnapshot: () => snapshot,
    subscribe(intervalMs: number, listener: () => void) {
      listeners.add(listener)
      const api = computerUseBridge()
      if (!api || !reader(api)) return () => { listeners.delete(listener) }
      const release = acquirePoller(`${key}:${intervalMs}`, intervalMs, refresh, {
        immediate: true,
        onResume: refresh,
      })
      return () => {
        release()
        listeners.delete(listener)
        if (listeners.size) return
        generation += 1
        snapshot = null
      }
    },
  }
}

const status = createComputerUsePoll('computer-use-status', api => api.getComputerUseStatus)
const permissions = createComputerUsePoll('computer-use-permissions', api => api.getComputerUsePermissions)
const serverSnapshot = () => null

function useComputerUsePoll<T>(poll: {
  subscribe(intervalMs: number, listener: () => void): () => void
  getSnapshot(): T | null
}, intervalMs: number) {
  const subscribe = useCallback((listener: () => void) => poll.subscribe(intervalMs, listener), [poll, intervalMs])
  return useSyncExternalStore(subscribe, poll.getSnapshot, serverSnapshot)
}

export function useComputerUseStatus(intervalMs = 5_000): ComputerUseStatus | null {
  return useComputerUsePoll(status, intervalMs)
}

export async function openComputerUsePermission(target: ComputerUsePermissionTarget): Promise<void> {
  const api = (window as Window & { electronAPI?: { openComputerUsePermissions?: (value: ComputerUsePermissionTarget) => Promise<unknown> } }).electronAPI
  if (!api?.openComputerUsePermissions) throw new Error('System Settings are only available in the desktop app.')
  await api.openComputerUsePermissions(target)
}

export function useComputerUsePermissions(intervalMs = 5_000): {
  permissions: ComputerUsePermissions | null
  refresh: () => void
} {
  const snapshot = useComputerUsePoll(permissions, intervalMs)
  const refresh = useCallback(() => permissions.refresh(), [])
  return { permissions: snapshot, refresh }
}
