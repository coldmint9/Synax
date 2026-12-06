import { countTokens } from "./context-tokenizer.js";
import { logger } from "../../infrastructure/runtime/logger.js";


export interface PromptAttribution {
  tokens: Record<string, number>;
  chars: Record<string, number>;
  totalTokens: number;
}

export function measurePromptAttribution(
  parts: Record<string, string | null | undefined>,
): PromptAttribution {
  const tokens: Record<string, number> = {};
  const chars: Record<string, number> = {};
  let totalTokens = 0;
  for (const [name, text] of Object.entries(parts)) {
    const value = text ?? "";
    const count = value ? countTokens(value) : 0;
    tokens[name] = count;
    chars[name] = value.length;
    totalTokens += count;
  }
  return { tokens, chars, totalTokens };
}


export function logPromptAttribution(
  sessionId: string,
  parts: Record<string, string | null | undefined>,
): PromptAttribution {
  const attribution = measurePromptAttribution(parts);
  logger.info(
    { sessionId, promptTokens: attribution.tokens, promptChars: attribution.chars, promptTokenTotal: attribution.totalTokens },
    "[prompt] token attribution",
  );
  return attribution;
}
