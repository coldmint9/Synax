import type { FlowConfig } from "./flow.js";
import type { SuperCodingConfig } from "./super-coding.js";
import type { MediaAdapter, MediaCapabilities, MediaModelSelection, ModelCapability } from "./media-generation.js";

export type ProviderStatus = "live" | "experimental" | "inactive";

export type ProviderKind = "api";

export type ApiFormat = "openai" | "openai-responses" | "anthropic" | "jev";

export interface ProviderCaps {
  canFollowUp: boolean;
  canCancel: boolean;
}

export type ReasoningEffort =
  | "none"
  | "low"
  | "medium"
  | "high"
  | "xhigh"
  | "max";

export interface ProviderModelDef {
  media?: MediaCapabilities;
  capabilities?: ModelCapability[];
  inputModalities?: Array<"text" | "image" | "audio" | "video" | "file">;
  outputModalities?: Array<"text" | "image" | "audio" | "video" | "file">;
  id: string;
  label: string;
  isDefault?: boolean;
  maxTokens?: number;
  inputLimit?: number;
  contextLimit?: number;
}

export interface McpServerConfig {
  transport?: "stdio" | "http";
  url?: string;
  headers?: Record<string, string>;
  id: string;
  name: string;
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
  enabled?: boolean;
  builtin?: boolean;
  enabledIntent?: boolean;
  description?: string;
  unavailableReason?: string;
  preparing?: boolean;
  startupTimeoutMs?: number;
  callTimeoutMs?: number;
}

export type WebSearchRouting = "auto" | "remote" | "local" | "disabled";

export type WebSearchEngine = "duckduckgo" | "brave" | "tavily" | "custom";

export type WebSearchAuthType = "none" | "api-key" | "bearer" | "oauth2";

export interface WebSearchAuthConfig {
  type: WebSearchAuthType;
  headerName?: string;
  tokenPrefix?: string;
  apiKey?: string;
  apiKeyMasked?: string;
  bearerToken?: string;
  bearerTokenMasked?: string;
  authorizationUrl?: string;
  tokenUrl?: string;
  clientId?: string;
  clientSecret?: string;
  clientSecretMasked?: string;
  scopes?: string[];
  accessToken?: string;
  accessTokenMasked?: string;
  refreshToken?: string;
  refreshTokenMasked?: string;
  expiresAt?: number;
}

export interface WebSearchConfig {
  routing: WebSearchRouting;
  remote: {
    externalWebAccess: boolean;
    searchContextSize: "low" | "medium" | "high";
  };
  local: {
    engine: WebSearchEngine;
    endpoint?: string;
    method?: "GET" | "POST";
    queryParam?: string;
    resultPath?: string;
    titleField?: string;
    urlField?: string;
    snippetField?: string;
    auth: WebSearchAuthConfig;
  };
}

export interface McpDiscoverySource {
  client: string;
  path: string;
  scope: "project" | "user";
}

export interface DiscoveredMcpServer {
  fingerprint: string;
  server: McpServerConfig;
  sources: McpDiscoverySource[];
}

export interface DiscoveryLocation extends McpDiscoverySource {
  kind: 'mcp' | 'skill'
  status: 'found' | 'missing' | 'error'
  count: number
  message?: string
}
export interface DiscoveredSkill {
  id: string
  name: string
  description: string
  content: string
  installed: boolean
  conflict: boolean
  sources: McpDiscoverySource[]
}

export type ComputerUseStrategyValue = 'auto' | 'direct' | 'jev'

export type ComputerUsePerceptionValue = 'disabled' | 'auto' | 'required'

export interface GlobalComputerUseJevSettings {
  enabled?: boolean
  fallback?: 'direct' | 'fail_closed'
  providerId?: string | null
  model?: string | null
  apiKey?: string
  apiKeyMasked?: string
}

export interface GlobalComputerUseSettings {
  enabled?: boolean
  strategy?: ComputerUseStrategyValue
  perception?: ComputerUsePerceptionValue
  jev?: GlobalComputerUseJevSettings
}

export interface GitLabAccount {
  host: string
  token?: string
  tokenMasked?: string
}

export interface GitLabConfig {
  accounts: GitLabAccount[]
}

export interface AiApiModelsDiscoverRequest {
  providerId?: string;
  format: ApiFormat;
  baseUrl: string;
  apiKey?: string;
}

export interface AiApiModelsDiscoverResponse {
  ok: boolean;
  models: string[];
  modelMetadata?: Record<string, {
    contextLimit?: number;
    inputLimit?: number;
    outputLimit?: number;
    inputModalities?: string[];
    outputModalities?: string[];
    reasoning?: boolean;
    toolCall?: boolean;
  }>;
  source: string;
  error?: string;
  resolvedBaseUrl?: string;
}

export interface ProviderDef {
  id: string;
  label: string;
  description?: string;
  status: ProviderStatus;
  kind: ProviderKind;
  caps: ProviderCaps;
  models: ProviderModelDef[];
}

export interface ProviderConnection {
  mediaAdapter?: MediaAdapter;
  providerId: string;
  baseUrl?: string;
  apiKey?: string;
  apiKeyMasked?: string;
  extra?: Record<string, unknown>;
}

export interface McpDiscoveryResponse {
  servers: DiscoveredMcpServer[];
  scannedFiles: number;
  warnings: Array<{ client: string; path: string; message: string }>;
}

export interface GlobalConfig<Provider = ProviderDef, Connection = ProviderConnection> {
  defaultImageModel?: MediaModelSelection | null;
  defaultVideoModel?: MediaModelSelection | null;
  terminalShellPath?: string;
  inputOptimizationModel?: string;
  version: number;
  providers: Provider[];
  defaultProviderId: string;
  defaultApiProviderId: string;
  providerConnections: Record<string, Connection>;
  mcpServers: McpServerConfig[];
  computerUse?: GlobalComputerUseSettings;
  gitLab?: GitLabConfig;
  webSearch: WebSearchConfig;
  superCoding?: SuperCodingConfig;
  flow?: FlowConfig;
  sessionArchiveRetentionDays?: number | null;
  memoryEnabled?: boolean;
  limits: {
    maxAgentsPerProject: number;
    agentTimeoutMs: number;
  };
  features: {
    allowProjectConnectionOverride: boolean;
  };
  updatedAt: string;
  updatedBy: string;
}

export interface ProjectConfig<Connection = ProviderConnection> {
  projectId: string;
  version: number;
  providerId?: string | null;
  modelId?: string | null;
  providerConnection?: Connection | null;
  limits?: {
    maxAgentsPerProject?: number;
    agentTimeoutMs?: number;
  };
  custom?: Record<string, string>;
  updatedAt: string;
  updatedBy: string;
}

export interface EffectiveConfig<Provider = ProviderDef, Connection = ProviderConnection> {
  providerId: string;
  modelId: string;
  provider: Provider;
  model: ProviderModelDef;
  connection: Connection;
  limits: GlobalConfig["limits"];
}
