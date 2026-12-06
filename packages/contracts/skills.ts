import type { AgentProfileKind } from "./agent-run.js";

export type SkillSourceKind = 'builtin' | 'local' | 'project' | 'remote';
export type SkillSourceType = 'builtin' | 'local' | 'project' | 'well-known' | 'git-index' | 'skills-sh';
export type SkillStatus = 'available' | 'disabled' | 'invalid' | 'update_available';

export interface SkillSourceConfig {
  url?: string;
  repo?: string;
  ref?: string;
  indexPath?: string;
  scanPaths?: string[];
}

export interface SkillSourceRecord<Config = SkillSourceConfig> {
  id: string;
  label: string;
  type: SkillSourceType;
  enabled: boolean;
  priority: number;
  readOnly: boolean;
  config: Config;
  lastSyncAt: string | null;
  lastSyncError: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SkillSummary<Gate extends string = string> {
  id: string;
  name: string;
  label: string;
  description: string;
  sourceId: string;
  sourceKind: SkillSourceKind;
  version: string;
  appliesTo: AgentProfileKind[];
  requiredCapabilities: string[];
  permissionHints: Gate[];
  status: SkillStatus;
  installPath?: string;
  installationId?: string;
  installed?: boolean;
  updateAvailable?: boolean;
  remoteUrl?: string;
  tags?: string[];
}

export interface SkillListResponse<Skill = SkillSummary> {
  items: Skill[];
  total: number;
  hasMore: boolean;
  totalExact?: boolean;
}
