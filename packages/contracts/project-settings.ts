import type { ProviderConnection } from "./runtime-config.js";

export type ProjectVisibility = 'private' | 'internal' | 'public'

export type ProjectLifecycleState = 'active' | 'archived'

export type NotificationChannel = 'email' | 'im' | 'webhook' | 'none'

export type NotificationSeverity = 'info' | 'warning' | 'critical'

export interface ReviewPolicy {
  minApprovals: number
  requireQaApproval: boolean
  requireOwnerApproval: boolean
  blockOnFailedCi: boolean
}

export interface ProjectBasics {
  name: string
  description: string
  environment: 'production' | 'staging' | 'development'
  visibility: ProjectVisibility
  tags: string[]
  ownerMemberId: string
}

export interface CollaborationSettings {
  agentsAllowDirectCommit: boolean
  reviewPolicy: ReviewPolicy
}

export interface NotificationSettings {
  channel: NotificationChannel
  minSeverity: NotificationSeverity
  webhookUrl: string
  recipients: string[]
  quietHours: string
}

export interface ComplianceSettings {
  retentionDays: number
  auditLogEnabled: boolean
  dataExportAllowed: boolean
  piiMasking: boolean
}

export interface CodeModeSettings {
  enabled?: boolean
  mcpTools: string[]
}

export interface HighRiskAuthEnvelope {
  confirmPhrase: string
  securityCode: string
  justification: string
}

export type ComputerUseStrategy = 'auto' | 'direct' | 'jev';
export interface ComputerUseSettings {
  enabled: boolean;
  strategy: ComputerUseStrategy;
  jev?: { enabled: boolean; fallback: 'direct' | 'fail_closed'; providerId?: string; model?: string };
  perception: 'disabled' | 'auto' | 'required';
}

export interface ProjectProviderOverride<Connection = ProviderConnection> {
  providerId?: string | null
  modelId?: string | null
  providerConnection?: Connection | null
  limits?: {
    maxAgentsPerProject?: number
    agentTimeoutMs?: number
  }
}

export interface ProjectSettings<Connection = ProviderConnection> {
  schemaVersion?: 2 | 3 | 4
  projectId: string
  version: number
  basics: ProjectBasics
  provider: ProjectProviderOverride<Connection>
  codeMode?: CodeModeSettings
  computerUse: ComputerUseSettings
  collaboration: CollaborationSettings
  notifications: NotificationSettings
  compliance: ComplianceSettings
  lifecycleState: ProjectLifecycleState
  updatedAt: string
  updatedBy: string
}

export interface UpdateProjectSettingsRequest<Connection = ProviderConnection> {
  basics?: Partial<ProjectBasics>
  provider?: Partial<ProjectProviderOverride<Connection>>
  codeMode?: Partial<CodeModeSettings>
  computerUse?: Partial<ComputerUseSettings>
  collaboration?: Partial<CollaborationSettings>
  notifications?: Partial<NotificationSettings>
  compliance?: Partial<ComplianceSettings>
}
