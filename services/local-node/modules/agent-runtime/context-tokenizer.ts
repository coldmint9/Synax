import { createHash } from "node:crypto";
import { getEncoding as createEncoding, getEncodingNameForModel, type TiktokenEncoding, type TiktokenModel } from "js-tiktoken";
import type { LlmGatewayMessage } from "../../infrastructure/llm-runtime/types.js";

const MESSAGE_OVERHEAD_TOKENS = 4;
const TOOL_CALL_OVERHEAD_TOKENS = 8;






const TOKEN_CACHE_MAX_ENTRIES = 4096;
const TOKEN_CACHE_MAX_CHARS = 4 * 1024 * 1024;
const TOKEN_CACHE_MAX_TEXT_CHARS = 8192;
const LARGE_TOKEN_CACHE_MAX_ENTRIES = 1024;

interface TokenCacheEntry {
  tokens: number;
  chars: number;
}

let cachedEncoding: ReturnType<typeof createEncoding> | null = null;
let cachedModelKey: string | null = null;

let encodeCount = 0;
let encodingCreations = 0;
let cacheHits = 0;
let cacheMisses = 0;
const tokenCache = new Map<string, TokenCacheEntry>();
const largeTokenCache = new Map<string, number>();
let tokenCacheChars = 0;

function getEncoding(modelKey: string) {
  if (cachedEncoding && cachedModelKey === modelKey) return cachedEncoding;
  cachedEncoding = createEncoding(modelKey as TiktokenEncoding);
  cachedModelKey = modelKey;
  encodingCreations++;
  return cachedEncoding;
}

function resolveEncodingModel(model?: string): string {
  
  const name = model?.split("/").pop();
  try {
    return getEncodingNameForModel(name as TiktokenModel);
  } catch {
    return "o200k_base";
  }
}

function encode(modelKey: string, text: string): number {
  encodeCount++;
  return getEncoding(modelKey).encode(text).length;
}

function largeTextKey(modelKey: string, text: string): string {
  
  return `${modelKey}:${text.length}:${createHash("sha256").update(text).digest("hex")}`;
}

function countWithModelKey(modelKey: string, text: string): number {
  if (!text) return 0;
  if (text.length > TOKEN_CACHE_MAX_TEXT_CHARS) {
    const key = largeTextKey(modelKey, text);
    const cached = largeTokenCache.get(key);
    if (cached !== undefined) {
      largeTokenCache.delete(key);
      largeTokenCache.set(key, cached);
      cacheHits++;
      return cached;
    }
    cacheMisses++;
    const tokens = encode(modelKey, text);
    largeTokenCache.set(key, tokens);
    while (largeTokenCache.size > LARGE_TOKEN_CACHE_MAX_ENTRIES) {
      const oldest = largeTokenCache.keys().next();
      if (oldest.done) break;
      largeTokenCache.delete(oldest.value);
    }
    return tokens;
  }
  const key = cacheKey(modelKey, text);
  const cached = tokenCache.get(key);
  if (cached) {
    cacheHits++;
    tokenCache.delete(key);
    tokenCache.set(key, cached);
    return cached.tokens;
  }
  cacheMisses++;
  const tokens = encode(modelKey, text);
  tokenCache.set(key, { tokens, chars: key.length });
  tokenCacheChars += key.length;
  evictTokenCache();
  return tokens;
}

function cacheKey(modelKey: string, text: string): string {
  return `${modelKey}\u0000${text}`;
}

function evictTokenCache(): void {
  while (
    tokenCache.size > TOKEN_CACHE_MAX_ENTRIES ||
    tokenCacheChars > TOKEN_CACHE_MAX_CHARS
  ) {
    const oldest = tokenCache.keys().next();
    if (oldest.done) break;
    const entry = tokenCache.get(oldest.value);
    tokenCache.delete(oldest.value);
    if (entry) tokenCacheChars -= entry.chars;
  }
  if (tokenCacheChars < 0) tokenCacheChars = 0;
}

export function countTokens(text: string, model?: string): number {
  return countWithModelKey(resolveEncodingModel(model), text);
}

export function countMessagesTokens(
  messages: LlmGatewayMessage[],
  model?: string,
): number {
  const modelKey = resolveEncodingModel(model);
  let total = 0;
  for (const message of messages) {
    total += MESSAGE_OVERHEAD_TOKENS;
    total += countMessageContentTokens(message, modelKey);
  }
  return total;
}

function countMessageContentTokens(
  message: LlmGatewayMessage,
  modelKey: string,
): number {
  if (message.role === "system") {
    return countWithModelKey(modelKey, message.content);
  }

  const content = message.content;
  if (typeof content === "string") {
    return countWithModelKey(modelKey, content);
  }
  if (!Array.isArray(content)) return 0;

  let tokens = 0;
  for (const part of content) {
    if ("text" in part && typeof part.text === "string") {
      tokens += countWithModelKey(modelKey, part.text);
    }
    if (part.type === "tool-call") {
      tokens += TOOL_CALL_OVERHEAD_TOKENS;
      tokens += countWithModelKey(modelKey, part.toolName);
      tokens += countWithModelKey(modelKey, JSON.stringify(part.input ?? {}));
    }
    if (part.type === "tool-result") {
      tokens += TOOL_CALL_OVERHEAD_TOKENS;
      tokens += countWithModelKey(modelKey, part.toolName);
      const output = part.output;
      const text =
        output.type === "json" || output.type === "error-json"
          ? (JSON.stringify(output.value) ?? "")
          : "value" in output && typeof output.value === "string"
            ? output.value
            : output.type === "content"
              ? output.value
                  .map((item) => (item.type === "text" ? item.text : ""))
                  .join("\n")
              : "reason" in output
                ? (output.reason ?? "")
                : "";
      tokens += countWithModelKey(modelKey, text);
    }
  }
  return tokens;
}

export function estimateToolDefinitionsTokens(
  toolCount: number,
  model?: string,
): number {
  void model;
  return toolCount * 120;
}

export interface TokenCacheStats {
  entries: number;
  chars: number;
  maxEntries: number;
  maxChars: number;
  maxTextChars: number;
  encodes: number;
  encodingCreations: number;
  hits: number;
  misses: number;
}


export function tokenCacheStats(): TokenCacheStats {
  return {
    entries: tokenCache.size + largeTokenCache.size,
    chars: tokenCacheChars,
    maxEntries: TOKEN_CACHE_MAX_ENTRIES,
    maxChars: TOKEN_CACHE_MAX_CHARS,
    maxTextChars: TOKEN_CACHE_MAX_TEXT_CHARS,
    encodes: encodeCount,
    encodingCreations,
    hits: cacheHits,
    misses: cacheMisses,
  };
}


export function clearTokenCache(): void {
  tokenCache.clear();
  largeTokenCache.clear();
  tokenCacheChars = 0;
  encodeCount = 0;
  encodingCreations = 0;
  cacheHits = 0;
  cacheMisses = 0;
}
