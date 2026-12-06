import type * as Shared from "../../../../../packages/contracts/runtime-config.js";
export type * from "../../../../../packages/contracts/runtime-config.js";

export interface ProviderDef extends Shared.ProviderDef {
  connectionSchema?: Record<string, unknown>;
}
export interface ProviderConnection extends Shared.ProviderConnection {
  maxRequestBytes?: number;
}
export type GlobalConfig = Shared.GlobalConfig<ProviderDef, ProviderConnection>;
export type ProjectConfig = Shared.ProjectConfig<ProviderConnection>;
export type EffectiveConfig = Shared.EffectiveConfig<ProviderDef, ProviderConnection>;

export type UpdateGlobalConfigRequest = Partial<Omit<GlobalConfig,
  "version" | "updatedAt" | "updatedBy"
>>;
export type UpdateProjectConfigRequest = Omit<ProjectConfig, "projectId" | "version" | "updatedAt" | "updatedBy">;

export interface GlobalConfigResponse {
  config: GlobalConfig;
}

export interface ProjectConfigResponse {
  config: ProjectConfig | null;
}

export interface EffectiveConfigResponse {
  config: EffectiveConfig;
}
