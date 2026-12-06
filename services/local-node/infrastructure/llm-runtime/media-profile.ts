import type { ApiFormat } from "../runtime/config/config-types.js";
import type { InputModality } from "../../modules/agent-runtime/content-parts.js";
import {
  MAX_FILE_BYTES,
} from "../../modules/agent-runtime/content-parts.js";





export interface MediaLimits {
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFiles?: number;
}

export interface MediaSpec {
  
  carriers: InputModality[];
  
  mediaTypes?: string[];
  limits?: MediaLimits;
}

export interface AdapterMediaProfile {
  
  carriers?: InputModality[];
  mediaTypes?: string[];
  limits?: MediaLimits;
  
  byApiFormat?: Partial<Record<ApiFormat, MediaSpec>>;
  




  unverified?: true;
}

export const NATIVE_IMAGE_MEDIA_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
];
const DOCUMENT_TYPES = ["application/pdf", "text/plain"];
const RESPONSES_DOCUMENT_TYPES = [
  ...DOCUMENT_TYPES,
  "text/csv",
  "application/json",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation",
];
const CHAT_AUDIO_TYPES = ["audio/wav", "audio/mpeg"];


const OPENAI_CHAT_SPEC: MediaSpec = {
  carriers: ["text", "image", "audio", "file"],
  mediaTypes: [...NATIVE_IMAGE_MEDIA_TYPES, "application/pdf", ...CHAT_AUDIO_TYPES],
  limits: {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_FILE_BYTES,
    maxFiles: 500,
  },
};
const OPENAI_RESPONSES_SPEC: MediaSpec = {
  carriers: ["text", "image", "file"],
  mediaTypes: [...NATIVE_IMAGE_MEDIA_TYPES, ...RESPONSES_DOCUMENT_TYPES],
  limits: {
    maxFileBytes: MAX_FILE_BYTES,
    maxTotalBytes: MAX_FILE_BYTES,
    maxFiles: 500,
  },
};


const IMAGE_ONLY_SPEC: MediaSpec = {
  carriers: ["text", "image"],
  mediaTypes: NATIVE_IMAGE_MEDIA_TYPES,
};


const UNVERIFIED_ADAPTER: AdapterMediaProfile = { unverified: true };






export const ADAPTER_MEDIA_PROFILES: Record<string, AdapterMediaProfile> = {
  "@ai-sdk/anthropic": {
    carriers: ["text", "image", "file"],
    mediaTypes: [...NATIVE_IMAGE_MEDIA_TYPES, ...DOCUMENT_TYPES],
    limits: { maxFileBytes: 5 * 1024 * 1024, maxTotalBytes: 24 * 1024 * 1024 },
  },
  "@ai-sdk/cerebras": UNVERIFIED_ADAPTER,
  "@ai-sdk/cohere": UNVERIFIED_ADAPTER,
  "@ai-sdk/deepinfra": UNVERIFIED_ADAPTER,
  "@ai-sdk/deepseek": IMAGE_ONLY_SPEC,
  "@ai-sdk/google": {
    carriers: ["text", "image", "audio", "video", "file"],
    mediaTypes: [
      ...NATIVE_IMAGE_MEDIA_TYPES,
      ...DOCUMENT_TYPES,
      "audio/*",
      "video/*",
    ],
    limits: { maxFileBytes: 20 * 1024 * 1024, maxTotalBytes: 20 * 1024 * 1024 },
  },
  "@ai-sdk/groq": IMAGE_ONLY_SPEC,
  "@ai-sdk/mistral": IMAGE_ONLY_SPEC,
  "@ai-sdk/open-responses": OPENAI_RESPONSES_SPEC,
  "@ai-sdk/openai": {
    ...OPENAI_CHAT_SPEC,
    byApiFormat: { "openai-responses": OPENAI_RESPONSES_SPEC },
  },
  "@ai-sdk/openai-compatible": OPENAI_CHAT_SPEC,
  "@ai-sdk/perplexity": IMAGE_ONLY_SPEC,
  "@ai-sdk/togetherai": UNVERIFIED_ADAPTER,
  "@ai-sdk/xai": IMAGE_ONLY_SPEC,
  "@openrouter/ai-sdk-provider": UNVERIFIED_ADAPTER,
};

