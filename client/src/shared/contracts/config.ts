import type {
  CcSwitchConflictPolicy,
  CcSwitchImportItem,
  CcSwitchSkippedProvider,
  CcSwitchImportAction,
} from "../../../../packages/contracts/cc-switch.js";
export type {
  CcSwitchConflictKind,
  CcSwitchConflictPolicy,
  CcSwitchImportItem,
  CcSwitchSkippedProvider,
  CcSwitchImportAction,
} from "../../../../packages/contracts/cc-switch.js";

import type * as Shared from "../../../../packages/contracts/runtime-config.js";
import type { ApiFormat, ProviderDef } from "../../../../packages/contracts/runtime-config.js";
export type * from "../../../../packages/contracts/runtime-config.js";

export interface GlobalConfig extends Shared.GlobalConfig {
  memoryProfilesEnabled?: boolean;
  memoryCorrectionsEnabled?: boolean;
  memorySubjectId?: string;
}
export interface McpDiscoveryResponse extends Shared.McpDiscoveryResponse {
  unsupported: Array<Shared.McpDiscoverySource & { name: string; reason: string }>;
}

export type UpdateGlobalConfigRequest = Partial<Omit<GlobalConfig,
  "version" | "updatedAt" | "updatedBy" | "superCoding" | "flow"
>>;
export type UpdateProjectConfigRequest = Omit<ProjectConfig, "projectId" | "version" | "updatedAt" | "updatedBy">;

export type EffectiveConfig = Shared.EffectiveConfig;
export type ProjectConfig = Shared.ProjectConfig;

export interface GlobalConfigResponse {
  config: GlobalConfig;
}

export interface ProjectConfigResponse {
  config: ProjectConfig | null;
}

export interface EffectiveConfigResponse {
  config: EffectiveConfig;
}

export interface ProviderListResponse {
  providers: ProviderDef[];
}

export interface CcSwitchPreviewResponse {
  available: boolean;
  sourcePath: string;
  items: CcSwitchImportItem[];
  unsupported: CcSwitchSkippedProvider[];
  skipped: CcSwitchSkippedProvider[];
  warnings: string[];
}

export interface CcSwitchImportRequest {
  keys: string[];
  onConflict?: CcSwitchConflictPolicy;
  validate?: boolean;
}

export interface CcSwitchImportResponse {
  config: GlobalConfig;
  imported: CcSwitchImportAction[];
  skipped: CcSwitchImportAction[];
  warnings: string[];
}

export interface AiApiValidateRequest {
  providerId?: string;
  format: ApiFormat;
  baseUrl: string;
  apiKey?: string;
  model: string;
}

export interface AiApiValidateResponse {
  ok: boolean;
  message?: string;
  error?: string;
  resolvedBaseUrl?: string;
}
