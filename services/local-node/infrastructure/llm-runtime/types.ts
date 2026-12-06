import type { InputModality } from "../../modules/agent-runtime/content-parts.js";
import type { ModelMessage } from "./contracts.js";
import type { ToolChoice, ToolSet } from "./contracts.js";
import type {
  ApiFormat,
  GlobalConfig,
  ProjectConfig,
} from "../runtime/config/config-types.js";
import type { LlmHookContext } from "./llm-hooks.js";

export type LlmPurpose =
  | "analyze"
  | "reanalyze"
  | "semantic"
  | "seed"
  | "review"
  | "context-signal"
  | "validate";

export interface ModelsDevModel {
  modalities?: { input?: InputModality[]; output?: string[] };
  id: string;
  name?: string;
  family?: string;
  reasoning?: boolean;
  tool_call?: boolean;
  limit?: {
    context?: number;
    input?: number;
    output?: number;
  };
}

export interface ModelsDevProvider {
  id: string;
  name: string;
  npm?: string;
  api?: string;
  env?: string[];
  doc?: string;
  models: Record<string, ModelsDevModel>;
}

export interface RuntimeModel {
  supportedReasoningEfforts?: string[];
  inputModalities?: InputModality[];
  outputModalities?: string[];
  id: string;
  label: string;
  isDefault?: boolean;
  
  maxTokens?: number;
  contextLimit?: number;
  inputLimit?: number;
  toolCall?: boolean;
  reasoning?: boolean;
}

export interface RuntimeProvider {
  id: string;
  label: string;
  description?: string;
  npm?: string;
  api?: string;
  env: string[];
  doc?: string;
  supported: boolean;
  models: RuntimeModel[];
}

export interface RuntimeCatalog {
  providers: RuntimeProvider[];
  fetchedAt: string;
  source: "remote" | "cache" | "snapshot";
}

export type LlmGatewayMessage =
  | Extract<ModelMessage, { role: "system" }>
  | Extract<ModelMessage, { role: "user" | "assistant" | "tool" }>;

export interface LlmGatewayRequest {
  providerOptions?: import("./contracts.js").ProviderOptions;
  projectId?: string;
  purpose: LlmPurpose | string;
  model?: string;
  messages: LlmGatewayMessage[];
  temperature?: number;
  
  reasoningEffort?: "none" | "low" | "medium" | "high" | "xhigh" | "max";
  
  responseOptions?: LlmResponseOptions;
  maxTokens?: number;
  stop?: string[];
  tools?: ToolSet;
  toolChoice?: ToolChoice<ToolSet>;
  activeTools?: string[];
  maxRetries?: number;
  

  retryAfterContent?: boolean;
  cacheControl?: boolean;
  
  previousHistoryAnchor?: { version: 1; fingerprint: string };
  
  onRequestPrepared?: (prepared: {
    messages: LlmGatewayMessage[];
    historyAnchor: { version: 1; fingerprint: string };
    historyAnchorStatus: "cold" | "matched" | "changed" | "evicted";
  }) => void | Promise<void>;
  
  cacheDiagnosticsContext?: {
    requestId: string;
    source: "main" | "subsession" | "auxiliary";
    phase: "cold" | "continuous" | "post-compaction";
  };
  hookContext?: LlmHookContext;
}





export interface LlmResponseOptions {
  conversation?: string;
  include?: Array<
    | "reasoning.encrypted_content"
    | "file_search_call.results"
    | "message.output_text.logprobs"
    | string
  >;
  instructions?: string;
  metadata?: Record<string, string>;
  maxToolCalls?: number;
  parallelToolCalls?: boolean;
  previousResponseId?: string;
  promptCacheKey?: string;
  promptCacheRetention?: "in_memory" | "24h";
  reasoningSummary?: string;
  
  forceReasoning?: boolean;
  serviceTier?: "auto" | "flex" | "priority" | "default";
  store?: boolean;
  truncation?: "auto" | "disabled";
}

export interface LlmGatewayConfig {
  backend?: "Synax-gateway" | "mock";
  purpose: LlmPurpose | string;
  projectId?: string;
  model?: string;
  smallModel?: boolean;
}

export interface ModelOverrideConfig {
  inputModalities?: InputModality[];
  outputModalities?: InputModality[];
  label?: string;
}

export interface ResolvedProviderConfig {
  providerId: string;
  
  maxOutputTokens?: number;
  
  maxRequestBytes?: number;
  
  supportedReasoningEfforts?: string[];
  
  suppressBetaHeaders?: boolean;
  

  reservedToolPrefixes?: string[];
  
  apiFormat?: ApiFormat;
  baseUrl?: string;
  apiKey?: string;
  apiKeyMasked?: string;
  options?: Record<string, unknown>;
  whitelist?: string[];
  blacklist?: string[];
  models?: Record<string, ModelOverrideConfig>;
}

export interface ResolvedModelSelection {
  model: string;
  providerId: string;
  modelId: string;
  
  apiFormat: ApiFormat;
  provider: RuntimeProvider;
  modelDef: RuntimeModel;
  config: ResolvedProviderConfig;
}

export interface ResolveLlmSelectionInput {
  catalog: RuntimeCatalog;
  globalConfig: GlobalConfig;
  projectConfig?: ProjectConfig | null;
  purpose: string;
  





  modelOverride?: string | null;
  useSmallModel?: boolean;
}

export interface ValidateLlmRequest {
  providerId?: string;
  model: string;
  apiFormat?: ApiFormat;
  baseUrl?: string;
  apiKey?: string;
  options?: Record<string, unknown>;
}
