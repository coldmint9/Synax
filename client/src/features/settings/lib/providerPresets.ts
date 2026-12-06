import type {
  ApiFormat,
  GlobalConfig,
  ProviderConnection,
  ProviderDef,
  ReasoningEffort,
} from "../../../shared/contracts/config";
import type { MediaAdapter, MediaCapabilities, ModelCapability } from "../../../shared/contracts/media-generation";

export type DeclaredModelModality = "text" | "image" | "video";

export type ModelMeta = {
  contextLimit?: number;
  inputLimit?: number;
  outputLimit?: number;
  inputModalities?: DeclaredModelModality[];
  outputModalities?: DeclaredModelModality[];
  capabilities?: ModelCapability[];
  media?: MediaCapabilities;
};


export const BUILTIN_API_PROVIDER_IDS = ["openai", "anthropic"] as const;
export const CUSTOM_API_PREFIX = "custom-api:";
export const CC_SWITCH_GATEWAY_ID = "custom-api:cc-switch-gateway";
export const CC_SWITCH_GATEWAY_URL = "http://127.0.0.1:15721";
export const CC_SWITCH_GATEWAY_KEY = "PROXY_MANAGED";
export const CC_SWITCH_CHATGPT_GATEWAY_ID = "custom-api:cc-switch-chatgpt";
export const CC_SWITCH_CHATGPT_GATEWAY_PATH = "/claude-desktop/v1";


export const API_FORMAT_OPTIONS: { key: ApiFormat; label: string }[] = [
  { key: "openai", label: "OpenAI Chat Completions" },
  { key: "openai-responses", label: "OpenAI Responses" },
  { key: "anthropic", label: "Anthropic Messages" },
  { key: "jev", label: "Jev / TypeSafe System One" },
];

export function apiFormatLabel(format: ApiFormat | string): string {
  return (
    API_FORMAT_OPTIONS.find((option) => option.key === format)?.label ?? format
  );
}

export const ALL_REASONING_EFFORTS: ReasoningEffort[] = [
  "none",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];

export const REASONING_EFFORT_LABELS: Record<ReasoningEffort, string> = {
  none: "关闭推理",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "超高",
  max: "最大",
};

export function parseReasoningEfforts(value: unknown): ReasoningEffort[] {
  if (!Array.isArray(value)) return [];
  const configured = new Set(value);
  return ALL_REASONING_EFFORTS.filter((effort) => configured.has(effort));
}





export function providerReasoningEfforts(
  globalConfig: GlobalConfig | null | undefined,
  providerId: string | null | undefined,
): ReasoningEffort[] {
  if (!globalConfig || !providerId) return [];
  const connection = globalConfig.providerConnections?.[providerId];
  if (!connection) return [];
  const listed = parseReasoningEfforts(connection.extra?.reasoningEfforts);
  if (listed.length > 0) return listed;
  const legacy = connection.extra?.defaultReasoningEffort;
  if (
    legacy === "none" ||
    legacy === "low" ||
    legacy === "medium" ||
    legacy === "high" ||
    legacy === "xhigh" ||
    legacy === "max"
  ) {
    return [legacy];
  }
  return [];
}


export function effectiveReasoningEfforts(
  globalConfig: GlobalConfig | null | undefined,
  providerId: string | null | undefined,
): ReasoningEffort[] {
  const configured = providerReasoningEfforts(globalConfig, providerId);
  return configured.length > 0 ? configured : ALL_REASONING_EFFORTS;
}

export type ProviderPreset = {
  providerId: string;
  label: string;
  description: string;
  format: ApiFormat;
  defaultBaseUrl: string;
  defaultModel: string;
  allowBaseUrlEdit: boolean;
};

export type ApiProviderDraft = {
  id: string;
  label: string;
  description: string;
  format: ApiFormat;
  connectionMode?: "direct" | "gateway";
  mediaAdapter?: MediaAdapter;
  baseUrl: string;
  apiKey: string;
  apiKeyMasked: string;
  model: string;
  
  models: string[];
  



  modelOptions: string[];
  
  modelMeta: Record<string, ModelMeta>;
  
  reasoningEfforts: ReasoningEffort[];
  
  maxOutputTokens?: string;
  custom: boolean;
  status: "live" | "experimental" | "inactive";
  showApiKey: boolean;
  discoveringModels: boolean;
  validating: boolean;
  modelMessage: string | null;
  validationMessage: string | null;
};

