import { describe, expect, it } from "vitest";
import { inferReasoningCapability, mapThinkingModeToReasoningEffort, resolvePreferredProviderAdapter } from "../thinking-mode-strategy.js";
describe("host thinking preference and catalog metadata", () => {
  it("maps UI preferences to neutral reasoning efforts", () => {
    expect(mapThinkingModeToReasoningEffort("deep")).toBe("max");
    expect(mapThinkingModeToReasoningEffort("standard")).toBe("high");
  });
  it("retains catalog capability hints without creating provider clients", () => {
    expect(inferReasoningCapability({ providerId: "custom", baseUrl: "https://api.deepseek.com" })).toBe(true);
    expect(inferReasoningCapability({ providerId: "custom", reasoning: false })).toBe(false);
    expect(resolvePreferredProviderAdapter({ providerId: "custom", baseUrl: "https://api.deepseek.com" })?.npm).toBe("@ai-sdk/deepseek");
    expect(resolvePreferredProviderAdapter({ providerId: "custom", baseUrl: "https://proxy.example.com/deepseek" })).toBeUndefined();
  });
  it("recognizes Zhipu's own endpoints on a custom connection so the runtime can switch thinking off", () => {
    
    expect(inferReasoningCapability({ providerId: "custom-api:1795488325137", baseUrl: "https://open.bigmodel.cn/api/anthropic" })).toBe(true);
    expect(inferReasoningCapability({ providerId: "custom", baseUrl: "https://api.z.ai/api/paas/v4" })).toBe(true);
    expect(inferReasoningCapability({ providerId: "zhipuai-coding-plan" })).toBe(true);
    
    expect(inferReasoningCapability({ providerId: "custom-api:relay", baseUrl: "https://relay.example.com/v1" })).toBe(false);
    expect(inferReasoningCapability({ providerId: "custom", baseUrl: "https://buzz.ai/v1" })).toBe(false);
  });
});
