import type {
  AiApiModelsDiscoverResponse,
  ApiFormat,
  ProviderModelDef,
} from "../../infrastructure/runtime/config/config-types.js";







const NON_CHAT_MODEL =
  /(?:^|[-_/])(?:embedding|rerank(?:er)?|tts|whisper|moderation|dall-e|gpt-image|chatgpt-image|imagen|flux|ideogram|sdxl|sd3|sora|veo|kling|seedance|hailuo|pika|imagine)(?:[-_/]|$)/i;

export function isChatModel(id: string): boolean {
  const value = id.trim();
  return value.length > 0 && !NON_CHAT_MODEL.test(value);
}


export function chatModelIds(models: readonly string[]): string[] {
  return [...new Set(models.map((model) => model.trim()).filter(isChatModel))];
}


export type ChatModelFallback = Pick<
  ProviderModelDef,
  "contextLimit" | "inputModalities"
>;

export type ModelModalities = Pick<
  ProviderModelDef,
  "inputModalities" | "outputModalities"
>;

const MODALITIES = ["text", "image", "audio", "video", "file"] as const;
type Modality = (typeof MODALITIES)[number];

function knownModalities(values: readonly string[] | undefined): Modality[] {
  const allowed = new Set<string>(MODALITIES);
  return (values ?? []).filter((value): value is Modality => allowed.has(value));
}







const IMAGE_INPUT_FORMATS: ReadonlySet<ApiFormat> = new Set([
  "openai",
  "openai-responses",
  "anthropic",
]);


export function protocolModelModalities(format: ApiFormat): ModelModalities {
  return IMAGE_INPUT_FORMATS.has(format)
    ? { inputModalities: ["text", "image"], outputModalities: ["text"] }
    : {};
}






export function chatModelDefs(
  discovery: Pick<AiApiModelsDiscoverResponse, "models" | "modelMetadata">,
  options: {
    defaultModel?: string;
    fallback?: (id: string) => ChatModelFallback | undefined;
    
    defaults?: ModelModalities;
  },
): ProviderModelDef[] {
  const ids = chatModelIds(discovery.models);
  if (ids.length === 0) return [];

  const defaultModel =
    options.defaultModel && ids.includes(options.defaultModel)
      ? options.defaultModel
      : ids[0]!;

  return ids.map((id) => {
    const meta = discovery.modelMetadata?.[id];
    const fallback = options.fallback?.(id);
    const contextLimit = meta?.contextLimit ?? fallback?.contextLimit;
    const inputModalities = knownModalities(
      meta?.inputModalities ?? fallback?.inputModalities ?? options.defaults?.inputModalities,
    );
    const outputModalities = knownModalities(
      meta?.outputModalities ?? options.defaults?.outputModalities,
    );
    return {
      id,
      label: id,
      isDefault: id === defaultModel,
      capabilities: ["chat"],
      ...(contextLimit ? { contextLimit } : {}),
      ...(inputModalities.length ? { inputModalities } : {}),
      ...(outputModalities.length ? { outputModalities } : {}),
    };
  });
}