function normalizedModelId(modelId: string): string {
  return modelId
    .trim()
    .toLowerCase()
    .split("/")
    .pop()!
    .replace(/@[a-z0-9._-]+$/i, "")
    .replace(/[-:]\d{4}-\d{2}-\d{2}(?:[-:]\d+)?$/, "");
}






export function defaultModelMeta(modelId: string): ModelMeta {
  const id = normalizedModelId(modelId);
  const imageGeneration =
    /^(?:gpt-image-|chatgpt-image-|dall-e|imagen|flux|ideogram|stable-diffusion|sdxl|sd3|playground)/i.test(
      id,
    );
  const videoGeneration =
    /^(?:sora|veo|kling|seedance|wan(?:2|\-)|hailuo|luma|runway|pika)/i.test(
      id,
    );
  const vision =
    /(?:gpt-4o|gpt-4\.1|gpt-5|claude-(?:3|4)|gemini|qwen.*vl|deepseek-vl|deepseek-flash|pixtral|llama-3\.2.*vision|llama-4|kimi-k2\.5|omni|vision)/i.test(
      id,
    );

  if (imageGeneration) {
    return {
      inputModalities: ["text", "image"],
      outputModalities: ["image"],
      capabilities: ["image_generation"],
      media: { operations: ["text-to-image", "image-to-image"] },
    };
  }

  if (videoGeneration) {
    return {
      inputModalities: ["text", "image"],
      outputModalities: ["video"],
      capabilities: ["video_generation"],
      media: { operations: ["text-to-video", "image-to-video"] },
    };
  }

  return {
    inputModalities: vision ? ["text", "image"] : ["text"],
    outputModalities: ["text"],
    capabilities: ["chat"],
  };
}






const IMAGE_INPUT_API_FORMATS: ReadonlySet<ApiFormat> = new Set([
  "openai",
  "openai-responses",
  "anthropic",
]);


export function protocolModelDefaults(format: ApiFormat): ModelMeta {
  return IMAGE_INPUT_API_FORMATS.has(format)
    ? { inputModalities: ["text", "image"], outputModalities: ["text"] }
    : {};
}


function explicitModelMeta(meta: ModelMeta | undefined): ModelMeta {
  return Object.fromEntries(
    Object.entries(meta ?? {}).filter(([, value]) => value !== undefined),
  ) as ModelMeta;
}





export function resolveModelMeta(
  draft: ApiProviderDraft,
  modelId: string,
): ModelMeta {
  const defaults = defaultModelMeta(modelId);
  const chatModel = defaults.capabilities?.includes("chat") ?? false;
  return {
    ...defaults,
    ...(chatModel ? protocolModelDefaults(draft.format) : {}),
    ...explicitModelMeta(draft.modelMeta?.[modelId]),
  };
}

export const API_PROVIDER_PRESETS: ProviderPreset[] = [
  {
    providerId: "openai",
    label: "OpenAI",
    description: "OpenAI API",
    format: "openai",
    defaultBaseUrl: "https://api.openai.com/v1",
    defaultModel: "gpt-4o-mini",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "anthropic",
    label: "Anthropic",
    description: "Anthropic Messages API",
    format: "anthropic",
    defaultBaseUrl: "https://api.anthropic.com/v1",
    defaultModel: "claude-3-5-sonnet-latest",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "custom-api:deepseek",
    label: "DeepSeek",
    description: "DeepSeek OpenAI-compatible API",
    format: "openai",
    defaultBaseUrl: "https://api.deepseek.com",
    defaultModel: "deepseek-chat",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "custom-api:openrouter",
    label: "OpenRouter",
    description: "OpenRouter OpenAI-compatible API",
    format: "openai",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    defaultModel: "openai/gpt-4o-mini",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "custom-api:ark",
    label: "ByteDance / Ark",
    description: "ByteDance ModelArk OpenAI-compatible API",
    format: "openai",
    defaultBaseUrl: "https://ark.cn-beijing.volces.com/api/v3",
    defaultModel: "seedance-2.0",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "custom-api:minimax",
    label: "MiniMax",
    description: "MiniMax media API",
    format: "openai",
    defaultBaseUrl: "https://api.minimax.io",
    defaultModel: "MiniMax-H3",
    allowBaseUrlEdit: true,
  },
  {
    providerId: "custom-api:xai",
    label: "xAI",
    description: "xAI OpenAI-compatible API",
    format: "openai",
    defaultBaseUrl: "https://api.x.ai/v1",
    defaultModel: "grok-2-latest",
    allowBaseUrlEdit: true,
  },
];

