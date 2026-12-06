import type * as Shared from "../../../../../packages/contracts/project-settings.js";
export type * from "../../../../../packages/contracts/project-settings.js";
import { DEFAULT_COMPUTER_USE_SETTINGS } from "../../../modules/computer-use/strategy.js";
import type { ProviderConnection } from "./config-types.js";

export type ProjectProviderOverride = Shared.ProjectProviderOverride<ProviderConnection>;
export type ProjectSettings = Shared.ProjectSettings<ProviderConnection>;
export type UpdateProjectSettingsRequest = Shared.UpdateProjectSettingsRequest<ProviderConnection>;

export type ProjectSettingsSection = 'codeMode' | 'basics' | 'provider' | 'computerUse' | 'collaboration' | 'notifications' | 'compliance'

export function createDefaultProjectSettings(projectId: string, updatedBy = 'system'): ProjectSettings {
  const now = new Date().toISOString()
  return {
    schemaVersion: 3,
    projectId,
    version: 1,
    basics: {
      name: projectId,
      description: '',
      environment: 'development',
      visibility: 'private',
      tags: [],
      ownerMemberId: '',
    },
    provider: {},
    codeMode: { mcpTools: [] },
    
    computerUse: { ...DEFAULT_COMPUTER_USE_SETTINGS, enabled: true },
    collaboration: {
      agentsAllowDirectCommit: false,
      reviewPolicy: {
        minApprovals: 1,
        requireQaApproval: false,
        requireOwnerApproval: false,
        blockOnFailedCi: true,
      },
    },
    notifications: {
      channel: 'none',
      minSeverity: 'critical',
      webhookUrl: '',
      recipients: [],
      quietHours: '',
    },
    compliance: {
      retentionDays: 90,
      auditLogEnabled: true,
      dataExportAllowed: false,
      piiMasking: true,
    },
    lifecycleState: 'active',
    updatedAt: now,
    updatedBy,
  }
}
