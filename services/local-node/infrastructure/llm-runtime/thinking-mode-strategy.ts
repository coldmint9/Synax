import type { ThinkingMode } from "../../modules/agent-runtime/contracts.js";
import type { LlmGatewayRequest } from "./types.js";

export type ReasoningEffort = NonNullable<LlmGatewayRequest["reasoningEffort"]>;


export function mapThinkingModeToReasoningEffort(mode: ThinkingMode | undefined): NonNullable<LlmGatewayRequest["reasoningEffort"]> {
  return mode === "deep" ? "max" : "high";
}
export function inferReasoningCapability(input: { providerId: string; baseUrl?: string; npm?: string; reasoning?: boolean }): boolean {
  const id = input.providerId.toLowerCase();
  const hostname = host(input.baseUrl);
  
  
  const zhipu = id.includes("zhipu") || id.includes("z-ai") || id.includes("bigmodel")
    || ["bigmodel.cn", "z.ai"].some(domain => hostname === domain || hostname.endsWith(`.${domain}`));
  return Boolean(input.reasoning || input.npm === "@ai-sdk/deepseek" || id.includes("deepseek") || hostname.endsWith("deepseek.com") || zhipu);
}
export function resolvePreferredProviderAdapter(input: { providerId: string; baseUrl?: string }) {
  if (host(input.baseUrl) !== "api.deepseek.com") return undefined;
  return { npm: "@ai-sdk/deepseek", api: "https://api.deepseek.com", env: ["DEEPSEEK_API_KEY"], officialBaseUrl: "https://api.deepseek.com" };
}
function host(baseUrl?: string): string {
  try { return baseUrl ? new URL(baseUrl).hostname.toLowerCase() : ""; } catch { return ""; }
}