export const PRESET_BY_PROVIDER_ID = new Map(
  API_PROVIDER_PRESETS.map((p) => [p.providerId, p]),
);








export function providerDisplayLabel(
  providers: Pick<ProviderDef, "id" | "label">[] | undefined,
  providerId: string | null | undefined,
): string | null {
  if (!providerId) return null;
  const label = providers
    ?.find((provider) => provider.id === providerId)
    ?.label?.trim();
  if (label) return label;
  return PRESET_BY_PROVIDER_ID.get(providerId)?.label ?? null;
}


export function modelOptionLabel(
  providers: Pick<ProviderDef, "id" | "label">[] | undefined,
  providerId: string | null | undefined,
  modelLabel: string,
): string {
  const provider = providerDisplayLabel(providers, providerId);
  return provider ? `${provider} · ${modelLabel}` : modelLabel;
}

export const PROVIDER_LOGO_ASSETS: Record<
  string,
  { src: string; invertOnDark?: boolean }
> = {
  openai: { src: "/provider-logos/openai.svg", invertOnDark: true },
  anthropic: { src: "/provider-logos/anthropic.svg" },
  "custom-api:deepseek": { src: "/provider-logos/deepseek.png" },
  "custom-api:openrouter": {
    src: "/provider-logos/openrouter.svg",
    invertOnDark: true,
  },
  "custom-api:ark": { src: "/provider-logos/volcengine.svg" },
  "custom-api:minimax": { src: "/provider-logos/minimax.svg" },
  "custom-api:xai": { src: "/provider-logos/xai.ico", invertOnDark: true },
};

export function defaultBaseUrl(format: ApiFormat) {
  return format === "anthropic"
    ? "https://api.anthropic.com/v1"
    : format === "jev"
      ? "https://openrouter.ai/api"
    : "https://api.openai.com/v1";
}

export function defaultModel(format: ApiFormat) {
  if (format === "anthropic") return "claude-3-5-sonnet-latest";
  if (format === "jev") return "jev-latest";
  return "gpt-4o-mini";
}

function defaultBaseUrlForDraft(draft: ApiProviderDraft, format: ApiFormat): string {
  if (draft.id.includes("openrouter")) {
    return format === "jev"
      ? "https://openrouter.ai/api"
      : "https://openrouter.ai/api/v1";
  }
  return defaultBaseUrl(format);
}

function defaultModelForDraft(draft: ApiProviderDraft, format: ApiFormat): string {
  if (format === "jev") return "jev-latest";
  if (draft.id.includes("openrouter")) return "openai/gpt-4o-mini";
  return defaultModel(format);
}





export function applyProtocolDefaults(
  draft: ApiProviderDraft,
  next: ApiFormat,
): ApiProviderDraft {
  if (draft.format === next) return draft;
  const baseUrl =
    !draft.baseUrl.trim() ||
    draft.baseUrl.trim() === defaultBaseUrlForDraft(draft, draft.format)
      ? defaultBaseUrlForDraft(draft, next)
      : draft.baseUrl;
  const model = draft.custom
    ? draft.model
    : !draft.model.trim() || draft.model.trim() === defaultModelForDraft(draft, draft.format)
      ? defaultModelForDraft(draft, next)
      : draft.model;
  return { ...draft, format: next, baseUrl, model };
}

export function isBuiltinApiProviderId(id: string): boolean {
  return id === "openai" || id === "anthropic";
}

export function isConfiguredProvider(draft: ApiProviderDraft): boolean {
  return Boolean(draft.apiKey.trim() || draft.apiKeyMasked.trim());
}

export function normalizeModelList(models: string[], model: string): string[] {
  const merged = [...models];
  if (model && !merged.includes(model)) merged.unshift(model);
  return Array.from(new Set(merged.map((s) => s.trim()).filter(Boolean)));
}


