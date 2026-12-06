import type * as SkillContracts from "../../../../packages/contracts/skills.js";
export type { SkillSourceKind, SkillSourceType, SkillStatus } from "../../../../packages/contracts/skills.js";
import type { AgentProfileKind, InternalGate } from '../agent-runtime/contracts.js';

export type SkillInstallStatus = 'installed' | 'disabled' | 'update_available';

export type SkillInjectionMode = 'on-demand' | 'deterministic';

export interface SkillSourceConfig extends SkillContracts.SkillSourceConfig {
  contentBase?: 'repo-root' | 'index-dir';
  scanRoot?: string;
  defaultQuery?: string;
  view?: 'all-time' | 'trending' | 'hot';
  baseUrl?: string;
  authTokenRef?: string;
}

export type SkillSourceRecord = SkillContracts.SkillSourceRecord<SkillSourceConfig>;

export interface SkillCatalogEntry {
  id: string;
  sourceId: string;
  name: string;
  description: string;
  version?: string;
  remoteUrl: string;
  contentDigest?: string;
  installCount?: number;
  tags: string[];
  indexedAt: string;
}

export interface SkillInstallRecord {
  id: string;
  sourceId: string;
  name: string;
  version?: string;
  label?: string;
  description: string;
  installPath: string;
  contentDigest?: string;
  appliesTo: AgentProfileKind[];
  requiredCapabilities: string[];
  status: SkillInstallStatus;
  installedAt: string;
  updatedAt: string;
  
  requiresAccounts?: string[];
}

export interface SkillSummary extends SkillContracts.SkillSummary<InternalGate> {
  profileIds?: string[];
  injection?: SkillInjectionMode;
  requiresAccounts?: string[];
  contentDigest?: string;
  installCount?: number;
}

export interface SkillDetail extends SkillSummary {
  content: string;
}

export interface ParsedSkillFile {
  name: string;
  label: string;
  description: string;
  version: string;
  appliesTo: AgentProfileKind[];
  profileIds: string[];
  injection: SkillInjectionMode;
  requiredCapabilities: string[];
  permissionHints: InternalGate[];
  requiresAccounts: string[];
  content: string;
  installPath: string;
}

export interface SkillListQuery {
  profileId?: string;
  projectId?: string;
  q?: string;
  sourceId?: string;
  installedOnly?: boolean;
  
  includeDisabled?: boolean;
  includeUnmounted?: boolean;
  limit?: number;
  offset?: number;
}

export type SkillListResult = SkillContracts.SkillListResponse<SkillSummary>;
