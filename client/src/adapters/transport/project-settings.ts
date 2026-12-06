import { jsonRequest } from "./jsonRequest";
import { apiRequest } from './origin'
import type {
  ProjectSettings,
  UpdateProjectSettingsRequest,
  HighRiskAuthEnvelope,
} from '../../shared/contracts/project-settings'
import type { McpDiscoveryResponse } from '../../shared/contracts/config'

export interface ProjectSettingsResponse {
  settings: ProjectSettings
}

export const projectSettingsApi = {
  async get(projectId: string): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings`)
  },

  async discoverMcp(projectId: string): Promise<McpDiscoveryResponse> {
    return apiRequest<McpDiscoveryResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings/mcp/discovery`)
  },

  async update(projectId: string, payload: UpdateProjectSettingsRequest): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings`, jsonRequest('PUT', payload))
  },

  async patchSection(projectId: string, section: string, data: unknown): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings/${section}`, jsonRequest('PATCH', data))
  },

  async reset(projectId: string): Promise<void> {
    await apiRequest(`/api/projects/${encodeURIComponent(projectId)}/settings`, { method: 'DELETE' })
  },

  async archive(projectId: string, auth: HighRiskAuthEnvelope): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings/archive`, jsonRequest('POST', { auth }))
  },

  async restore(projectId: string, auth: HighRiskAuthEnvelope): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings/restore`, jsonRequest('POST', { auth }))
  },

  async transfer(projectId: string, newOwnerMemberId: string, auth: HighRiskAuthEnvelope): Promise<ProjectSettingsResponse> {
    return apiRequest<ProjectSettingsResponse>(`/api/projects/${encodeURIComponent(projectId)}/settings/transfer`, jsonRequest('POST', { newOwnerMemberId, auth }))
  },
}