export function mergeModelOptions(
  ...lists: Array<string[] | undefined>
): string[] {
  return Array.from(
    new Set(
      lists
        .flatMap((list) => list ?? [])
        .map((item) => item.trim())
        .filter(Boolean),
    ),
  );
}





export function configuredModelList(draft: Pick<ApiProviderDraft, "models" | "model">): string[] {
  return mergeModelOptions(draft.models, [draft.model]);
}





export function modelsWithContextLimit(
  draft: ApiProviderDraft,
): Array<{ id: string; contextLimit: number }> {
  const out: Array<{ id: string; contextLimit: number }> = [];
  for (const id of configuredModelList(draft)) {
    const contextLimit = draft.modelMeta?.[id]?.contextLimit;
    if (typeof contextLimit === "number" && contextLimit > 0)
      out.push({ id, contextLimit });
  }
  return out;
}





export function toggleModelSelection(
  draft: ApiProviderDraft,
  candidate: string,
): ApiProviderDraft {
  const model = candidate.trim();
  if (!model || model === draft.model) return draft;
  if (draft.models.includes(model)) {
    return { ...draft, models: draft.models.filter((item) => item !== model) };
  }
  return { ...draft, models: mergeModelOptions(draft.models, [model]) };
}


export function selectDefaultModel(
  draft: ApiProviderDraft,
  candidate: string,
): ApiProviderDraft {
  const model = candidate.trim();
  if (!model || model === draft.model) return draft;
  return { ...draft, model, models: mergeModelOptions(draft.models, [model]) };
}






export function toggleModelContextLimit(
  draft: ApiProviderDraft,
  modelId: string,
  enabled: boolean,
  contextLimit = 1_000_000,
): ApiProviderDraft {
  const model = modelId.trim();
  if (!model) return draft;
  return {
    ...draft,
    modelMeta: {
      ...draft.modelMeta,
      [model]: {
        ...(draft.modelMeta?.[model] ?? {}),
        contextLimit: enabled ? contextLimit : undefined,
      },
    },
  };
}

export function resolveFormat(
  providerId: string,
  connection?: ProviderConnection,
): ApiFormat {
  const raw = connection?.extra?.apiFormat;
  if (raw === "anthropic") return "anthropic";
  if (raw === "openai-responses") return "openai-responses";
  if (raw === "openai") return "openai";
  return (
    PRESET_BY_PROVIDER_ID.get(providerId)?.format ??
    (providerId === "anthropic" ? "anthropic" : "openai")
  );
}

export function resolveModel(
  provider: ProviderDef,
  connection: ProviderConnection | undefined,
  format: ApiFormat,
): string {
  const model =
    typeof connection?.extra?.model === "string"
      ? connection.extra.model.trim()
      : "";
  if (model) return model;
  const presetModel = PRESET_BY_PROVIDER_ID.get(provider.id)?.defaultModel;
  if (presetModel) return presetModel;
  const defaultProviderModel =
    provider.models.find((m) => m.isDefault)?.id ?? provider.models[0]?.id;
  if (defaultProviderModel) return defaultProviderModel;
  return isBuiltinApiProviderId(provider.id) ? defaultModel(format) : "";
}

export function fallbackBuiltinApiProvider(
  providerId: "openai" | "anthropic",
): ProviderDef {
  const preset = PRESET_BY_PROVIDER_ID.get(providerId);
  const format: ApiFormat =
    preset?.format ?? (providerId === "anthropic" ? "anthropic" : "openai");
  const model = preset?.defaultModel ?? defaultModel(format);
  return {
    id: providerId,
    label: preset?.label ?? providerId,
    description: preset?.description,
    status: "live",
    kind: "api",
    caps: { canFollowUp: true, canCancel: true },
    models: [{ id: model, label: model, isDefault: true }],
  };
}

