import { useCallback, useSyncExternalStore } from 'react'
import { projectSettingsApi } from '../../adapters/transport/project-settings'
import { createResourceViews, fetchStaleResource, readStaleResource, writeStaleResource } from '../../shared/lib/staleResource'
import type { ProjectSettings, UpdateProjectSettingsRequest } from '../../shared/contracts/project-settings'











interface ProjectSettingsView {
  readonly settings: ProjectSettings | null
  readonly loading: boolean
  readonly error: string | null
}

const { getSnapshot: viewOf, publish, subscribe: subscribeView, beginLoad } = createResourceViews((key): ProjectSettingsView => {
  const cached = readStaleResource<ProjectSettings>(key)
  return {
    settings: cached ?? null,
    loading: cached === undefined,
    error: null,
  }
})

async function loadProjectSettings(key: string, projectId: string): Promise<void> {
  const isCurrent = beginLoad(key)
  const cached = readStaleResource<ProjectSettings>(key)
  publish(key, {
    settings: cached ?? null,
    loading: cached === undefined,
    error: null,
  })
  try {
    const settings = await fetchStaleResource(key, async () => (await projectSettingsApi.get(projectId)).settings)
    writeStaleResource(key, settings)
    if (!isCurrent()) return
    publish(key, { settings, loading: false })
  } catch (e) {
    if (!isCurrent()) return
    publish(key, {
      loading: false,
      error: e instanceof Error ? e.message : 'Failed to load project settings',
    })
  }
}

export function useProjectSettings(projectId: string) {
  const cacheKey = `project-settings:${projectId}`

  const subscribe = useCallback(
    (listener: () => void) => {
      const unsubscribe = subscribeView(cacheKey, listener)
      void loadProjectSettings(cacheKey, projectId)
      return unsubscribe
    },
    [projectId, cacheKey],
  )
  const getSnapshot = useCallback(() => viewOf(cacheKey), [cacheKey])
  const view = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)

  const load = useCallback(async () => {
    await loadProjectSettings(cacheKey, projectId)
  }, [projectId, cacheKey])

  const update = useCallback(async (patch: UpdateProjectSettingsRequest) => {
    const resp = await projectSettingsApi.update(projectId, patch)
    writeStaleResource(cacheKey, resp.settings)
    publish(cacheKey, { settings: resp.settings })
    return resp.settings
  }, [projectId, cacheKey])

  const patchSection = useCallback(async (section: string, data: unknown) => {
    const resp = await projectSettingsApi.patchSection(projectId, section, data)
    writeStaleResource(cacheKey, resp.settings)
    publish(cacheKey, { settings: resp.settings })
    return resp.settings
  }, [projectId, cacheKey])

  const archive = useCallback(async (justification: string) => {
    const auth = { confirmPhrase: 'CONFIRM', securityCode: '000000', justification }
    const resp = await projectSettingsApi.archive(projectId, auth)
    writeStaleResource(cacheKey, resp.settings)
    publish(cacheKey, { settings: resp.settings })
  }, [projectId, cacheKey])

  const restore = useCallback(async (justification: string) => {
    const auth = { confirmPhrase: 'CONFIRM', securityCode: '000000', justification }
    const resp = await projectSettingsApi.restore(projectId, auth)
    writeStaleResource(cacheKey, resp.settings)
    publish(cacheKey, { settings: resp.settings })
  }, [projectId, cacheKey])

  const transfer = useCallback(async (newOwnerMemberId: string, justification: string) => {
    const auth = { confirmPhrase: 'CONFIRM', securityCode: '000000', justification }
    const resp = await projectSettingsApi.transfer(projectId, newOwnerMemberId, auth)
    writeStaleResource(cacheKey, resp.settings)
    publish(cacheKey, { settings: resp.settings })
  }, [projectId, cacheKey])

  const reset = useCallback(async () => {
    await projectSettingsApi.reset(projectId)
    await load()
  }, [projectId, load])

  return {
    settings: view.settings,
    loading: view.loading,
    error: view.error,
    reload: load,
    update,
    patchSection,
    archive,
    restore,
    transfer,
    reset,
  }
}
