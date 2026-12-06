import type { ResolvedModelSelection, RuntimeModel } from "./types.js";











interface PublishedLimits {
  context: number;
  output?: number;
  defaultOutput?: number;
  family: "openai" | "claude" | "deepseek" | "gemini" | "qwen" | "kimi" | "glm" | "minimax";
}

function modelName(id: string): string {
  return id.toLowerCase().replace(/^(?:openai|anthropic|deepseek|google|qwen|moonshotai|kimi|z-ai|zhipu|minimax)\//, "");
}

export function publishedOutputLimits(id: string): PublishedLimits | undefined {
  const name = modelName(id);
  const snapshot = name.replace(/-(?:20\d{2}-\d{2}-\d{2}|20\d{6}|\d{4})$/, "");
  if (["gpt-6-astra", "gpt-6.1-sol", "gpt-6-luna"].includes(snapshot))
    return { family: "openai", context: 1_050_000, output: 128_000 };
  if (["claude-fable-5-1", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"].includes(snapshot))
    return { family: "claude", context: 1_000_000, output: 128_000 };
  if (["deepseek-flash", "deepseek-v4-flash", "deepseek-v4-flash-vision-exp", "deepseek-v4.1-flash", "deepseek-v4-pro"].includes(snapshot))
    return { family: "deepseek", context: 1_000_000, output: 393_216 };
  if (snapshot === "gemini-4-argon")
    return { family: "gemini", context: 1_048_576, output: 65_536, defaultOutput: 65_536 };
  if (["qwen3.8-max", "qwen3.8-flash", "qwen3.8-27b"].includes(snapshot))
    return { family: "qwen", context: 1_000_000, output: 131_072 };
  if (["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"].includes(snapshot))
    return { family: "kimi", context: 1_048_576, output: 1_048_576, defaultOutput: 131_072 };
  if (["glm-5.3", "glm-5.2"].includes(snapshot))
    return { family: "glm", context: 1_000_000, output: 131_072 };
  
  if (["minimax-m3.1-flash", "minimax-m3"].includes(snapshot))
    return { family: "minimax", context: 1_000_000 };
}





const DEFAULT_MAX_OUTPUT_TOKENS = 128_000;



export function resolveMaxOutputTokens(model: RuntimeModel, explicit?: number): number {
  if (explicit !== undefined) return explicit;
  const known = model.maxTokens ?? publishedOutputLimits(model.id)?.output;
  return known === undefined ? DEFAULT_MAX_OUTPUT_TOKENS : Math.min(DEFAULT_MAX_OUTPUT_TOKENS, known);
}


export function withPublishedOutputLimits(model: RuntimeModel): RuntimeModel {
  const limits = publishedOutputLimits(model.id);
  if (!limits) return model;
  return { ...model, contextLimit: model.contextLimit ?? limits.context,
    maxTokens: model.maxTokens ?? limits.output, reasoning: model.reasoning ?? true };
}

function hostname(selection: ResolvedModelSelection): string {
  try { return new URL(selection.config.baseUrl ?? selection.provider.api ?? "").hostname.toLowerCase(); }
  catch { return ""; }
}

function isDomain(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}


export function resolveOutputReserve(model: RuntimeModel, effort?: string, explicitLimit?: number): number {
  if (explicitLimit !== undefined) return explicitLimit;
  const limits = publishedOutputLimits(model.id);
  const context = model.contextLimit ?? limits?.context ?? 200_000;
  const output = model.maxTokens ?? limits?.output;
  const thinking = effort !== "none" && (model.reasoning ?? Boolean(limits));
  let reserve: number;
  if (limits?.family === "deepseek") reserve = !thinking ? 8192 : effort === "max" ? 131_072 : 65_536;
  else if (limits?.family === "qwen") {
    const thought = !thinking ? 0 : effort === "low" ? 4096 : effort === "medium" ? 16_384 : 262_144;
    reserve = (output ?? 131_072) + thought;
  } else reserve = limits?.defaultOutput ?? output ?? (thinking ? 65_536 : 8192);
  if (output !== undefined && limits?.family !== "qwen") reserve = Math.min(reserve, output);
  
  return reserve < context ? reserve : Math.max(1, Math.min(thinking ? 65_536 : 8192, Math.floor(context / 4)));
}

export function outputProtocolOptions(selection: ResolvedModelSelection, effort?: string): {
  requiredMaxOutputTokens?: number;
  outputTokenParameter?: "max_completion_tokens";
} {
  const model = selection.modelDef;
  if (selection.apiFormat === "anthropic") {
    const reserve = resolveOutputReserve(model, effort);
    return { requiredMaxOutputTokens: Math.min(reserve, model.maxTokens ?? reserve) };
  }
  if (selection.apiFormat !== "openai") return {};
  const host = hostname(selection);
  const family = publishedOutputLimits(model.id)?.family;
  const moonshot = ["moonshot.ai", "moonshot.cn", "kimi.ai"].some(domain => isDomain(host, domain));
  const dashscope = host === "dashscope.aliyuncs.com" || /^dashscope-[a-z0-9-]+\.aliyuncs\.com$/.test(host)
    || isDomain(host, "maas.aliyuncs.com");
  const minimax = ["minimax.io", "minimaxi.com"].some(domain => isDomain(host, domain));
  if ((family === "kimi" && moonshot) || (family === "minimax" && minimax) ||
      (dashscope && ["qwen", "kimi", "glm", "deepseek", "minimax"].includes(family ?? "")))
    return { outputTokenParameter: "max_completion_tokens" };
  return {};
}