export function buildApiDrafts(
  globalConfig: GlobalConfig,
  providers: ProviderDef[],
): ApiProviderDraft[] {
  const providerMap = new Map<string, ProviderDef>();
  for (const provider of providers) {
    if (provider.kind === "api") providerMap.set(provider.id, provider);
  }
  for (const id of BUILTIN_API_PROVIDER_IDS) {
    if (!providerMap.has(id))
      providerMap.set(id, fallbackBuiltinApiProvider(id));
  }
  const sorted = Array.from(providerMap.values()).sort((a, b) => {
    const ap = PRESET_BY_PROVIDER_ID.has(a.id);
    const bp = PRESET_BY_PROVIDER_ID.has(b.id);
    if (ap && !bp) return -1;
    if (!ap && bp) return 1;
    return a.label.localeCompare(b.label);
  });
  return sorted.map((provider) => {
    const preset = PRESET_BY_PROVIDER_ID.get(provider.id);
    const connection = globalConfig.providerConnections[provider.id];
    const format = resolveFormat(provider.id, connection);
    const model = resolveModel(provider, connection, format);
    return {
      id: provider.id,
      label: provider.label || preset?.label || provider.id,
      description: provider.description ?? preset?.description ?? "",
      format,
      connectionMode: connection?.extra?.connectionMode === "gateway" ? "gateway" : "direct",
      mediaAdapter: connection?.mediaAdapter,
      baseUrl:
        connection?.baseUrl ?? preset?.defaultBaseUrl ?? defaultBaseUrl(format),
      apiKey: "",
      apiKeyMasked: connection?.apiKeyMasked ?? "",
      maxOutputTokens: typeof connection?.extra?.maxOutputTokens === "number" ? String(connection.extra.maxOutputTokens) : "",
      model,
      models: normalizeModelList(
        provider.models.map((m) => m.id),
        model,
      ),
      modelOptions: normalizeModelList(
        provider.models.map((m) => m.id),
        model,
      ),
      modelMeta: Object.fromEntries(
        provider.models
          .filter(
            (m) =>
              typeof m.contextLimit === "number" ||
              typeof m.inputLimit === "number" ||
              typeof m.maxTokens === "number" ||
              m.inputModalities ||
              m.outputModalities ||
              m.capabilities ||
              m.media,
          )
          .map((m) => [
            m.id,
            {
              contextLimit: m.contextLimit,
              inputLimit: m.inputLimit,
              outputLimit: m.maxTokens,
              inputModalities: m.inputModalities?.filter(
                (modality): modality is DeclaredModelModality => ["text", "image", "video"].includes(modality),
              ),
              outputModalities: m.outputModalities?.filter(
                (modality): modality is DeclaredModelModality => ["text", "image", "video"].includes(modality),
              ),
              capabilities: m.capabilities,
              media: m.media,
            },
          ]),
      ),
      reasoningEfforts: providerReasoningEfforts(globalConfig, provider.id),
      custom: !preset,
      status: provider.status,
      showApiKey: false,
      discoveringModels: false,
      validating: false,
      modelMessage: null,
      validationMessage: null,
    };
  });
}

export function createDraftFromPreset(
  preset: ProviderPreset,
): ApiProviderDraft {
  return {
    id: preset.providerId,
    label: preset.label,
    description: preset.description,
    format: preset.format,
    baseUrl: preset.defaultBaseUrl,
    apiKey: "",
    apiKeyMasked: "",
    model: preset.defaultModel,
    models: [preset.defaultModel],
    modelOptions: [preset.defaultModel],
    modelMeta: {},
    reasoningEfforts: [],
    custom: false,
    status: "live",
    showApiKey: false,
    discoveringModels: false,
    validating: false,
    modelMessage: null,
    validationMessage: null,
  };
}

export function createCustomDraft(
  existing: ApiProviderDraft[],
): ApiProviderDraft {
  const count = existing.filter((d) => d.custom).length + 1;
  return {
    id: `${CUSTOM_API_PREFIX}${Date.now()}`,
    label: `Custom API ${count}`,
    description: "",
    format: "openai",
    connectionMode: "direct",
    baseUrl: "",
    apiKey: "",
    apiKeyMasked: "",
    model: "",
    models: [],
    modelOptions: [],
    modelMeta: {},
    reasoningEfforts: [],
    custom: true,
    status: "live",
    showApiKey: false,
    discoveringModels: false,
    validating: false,
    modelMessage: null,
    validationMessage: null,
  };
}


