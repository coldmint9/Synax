import { useRef, useSyncExternalStore } from 'react';
import { Drawer, DialogContent, DialogCloseButton, DialogHeader, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { Spinner } from "@/shared/ui/ui/Display";
import { Button } from "@/shared/ui/ui/Button";
import {
  extensionsApi,
  type ExtensionItem,
} from '../../../adapters/transport/extensions'
import { useExtensionCopy } from './extension-copy'
export type ExtensionDetail = Awaited<ReturnType<typeof extensionsApi.detail>>

interface ExtensionDetailState {
  readonly detail: ExtensionDetail | null
  readonly loading: boolean
  readonly error: string
}

const EMPTY_DETAIL: ExtensionDetailState = Object.freeze({
  detail: null,
  loading: false,
  error: '',
})

function canLoadDetail(item: ExtensionItem | null): item is ExtensionItem {
  return Boolean(
    item &&
      (item.installed ||
        item.editable ||
        item.sourceId.startsWith('catalog/')),
  )
}

interface ExtensionDetailStore {
  subscribe(listener: () => void): () => void
  getSnapshot(): ExtensionDetailState
}






function createExtensionDetailStore(
  projectId: string,
  item: ExtensionItem | null,
): ExtensionDetailStore {
  let snapshot = EMPTY_DETAIL
  let generation = 0
  const listeners = new Set<() => void>()

  const publish = (next: ExtensionDetailState) => {
    if (
      next.detail === snapshot.detail &&
      next.loading === snapshot.loading &&
      next.error === snapshot.error
    )
      return
    snapshot = next
    for (const listener of [...listeners]) listener()
  }

  const load = () => {
    if (!canLoadDetail(item)) return
    const token = ++generation
    publish({ detail: null, loading: true, error: '' })
    extensionsApi
      .detail(projectId, item)
      .then(
        (value) => {
          if (listeners.size > 0 && token === generation)
            publish({ detail: value, loading: false, error: '' })
        },
        (error) => {
          if (listeners.size > 0 && token === generation)
            publish({
              detail: null,
              loading: false,
              error: String(error.message ?? error),
            })
        },
      )
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      if (listeners.size === 1) load()
      return () => {
        listeners.delete(listener)
        if (listeners.size > 0) return
        generation += 1
      }
    },
  }
}

export function ExtensionDetails({
  projectId,
  item,
  busy,
  onClose,
  onEdit,
  onInstall,
  onUninstall,
}: {
  projectId: string
  item: ExtensionItem | null
  busy: boolean
  onClose: () => void
  onEdit: (detail: ExtensionDetail) => void
  onInstall: (item: ExtensionItem) => void
  onUninstall: (item: ExtensionItem) => void
}) {
  const copy = useExtensionCopy()
  const storeRef = useRef<{
    projectId: string
    item: ExtensionItem | null
    store: ExtensionDetailStore
  } | null>(null)
  if (
    storeRef.current === null ||
    storeRef.current.projectId !== projectId ||
    storeRef.current.item !== item
  ) {
    storeRef.current = {
      projectId,
      item,
      store: createExtensionDetailStore(projectId, item),
    }
  }
  const store = storeRef.current.store
  const { detail, loading, error } = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  )
  const source =
    item?.sourceId === 'local'
      ? copy.local
      : item?.sourceId === 'builtin'
        ? copy.builtin
        : item?.sourceId === 'custom'
          ? copy.custom
          : item?.sourceLabel
  return (
    <Drawer
      open={Boolean(item)}
      onClose={onClose}
    >
      <>
        <DialogContent className="extension-drawer">
            <DialogCloseButton aria-label={copy.close} />
            <DialogHeader>
              <DialogTitle>{item?.name}</DialogTitle>
            </DialogHeader>
            <DialogBody className="extension-detail-body">
              <p className="extension-detail-description">
                {item?.description}
              </p>
              <dl className="extension-detail-meta">
                <dt>{copy.type}</dt>
                <dd>{item && copy[item.kind]}</dd>
                <dt>{copy.source}</dt>
                <dd>{source}</dd>
                {item?.version && (
                  <>
                    <dt>{copy.version}</dt>
                    <dd>{item.version}</dd>
                  </>
                )}
                {!!item?.permissions?.length && (
                  <>
                    <dt>{copy.permissions}</dt>
                    <dd>{item.permissions.join(' · ')}</dd>
                  </>
                )}
              </dl>
              {item?.conflict && (
                <p role="alert" className="extension-error">
                  {item.conflict}
                </p>
              )}
              {loading && <Spinner size="sm" />}
              {error && (
                <p role="alert" className="extension-error">
                  {error}
                </p>
              )}
              {detail?.content && (
                <pre className="extension-detail-content">{detail.content}</pre>
              )}
              {detail?.definition?.tool && (
                <pre className="extension-detail-content">
                  {JSON.stringify(
                    { ...detail.definition.tool, headers: undefined },
                    null,
                    2,
                  )}
                </pre>
              )}
              {detail?.definition?.mcp && (
                <pre className="extension-detail-content">
                  {JSON.stringify(
                    {
                      ...detail.definition.mcp,
                      env: undefined,
                      headers: undefined,
                    },
                    null,
                    2,
                  )}
                </pre>
              )}
              {item?.detail && !detail?.content && (
                <p className="break-all font-mono text-xs text-muted-foreground">
                  {item.detail}
                </p>
              )}
            </DialogBody>
            <DialogFooter>
              {item?.installed ? (
                <>
                  <Button
                    size="sm"
                    variant="danger-soft"
                    disabled={busy}
                    onClick={() => onUninstall(item)}
                  >
                    {copy.uninstall}
                  </Button>
                  {item.editable && (
                    <Button
                      size="sm"
                      disabled={!detail || busy}
                      onClick={() => {
                        if (detail) onEdit(detail)
                      }}
                    >
                      {copy.edit}
                    </Button>
                  )}
                </>
              ) : (
                item && (
                  <Button
                    size="sm"
                    disabled={busy || Boolean(item.conflict)}
                    onClick={() => onInstall(item)}
                  >
                    {copy.install}
                  </Button>
                )
              )}
            </DialogFooter>
        </DialogContent>
      </>
    </Drawer>
  )
}
