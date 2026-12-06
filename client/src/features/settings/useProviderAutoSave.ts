import { useCallback, useRef, useSyncExternalStore } from 'react'
import { draftToConnection, draftToProviderDef, type ApiProviderDraft } from './lib/providerPresets'
import { validateProviderDraft } from './lib/validation'

const SAVE_DEBOUNCE_MS = 500

function saveKey(draft: ApiProviderDraft) {
  
  return JSON.stringify([draftToProviderDef(draft), draftToConnection(draft)])
}

interface AutoSaveInput {
  draft: ApiProviderDraft
  key: string
  valid: boolean
  enabled: boolean
  onSave: (draft: ApiProviderDraft) => Promise<void>
}

interface AutoSaveSnapshot {
  readonly saving: boolean
  readonly savedKey: string | null
  readonly error: string | null
}

const IDLE: AutoSaveSnapshot = Object.freeze({
  saving: false,
  savedKey: null,
  error: null,
})

interface AutoSaveStore {
  
  hold(input: AutoSaveInput): void
  subscribe(listener: () => void): () => void
  getSnapshot(): AutoSaveSnapshot
  flush(): Promise<boolean>
}









function createAutoSaveStore(initialKey: string): AutoSaveStore {
  let snapshot = IDLE
  let input: AutoSaveInput | null = null
  let lastSavedKey = initialKey
  let pending: Promise<boolean> | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  const listeners = new Set<() => void>()

  const publish = (patch: Partial<AutoSaveSnapshot>) => {
    const next = { ...snapshot, ...patch }
    if (
      next.saving === snapshot.saving &&
      next.savedKey === snapshot.savedKey &&
      next.error === snapshot.error
    )
      return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }

  const cancelTimer = () => {
    if (timer === null) return
    clearTimeout(timer)
    timer = null
  }

  const flush = (): Promise<boolean> => {
    cancelTimer()
    if (pending) return pending
    const run = async () => {
      publish({ error: null })
      publish({ saving: true })
      try {
        
        while (listeners.size > 0) {
          const current = input
          if (!current || current.key === lastSavedKey) return true
          if (!current.valid) return false
          await current.onSave(current.draft)
          lastSavedKey = current.key
          if (listeners.size > 0) publish({ savedKey: current.key })
        }
        return false
      } catch (err) {
        if (listeners.size > 0)
          publish({ error: err instanceof Error ? err.message : '保存失败' })
        return false
      } finally {
        pending = null
        if (listeners.size > 0) publish({ saving: false })
      }
    }
    
    pending = Promise.resolve().then(run)
    return pending
  }

  const schedule = () => {
    cancelTimer()
    const current = input
    if (
      !current ||
      !current.enabled ||
      !current.valid ||
      current.key === lastSavedKey
    )
      return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, SAVE_DEBOUNCE_MS)
  }

  return {
    hold(next) {
      input = next
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      
      if (snapshot.error !== null) publish({ error: null })
      schedule()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        cancelTimer()
      }
    },
    flush,
  }
}

export function useProviderAutoSave(draft: ApiProviderDraft, onSave: (draft: ApiProviderDraft) => Promise<void>, enabled = true) {
  const key = saveKey(draft)
  const valid = validateProviderDraft(draft).length === 0
  const storeRef = useRef<AutoSaveStore | null>(null)
  if (storeRef.current === null) storeRef.current = createAutoSaveStore(key)
  const store = storeRef.current
  store.hold({ draft, key, valid, enabled, onSave })

  
  
  const subscribe = useCallback(
    (listener: () => void) => store.subscribe(listener),
    [store, key, valid, enabled],
  )
  const snapshot = useSyncExternalStore(
    subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const flush = useCallback(() => store.flush(), [store])

  return {
    saving: snapshot.saving,
    saved: snapshot.savedKey === key,
    error: snapshot.error,
    flush,
    valid,
  }
}