export function createCcSwitchGatewayDraft(): ApiProviderDraft {
  return {
    ...createCustomDraft([]),
    id: CC_SWITCH_GATEWAY_ID,
    label: "CC Switch",
    format: "anthropic",
    connectionMode: "gateway",
    baseUrl: CC_SWITCH_GATEWAY_URL,
    apiKey: CC_SWITCH_GATEWAY_KEY,
    model: "claude-sonnet-5",
    models: ["claude-sonnet-5"],
    modelOptions: ["claude-sonnet-5"],
  };
}


export function createCcSwitchChatGptDraft(): ApiProviderDraft {
  const alias = "claude-sonnet-5";
  return {
    ...createCustomDraft([]),
    id: CC_SWITCH_CHATGPT_GATEWAY_ID,
    label: "CC Switch · ChatGPT",
    format: "anthropic",
    connectionMode: "gateway",
    baseUrl: `${CC_SWITCH_GATEWAY_URL}${CC_SWITCH_CHATGPT_GATEWAY_PATH}`,
    model: alias,
    models: [alias],
    modelOptions: [alias],
  };
}

export function draftToProviderDef(draft: ApiProviderDraft): ProviderDef {
  return {
    id: draft.id,
    label: draft.label.trim() || draft.id,
    description: draft.description.trim() || undefined,
    status: draft.status,
    kind: "api",
    caps: { canFollowUp: true, canCancel: true },
    models: normalizeModelList(draft.models, draft.model).map((id) => {
      const meta = resolveModelMeta(draft, id);
      return {
        id,
        label: id,
        isDefault: id === draft.model,
        ...(meta.inputModalities ? { inputModalities: meta.inputModalities } : {}),
        ...(meta.outputModalities ? { outputModalities: meta.outputModalities } : {}),
        ...(meta.contextLimit ? { contextLimit: meta.contextLimit } : {}),
        ...(meta.inputLimit ? { inputLimit: meta.inputLimit } : {}),
        ...(meta.outputLimit ? { maxTokens: meta.outputLimit } : {}),
        ...(meta.capabilities ? { capabilities: meta.capabilities } : {}),
        ...(meta.media ? { media: meta.media } : {}),
      };
    }),
  };
}

export function draftToConnection(draft: ApiProviderDraft): ProviderConnection {
  return {
    providerId: draft.id,
    mediaAdapter: draft.mediaAdapter ?? (draft.id === "openai" ? "openai" : draft.id.includes("openrouter") ? "openrouter" : draft.id.includes("xai") ? "xai" : draft.id.includes("ark") ? "ark" : draft.id.includes("minimax") ? "minimax" : undefined),
    baseUrl: draft.baseUrl || undefined,
    apiKey: draft.apiKey || undefined,
    apiKeyMasked: draft.apiKey ? undefined : draft.apiKeyMasked || undefined,
    extra: {
      kind: "api",
      apiFormat: draft.format,
      ...(draft.connectionMode === "gateway" ? { connectionMode: "gateway" } : {}),
      model: draft.model || undefined,
      ...(draft.maxOutputTokens?.trim() ? { maxOutputTokens: Number(draft.maxOutputTokens) } : {}),
      ...(draft.reasoningEfforts?.length
        ? { reasoningEfforts: parseReasoningEfforts(draft.reasoningEfforts) }
        : {}),
    },
  };
}

export function upsertDraft(
  drafts: ApiProviderDraft[],
  draft: ApiProviderDraft,
): ApiProviderDraft[] {
  const existing = drafts.find((d) => d.id === draft.id);
  const mergedMeta: ApiProviderDraft["modelMeta"] = {
    ...(existing?.modelMeta ?? {}),
    ...(draft.modelMeta ?? {}),
  };
  const normalized = {
    ...draft,
    label: draft.label.trim() || draft.id,
    model: draft.model.trim(),
    models: normalizeModelList(draft.models, draft.model.trim()),
    modelOptions: mergeModelOptions(
      existing?.modelOptions,
      draft.modelOptions,
      draft.models,
      [draft.model],
    ),
    modelMeta: mergedMeta,
    reasoningEfforts:
      draft.reasoningEfforts ?? existing?.reasoningEfforts ?? [],
  };
  if (drafts.some((d) => d.id === normalized.id)) {
    return drafts.map((d) => (d.id === normalized.id ? normalized : d));
  }
  return [...drafts, normalized];
}
