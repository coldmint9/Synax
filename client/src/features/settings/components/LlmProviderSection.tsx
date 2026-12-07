import { useCallback, useRef, useState } from 'react'
import { AlertDialog, DialogContent, DialogCloseButton, DialogHeader, DialogIcon, DialogTitle, DialogBody, DialogFooter } from "@/shared/ui/ui/Dialog";
import { Button, CloseButton } from "@/shared/ui/ui/Button";
import { LoadingIcon } from "@/shared/ui/ui/LoadingIcon";
import { Activity, Download, KeyRound, Plus } from '@/shared/ui/icons'
import { SettingsCard } from './SettingsCard'
import { SaveIndicator } from './SaveIndicator'
import { LlmProviderCard } from './LlmProviderCard'
import { LlmProviderModal } from './LlmProviderModal'
import { CcSwitchImportDialog } from './CcSwitchImportDialog'
import { useLocale } from '../../../shared/hooks/useLocale'
import {
  type ApiProviderDraft,
  buildApiDrafts,
  createCustomDraft,
  draftToProviderDef,
  draftToConnection,
  isBuiltinApiProviderId,
  isConfiguredProvider,
  upsertDraft,
  type DeclaredModelModality,
  type ModelMeta,
} from '../lib/providerPresets'
import { validateProviderDraft } from '../lib/validation'
import { probeFor, probeSignature, type ProviderProbe } from '../lib/providerProbe'
import { configApi } from '../../../adapters/transport/config'
import type { GlobalConfig, ProviderDef } from '../../../shared/contracts/config'

interface LlmProviderSectionProps {
  config: GlobalConfig
  providers: ProviderDef[]
  onUpdate: (patch: Record<string, unknown>) => Promise<void>
  onReload: () => Promise<void>
}

type LlmProviderSaveState = {
  drafts: ApiProviderDraft[]
  defaultId: string
  clearedProviderIds?: string[]
  providerIdsToPersist: Set<string>
}

function isOfficialProvider(provider: ProviderDef): boolean {
  return provider.kind === 'api' && isBuiltinApiProviderId(provider.id)
}

function hasStoredApiKey(config: GlobalConfig, providerId: string): boolean {
  const connection = config.providerConnections[providerId]
  return Boolean(connection?.apiKey?.trim() || connection?.apiKeyMasked?.trim())
}

function storedApiProviderIds(config: GlobalConfig): Set<string> {
  return new Set(
    config.providers
      .filter(provider => provider.kind === 'api' && hasStoredApiKey(config, provider.id))
      .map(provider => provider.id),
  )
}

function buildApiProviderPatch(
  config: GlobalConfig,
  nextDrafts: ApiProviderDraft[],
  nextDefaultId: string,
  clearedProviderIds: string[] = [],
  providerIdsToPersist = storedApiProviderIds(config),
): Record<string, unknown> {
  const configuredDrafts = nextDrafts.filter(draft => providerIdsToPersist.has(draft.id) && isConfiguredProvider(draft))
  const configuredIds = new Set(configuredDrafts.map(d => d.id))
  const nextDraftById = new Map(nextDrafts.map(d => [d.id, d]))
  const providerMap = new Map<string, ProviderDef>()

  for (const provider of config.providers) {
    if (isOfficialProvider(provider)) providerMap.set(provider.id, provider)
  }
  for (const draft of configuredDrafts) {
    providerMap.set(draft.id, draftToProviderDef(draft))
  }

  const providerConnections = Object.fromEntries(
    configuredDrafts.map(draft => [draft.id, draftToConnection(draft)]),
  )

  for (const providerId of clearedProviderIds) {
    if (!isBuiltinApiProviderId(providerId) || configuredIds.has(providerId)) continue
    const draft = nextDraftById.get(providerId)
    const current = config.providerConnections[providerId]
    if (!draft && !current) continue
    providerConnections[providerId] = draft
      ? draftToConnection({ ...draft, apiKey: '', apiKeyMasked: '' })
      : { providerId, baseUrl: current?.baseUrl, extra: current?.extra }
  }

  const providers = Array.from(providerMap.values())
  const patch: Record<string, unknown> = { providers, providerConnections }

  const isApiProvider = (id: string) => providers.some(provider => provider.kind === 'api' && provider.id === id)
  const defaultExists = isApiProvider(nextDefaultId)
  
  const currentDefaultExists = isApiProvider(config.defaultApiProviderId)
  if (nextDefaultId && defaultExists && (nextDefaultId !== config.defaultApiProviderId || !currentDefaultExists)) {
    patch.defaultApiProviderId = nextDefaultId
  }

  return patch
}

