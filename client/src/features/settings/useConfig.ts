

import { useCallback, useSyncExternalStore } from 'react'
import { createResourceViews, fetchStaleResource, readStaleResource, writeStaleResource } from '../../shared/lib/staleResource'
import { configApi } from '../../adapters/transport/config'
import type {
  GlobalConfig,
  ProjectConfig,
  ProviderDef,
  EffectiveConfig,
} from '../../shared/contracts/config'

type ConfigSnapshot = {
  globalConfig: GlobalConfig | null
  projectConfig: ProjectConfig | null
  effectiveConfig: EffectiveConfig | null
  providers: ProviderDef[]
}









interface ConfigView extends ConfigSnapshot {
  readonly loading: boolean
}

const { getSnapshot: viewOf, publish, subscribe: subscribeView, beginLoad } = createResourceViews((key): ConfigView => {
  const cached = readStaleResource<ConfigSnapshot>(key)
  return {
    globalConfig: cached?.globalConfig ?? null,
    projectConfig: cached?.projectConfig ?? null,
    effectiveConfig: cached?.effectiveConfig ?? null,
    providers: cached?.providers ?? [],
    loading: cached === undefined,
  }
})

async function loadConfig(
  key: string,
  projectId: string | null | undefined,
): Promise<void> {
  const isCurrent = beginLoad(key)
  const cached = readStaleResource<ConfigSnapshot>(key)
  if (cached) {
    publish(key, {
      globalConfig: cached.globalConfig,
      projectConfig: cached.projectConfig,
      effectiveConfig: cached.effectiveConfig,
      providers: cached.providers,
    })
  }
  publish(key, { loading: cached === undefined })
  try {
    const next = await fetchStaleResource(key, async () => {
      const [global, provList] = await Promise.all([
        configApi.getGlobal(),
        configApi.listProviders(),
      ])
      if (!projectId) {
        return {
          globalConfig: global.config,
          projectConfig: null,
          effectiveConfig: null,
          providers: provList.providers,
        }
      }
      const [proj, eff] = await Promise.all([
        configApi.getProject(projectId),
        configApi.getEffective(projectId),
      ])
      return {
        globalConfig: global.config,
        projectConfig: proj.config,
        effectiveConfig: eff.config,
        providers: provList.providers,
      }
    })
    writeStaleResource(key, next)
    if (!isCurrent()) return
    publish(key, next)
  } catch (err) {
    if (!isCurrent()) return
    console.error('[useConfig] load failed', err)
    if (!projectId) {
      publish(key, { projectConfig: null, effectiveConfig: null })
    }
  } finally {
    if (isCurrent()) publish(key, { loading: false })
  }
}

export function useConfig(projectId?: string | null) {
  const cacheKey = `config:${projectId ?? 'global'}`

  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribe = subscribeView(cacheKey, listener)
      void loadConfig(cacheKey, projectId)
      return unsubscribe
    },
    [cacheKey, projectId],
  )
  const getSnapshot = useCallback(() => viewOf(cacheKey), [cacheKey])
  const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const load = useCallback(async () => {
    await loadConfig(cacheKey, projectId)
  }, [cacheKey, projectId])

  const updateProjectConfig = useCallback(
    async (patch: Parameters<typeof configApi.updateProject>[1]) => {
      if (!projectId) return
      const res = await configApi.updateProject(projectId, patch)
      const current = viewOf(cacheKey)
      writeStaleResource(cacheKey, { globalConfig: current.globalConfig, projectConfig: res.config, effectiveConfig: current.effectiveConfig, providers: current.providers })
      publish(cacheKey, { projectConfig: res.config })
    },
    [cacheKey, projectId],
  )

  const updateGlobalConfig = useCallback(
    async (patch: Parameters<typeof configApi.updateGlobal>[0]) => {
      const res = await configApi.updateGlobal(patch)
      const current = viewOf(cacheKey)
      writeStaleResource(cacheKey, { globalConfig: res.config, projectConfig: current.projectConfig, effectiveConfig: current.effectiveConfig, providers: current.providers })
      publish(cacheKey, { globalConfig: res.config })
    },
    [cacheKey],
  )

  const resetProjectConfig = useCallback(async () => {
    if (!projectId) return
    await configApi.deleteProject(projectId)
    await load()
  }, [projectId, load])

  return {
    globalConfig: view.globalConfig,
    projectConfig: view.projectConfig,
    effectiveConfig: view.effectiveConfig,
    providers: view.providers,
    llmProviders: view.providers,
    loading: view.loading,
    reload: load,
    updateGlobalConfig,
    updateProjectConfig,
    resetProjectConfig,
  }
}
