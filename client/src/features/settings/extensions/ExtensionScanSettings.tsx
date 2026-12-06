import { useRef, useState, useSyncExternalStore } from 'react'
import {
  Drawer,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogBody,
  DialogFooter,
} from '@/shared/ui/ui/Dialog'
import { Label, TextArea, Field } from '@/shared/ui/ui/Field'
import { Button } from '@/shared/ui/ui/Button'
import {
  extensionsApi,
  type ExtensionKind,
} from '../../../adapters/transport/extensions'
import { useExtensionCopy } from './extension-copy'

interface SourcesSnapshot {
  
  readonly version: number
  readonly loading: boolean
  readonly loaded: boolean
  readonly directories: string | null
  readonly error: string
}

const INITIAL_SOURCES: SourcesSnapshot = Object.freeze({
  version: 0,
  loading: true,
  loaded: false,
  directories: null,
  error: '',
})

interface SourcesStore {
  subscribe(listener: () => void): () => void
  getSnapshot(): SourcesSnapshot
  reload(): void
  setFallbackError(message: string): void
}





function createSourcesStore(projectId: string): SourcesStore {
  let snapshot = INITIAL_SOURCES
  let generation = 0
  let fallbackError = 'Request failed'
  const listeners = new Set<() => void>()

  const publish = (next: SourcesSnapshot) => {
    if (
      next.version === snapshot.version &&
      next.loading === snapshot.loading &&
      next.loaded === snapshot.loaded &&
      next.directories === snapshot.directories &&
      next.error === snapshot.error
    )
      return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }

  const load = () => {
    if (listeners.size === 0) return
    const token = ++generation
    const version = snapshot.version + 1
    publish({
      version,
      loading: true,
      loaded: false,
      directories: null,
      error: '',
    })
    extensionsApi.sources(projectId).then(
      (value) => {
        if (listeners.size === 0 || token !== generation) return
        publish({
          version,
          loading: false,
          loaded: true,
          directories: value.directories.join('\n'),
          error: '',
        })
      },
      (error) => {
        if (listeners.size === 0 || token !== generation) return
        publish({
          version,
          loading: false,
          loaded: false,
          directories: null,
          error: error instanceof Error ? error.message : fallbackError,
        })
      },
    )
  }

  return {
    getSnapshot: () => snapshot,
    reload: load,
    setFallbackError(message) {
      fallbackError = message
    },
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) load()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) generation += 1
      }
    },
  }
}

export function ExtensionScanSettings({
  projectId,
  kind,
  onClose,
  onSaved,
}: {
  projectId: string
  kind: ExtensionKind
  onClose: () => void
  onSaved: () => void
}) {
  const copy = useExtensionCopy()
  const storeRef = useRef<{ projectId: string; store: SourcesStore } | null>(
    null,
  )
  if (storeRef.current === null || storeRef.current.projectId !== projectId) {
    storeRef.current = { projectId, store: createSourcesStore(projectId) }
  }
  const store = storeRef.current.store
  store.setFallbackError(copy.error)
  const sources = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const [busy, setBusy] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [draft, setDraft] = useState<{ version: number; text: string } | null>(
    null,
  )
  const submitting = useRef(false)

  const loaded = sources.loaded
  const directories = loaded
    ? draft?.version === sources.version
      ? draft.text
      : (sources.directories ?? '')
    : ''
  const error = saveError || sources.error

  async function save() {
    if (submitting.current) return
    submitting.current = true
    setBusy(true)
    setSaveError('')
    try {
      await extensionsApi.saveDirectories(
        projectId,
        directories
          .split('\n')
          .map((value) => value.trim())
          .filter(Boolean),
      )
      onSaved()
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : copy.error)
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return (
    <Drawer
      open
      onClose={() => {
        if (!busy) onClose()
      }}
      dismissible={!busy}
    >
      <DialogContent className="extension-drawer">
          <DialogHeader>
            <DialogTitle>{copy.localSettings}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div className="extension-form">
              <p className="extension-form-note">{copy[`${kind}LocalHint`]}</p>
              <p className="extension-form-note">
                {copy.sharedDirectoriesHint}
              </p>
              <Field disabled={sources.loading || busy || !loaded}>
                <Label>{copy.directories}</Label>
                <TextArea
                  rows={4}
                  placeholder="/path/to/extensions"
                  className="font-mono text-xs"
                  value={directories}
                  onChange={(event) =>
                    setDraft({
                      version: sources.version,
                      text: event.currentTarget.value,
                    })
                  }
                />
              </Field>
              {kind === 'tool' && (
                <details>
                  <summary>{copy.localManifest}</summary>
                  <pre className="extension-detail-content">
                    {JSON.stringify(
                      {
                        tools: [
                          {
                            name: 'Project check',
                            description: 'Check this project',
                            tool: {
                              mode: 'command',
                              command: 'node',
                              args: ['check.js'],
                              inputSchema: { type: 'object', properties: {} },
                            },
                          },
                        ],
                      },
                      null,
                      2,
                    )}
                  </pre>
                </details>
              )}
              {error && (
                <p
                  role="alert"
                  data-error-toast="off"
                  className="extension-error"
                >
                  {error}
                </p>
              )}
              {!loaded && !sources.loading && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setSaveError('')
                    store.reload()
                  }}
                >
                  {copy.retry}
                </Button>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button
              size="sm"
              variant="tertiary"
              disabled={busy}
              onClick={onClose}
            >
              {copy.cancel}
            </Button>
            <Button
              size="sm"
              pending={busy}
              disabled={sources.loading || !loaded}
              onClick={() => void save()}
            >
              {copy.saveAndRescan}
            </Button>
          </DialogFooter>
      </DialogContent>
    </Drawer>
  )
}