export function LlmProviderSection({ config, providers, onUpdate, onReload }: LlmProviderSectionProps) {
  const { t } = useLocale()
  const [drafts, setDrafts] = useState(() => buildApiDrafts(config, providers))
  const [defaultId, setDefaultId] = useState(config.defaultApiProviderId)
  const [detailId, _setDetailId] = useState<string | null>(
    () => sessionStorage.getItem('llm-provider-expanded') || null,
  )
  const setDetailId = useCallback((id: string | null) => {
    _setDetailId(id)
    if (id) sessionStorage.setItem('llm-provider-expanded', id)
    else sessionStorage.removeItem('llm-provider-expanded')
  }, [])
  const [editingDraft, setEditingDraft] = useState<ApiProviderDraft | null>(null)
  const [pendingRemoveDraft, setPendingRemoveDraft] = useState<ApiProviderDraft | null>(null)
  const [savingId, setSavingId] = useState<string | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [probes, setProbes] = useState<Record<string, ProviderProbe>>({})
  const [saved, setSaved] = useState(false)
  const [saveError, setSaveError] = useState<string | null>(null)
  const savedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const [syncedProps, setSyncedProps] = useState({ config, providers })
  
  
  if (syncedProps.config !== config || syncedProps.providers !== providers) {
    setSyncedProps({ config, providers })
    setDrafts(buildApiDrafts(config, providers))
    setDefaultId(config.defaultApiProviderId)
  }
  



  const attachSavedTimerHost = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    return () => {
      if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    }
  }, [])

  const markSaved = useCallback(() => {
    setSaved(true)
    if (savedTimerRef.current) clearTimeout(savedTimerRef.current)
    savedTimerRef.current = setTimeout(() => setSaved(false), 1500)
  }, [])

  const saveProviderPatch = useCallback(async (next: LlmProviderSaveState) => {
    await onUpdate(buildApiProviderPatch(
      config, next.drafts, next.defaultId, next.clearedProviderIds, next.providerIdsToPersist,
    ))
    markSaved()
  }, [config, markSaved, onUpdate])

  const configuredDrafts = drafts.filter(isConfiguredProvider)
  // Every request of a run stays in flight until it settles, whichever providers it named.
  const testing = Object.values(probes).some(probe => probe.status === 'checking')

  /** Sends one minimal chat request with the stored key; it reports, never throws. */
  const probeProvider = async (draft: ApiProviderDraft, signature: string): Promise<ProviderProbe> => {
    const failed = (error: string): ProviderProbe => ({ status: 'failed', signature, error })
    if (!draft.baseUrl.trim() || !draft.model.trim()) return failed(t('llmProviderProbeIncomplete'))
    const started = performance.now()
    try {
      const result = await configApi.validateAiApi({
        providerId: draft.id, format: draft.format, baseUrl: draft.baseUrl, model: draft.model,
      })
      return result.ok
        ? { status: 'ok', signature, latencyMs: Math.round(performance.now() - started) }
        : failed(result.error || t('llmProviderProbeFailed'))
    } catch (err) {
      return failed(err instanceof Error ? err.message : t('llmProviderProbeFailed'))
    }
  }

  const handleTestAll = async () => {
    if (testing) return
    const targets = configuredDrafts.map(draft => ({ draft, signature: probeSignature(draft) }))
    setProbes(Object.fromEntries(targets.map(({ draft, signature }) => [
      draft.id,
      { status: 'checking', signature } satisfies ProviderProbe,
    ])))
    await Promise.all(targets.map(async ({ draft, signature }) => {
      const probe = await probeProvider(draft, signature)
      setProbes(current => ({ ...current, [draft.id]: probe }))
    }))
  }

  const handleSetDefault = async (draft: ApiProviderDraft) => {
    if (!hasStoredApiKey(config, draft.id)) return
    setSavingId(draft.id)
    setSaveError(null)
    try {
      await onUpdate({ defaultApiProviderId: draft.id })
      setDefaultId(draft.id)
      markSaved()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('llmProviderSaveFailed'))
    } finally {
      setSavingId(null)
    }
  }

  const handleRemove = async (draft: ApiProviderDraft) => {
    
    const persisted = config.providers.some(provider => provider.id === draft.id)
    if (!persisted && !hasStoredApiKey(config, draft.id)) {
      setDrafts(prev => prev.filter(d => d.id !== draft.id))
      setDetailId(null)
      return
    }
    const clearsBuiltin = isBuiltinApiProviderId(draft.id)
    const next = clearsBuiltin
      ? drafts.map(d => d.id === draft.id ? { ...d, apiKey: '', apiKeyMasked: '' } : d)
      : drafts.filter(d => d.id !== draft.id)
    const nextConfigured = next.filter(isConfiguredProvider)
    const nextDefaultId = defaultId === draft.id
      ? nextConfigured[0]?.id ?? config.providers.find(p => p.kind === 'api' && p.id !== draft.id)?.id ?? 'openai'
      : defaultId
    const providerIdsToPersist = storedApiProviderIds(config)
    providerIdsToPersist.delete(draft.id)

    setSavingId(draft.id)
    setSaveError(null)
    setDrafts(next)
    setDefaultId(nextDefaultId)
    setDetailId(detailId === draft.id ? null : detailId)
    try {
      await saveProviderPatch({
        drafts: next,
        defaultId: nextDefaultId,
        clearedProviderIds: clearsBuiltin ? [draft.id] : undefined,
        providerIdsToPersist,
      })
      await onReload()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('llmProviderSaveFailed'))
    } finally {
      setSavingId(null)
    }
  }

  const handleModalSave = async (draft: ApiProviderDraft) => {
    const errors = validateProviderDraft(draft)
    if (errors.length > 0) return
    setSavingId(draft.id)
    setSaveError(null)
    try {
      const next = upsertDraft(drafts, draft)
      const providerIdsToPersist = storedApiProviderIds(config)
      providerIdsToPersist.add(draft.id)
      await saveProviderPatch({ drafts: next, defaultId, providerIdsToPersist })
      setDrafts(next)
      
      await onReload()
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : t('llmProviderSaveFailed'))
      throw err
    } finally {
      setSavingId(null)
    }
  }

  const handleModalDiscover = async (draft: ApiProviderDraft) => {
    const result = await configApi.discoverAiModels({
      providerId: draft.apiKey.trim() ? undefined : draft.id,
      format: draft.format, baseUrl: draft.baseUrl,
      apiKey: draft.apiKey || undefined,
    })
    if (!result.ok) throw new Error(result.error || t('llmProviderDiscoverFailed'))
    const modalities = (value: string[] | undefined): DeclaredModelModality[] | undefined => {
      const allowed = new Set<DeclaredModelModality>(['text', 'image', 'video'])
      const filtered = (value ?? []).filter((item): item is DeclaredModelModality => allowed.has(item as DeclaredModelModality))
      return filtered.length ? filtered : undefined
    }
    const metadata: Record<string, ModelMeta> = Object.fromEntries(
      Object.entries(result.modelMetadata ?? {}).map(([id, value]) => [id, {
        contextLimit: value.contextLimit,
        inputLimit: value.inputLimit,
        outputLimit: value.outputLimit,
        inputModalities: modalities(value.inputModalities),
        outputModalities: modalities(value.outputModalities),
      }]),
    )
    return {
      models: result.models,
      metadata,
    }
  }

  const handleAddCustom = () => {
    setEditingDraft(createCustomDraft(drafts))
  }

  return (
    <SettingsCard
      title="LLM Provider"
      icon={KeyRound}
      trailing={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <SaveIndicator saving={Boolean(savingId)} saved={saved} error={editingDraft ? null : saveError} />
          <Button size="sm" variant="ghost" className="wh-pill-btn wh-pill-btn--soft wh-pill-btn--sm" onClick={() => setImportOpen(true)}>
            <Download size={12} />
            {t('llmImportOpen')}
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className="wh-pill-btn wh-pill-btn--soft wh-pill-btn--sm"
            disabled={testing || configuredDrafts.length === 0}
            onClick={() => void handleTestAll()}
          >
            {testing ? <LoadingIcon size={12} /> : <Activity size={12} />}
            {t('llmProviderTestAll')}
          </Button>
          <Button size="sm" variant="secondary" className="wh-pill-btn wh-pill-btn--soft wh-pill-btn--sm" onClick={handleAddCustom}>
            <Plus size={12} />
            {t('llmProviderAdd')}
          </Button>
        </div>
      }
    >
      <div className="settings-list" ref={attachSavedTimerHost}>
        {configuredDrafts.length === 0 && !editingDraft && (
          <p className="settings-note">{t('llmProviderEmpty')}</p>
        )}
        {configuredDrafts.map(draft => (
          <LlmProviderCard
            key={draft.id}
            draft={draft}
            isDefault={draft.id === defaultId}
            isSaved={hasStoredApiKey(config, draft.id)}
            saving={savingId === draft.id}
            probe={probeFor(draft, probes)}
            expanded={detailId === draft.id}
            onToggleExpand={() => setDetailId(detailId === draft.id ? null : draft.id)}
            onEdit={() => setEditingDraft(draft)}
            onSetDefault={() => void handleSetDefault(draft)}
            onRemove={() => setPendingRemoveDraft(draft)}
          />
        ))}
      </div>

      {editingDraft && (
        <LlmProviderModal
          draft={editingDraft}
          onClose={() => setEditingDraft(null)}
          onSave={handleModalSave}
          onDiscoverModels={handleModalDiscover}
        />
      )}

      <CcSwitchImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImported={async () => {
          await onReload()
          markSaved()
        }}
      />


      <AlertDialog
        open={!!pendingRemoveDraft}
        onClose={() => setPendingRemoveDraft(null)}
      >
        <DialogContent className="sm:max-w-[400px]">
            <DialogCloseButton />
            <DialogHeader>
              <DialogIcon tone="danger" />
              <DialogTitle>删除 {pendingRemoveDraft?.label}？</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <p>删除后该供应商的 API Key 和配置将被移除，此操作不可撤销。</p>
            </DialogBody>
            <DialogFooter>
              <CloseButton  variant="tertiary">取消</CloseButton>
              <Button
                variant="danger"
                onClick={() => {
                  if (pendingRemoveDraft) {
                    void handleRemove(pendingRemoveDraft)
                    setPendingRemoveDraft(null)
                  }
                }}
              >
                删除
              </Button>
            </DialogFooter>
        </DialogContent>
      </AlertDialog>
    </SettingsCard>
  )
}
