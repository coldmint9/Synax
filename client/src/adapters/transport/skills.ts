import { jsonRequest } from "./jsonRequest";
import { apiRequest } from './origin'
import type * as Contracts from '../../../../packages/contracts/skills.js'
export type { SkillSourceKind, SkillSourceType, SkillStatus } from '../../../../packages/contracts/skills.js'
export type SkillSourceRecord = Contracts.SkillSourceRecord
export type SkillSummary = Contracts.SkillSummary
export type SkillListResponse = Contracts.SkillListResponse

const SKILLS_BASE = '/api/skills'
const SOURCES_BASE = '/api/skill-sources'

export const MARKET_PAGE_SIZE = 24

export const skillsApi = {
  list: (query: {
    profileId?: string
    projectId?: string
    q?: string
    sourceId?: string
    installedOnly?: boolean
    includeDisabled?: boolean
    limit?: number
    offset?: number
  } = {}) => {
    const qs = new URLSearchParams()
    Object.entries(query).forEach(([key, value]) => {
      if (value !== undefined && value !== null && value !== '') {
        qs.set(key, String(value))
      }
    })
    return apiRequest<SkillListResponse>(`${SKILLS_BASE}${qs.size ? `?${qs.toString()}` : ''}`)
  },
  get: (skillId: string, projectId?: string) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
    return apiRequest<SkillSummary & { contentPreview?: string }>(`${SKILLS_BASE}/${encodeURIComponent(skillId)}${qs}`)
  },
  install: (input: { sourceId: string; name: string; version?: string; remoteUrl?: string }) =>
    apiRequest<{ skill: SkillSummary }>(`${SKILLS_BASE}/install`, jsonRequest('POST', input, { silent: true })),
  setEnabled: (skillId: string, enabled: boolean, projectId?: string) => {
    const qs = projectId ? `?projectId=${encodeURIComponent(projectId)}` : ''
    return apiRequest(`${SKILLS_BASE}/${encodeURIComponent(skillId)}/${enabled ? 'enable' : 'disable'}${qs}`, { method: 'POST', silent: true })
  },
  uninstall: (skillId: string) =>
    apiRequest<{ ok: boolean }>(`${SKILLS_BASE}/${encodeURIComponent(skillId)}`, { method: 'DELETE', silent: true }),
  sync: (sourceId?: string) =>
    apiRequest<{ synced: number; errors?: Array<{ sourceId: string; message: string }> }>(`${SKILLS_BASE}/sync`, jsonRequest('POST', sourceId ? { sourceId } : {}, { silent: true })),
}

export const skillSourcesApi = {
  list: () => apiRequest<{ items: SkillSourceRecord[] }>(SOURCES_BASE),
  create: (input: {
    id: string
    label: string
    type: 'well-known' | 'git-index'
    enabled?: boolean
    priority?: number
    config?: SkillSourceRecord['config']
  }) =>
    apiRequest<{ source: SkillSourceRecord }>(SOURCES_BASE, jsonRequest('POST', input, { silent: true })),
  update: (sourceId: string, patch: Partial<Pick<SkillSourceRecord, 'label' | 'enabled' | 'priority' | 'config'>>) =>
    apiRequest<{ source: SkillSourceRecord }>(`${SOURCES_BASE}/${encodeURIComponent(sourceId)}`, jsonRequest('PATCH', patch, { silent: true })),
  remove: (sourceId: string) =>
    apiRequest<{ ok: boolean }>(`${SOURCES_BASE}/${encodeURIComponent(sourceId)}`, { method: 'DELETE', silent: true }),
  sync: (sourceId: string) =>
    apiRequest<{ synced: number }>(`${SOURCES_BASE}/${encodeURIComponent(sourceId)}/sync`, { method: 'POST', silent: true }),
  test: (sourceId: string) =>
    apiRequest<{ ok: boolean; error?: string }>(`${SOURCES_BASE}/${encodeURIComponent(sourceId)}/test`, { method: 'POST', silent: true }),
}