export interface EndpointMediaContext {
  providerId?: string;
  modelId?: string;
  baseUrl?: string;
}

export interface EndpointMediaProfile {
  id: string;
  
  doc: string;
  matches(context: EndpointMediaContext): boolean;
  
  restrict: MediaSpec;
}

function mentions(
  context: EndpointMediaContext,
  fragment: string,
): boolean {
  return [context.providerId, context.modelId, context.baseUrl].some((value) =>
    value?.toLowerCase().includes(fragment),
  );
}





export const ENDPOINT_MEDIA_PROFILES: EndpointMediaProfile[] = [
  {
    id: "deepseek",
    doc: "https://api-docs.deepseek.com/guides/vision",
    
    matches: (context) => mentions(context, "deepseek"),
    restrict: {
      
      carriers: ["text", "image"],
      
      mediaTypes: NATIVE_IMAGE_MEDIA_TYPES,
      limits: {
        
        maxFileBytes: 32 * 1024 * 1024,
        maxTotalBytes: 48 * 1024 * 1024,
        maxFiles: 600,
      },
    },
  },
];

export interface ResolvedMediaProfile {
  
  carriers?: InputModality[];
  mediaTypes?: string[];
  limits: MediaLimits;
  
  endpointIds: string[];
}


function patternCovers(outer: string, inner: string): boolean {
  if (outer === inner) return true;
  if (!outer.endsWith("/*")) return false;
  return inner.startsWith(outer.slice(0, -1));
}

function intersectPatterns(
  left?: string[],
  right?: string[],
): string[] | undefined {
  if (!left) return right;
  if (!right) return left;
  const narrowed = left.filter((pattern) =>
    right.some((other) => patternCovers(other, pattern)),
  );
  return [...new Set(narrowed)];
}

function minimumLimit(
  ...values: Array<number | undefined>
): number | undefined {
  const present = values.filter((value): value is number => value !== undefined);
  return present.length ? Math.min(...present) : undefined;
}

function intersectLimits(
  ...layers: Array<MediaLimits | undefined>
): MediaLimits {
  const key = (name: keyof MediaLimits) =>
    minimumLimit(...layers.map((layer) => layer?.[name]));
  return {
    maxFileBytes: key("maxFileBytes"),
    maxTotalBytes: key("maxTotalBytes"),
    maxFiles: key("maxFiles"),
  };
}

function adapterSpec(
  profile: AdapterMediaProfile | undefined,
  apiFormat?: ApiFormat,
): AdapterMediaProfile | MediaSpec | undefined {
  if (!profile) return undefined;
  const override = apiFormat ? profile.byApiFormat?.[apiFormat] : undefined;
  return override ?? profile;
}





export function resolveMediaProfile(input: {
  npm?: string;
  apiFormat?: ApiFormat;
  providerId?: string;
  modelId?: string;
  baseUrl?: string;
}): ResolvedMediaProfile {
  const adapter = adapterSpec(
    input.npm ? ADAPTER_MEDIA_PROFILES[input.npm] : undefined,
    input.apiFormat,
  );
  const endpoints = ENDPOINT_MEDIA_PROFILES.filter((profile) =>
    profile.matches(input),
  );
  const carriers = [adapter, ...endpoints.map((e) => e.restrict)]
    .map((layer) => layer?.carriers)
    .reduce<InputModality[] | undefined>(
      (current, next) =>
        current === undefined
          ? next
          : next === undefined
            ? current
            : current.filter((modality) => next.includes(modality)),
      undefined,
    );
  const mediaTypes = [adapter, ...endpoints.map((e) => e.restrict)].reduce<
    string[] | undefined
  >(
    (current, layer) => intersectPatterns(current, layer?.mediaTypes),
    undefined,
  );
  return {
    carriers,
    mediaTypes,
    limits: intersectLimits(
      adapter?.limits,
      ...endpoints.map((endpoint) => endpoint.restrict.limits),
    ),
    endpointIds: endpoints.map((endpoint) => endpoint.id),
  };
}
