import { getGlobalConfig } from "../../infrastructure/runtime/config/config-store.js";
import { AgentRuntimeError } from "./runtime-errors.js";

export interface InputAssistSelection {
  
  model?: string;
  backendId?: string;
}

type GlobalConfigShape = ReturnType<typeof getGlobalConfig>;


function splitModelRef(
  model: string,
): { providerId: string; modelId: string } | null {
  const separator = model.indexOf("/");
  if (separator <= 0 || separator === model.length - 1) return null;
  return {
    providerId: model.slice(0, separator),
    modelId: model.slice(separator + 1),
  };
}








function usableConfiguredModel(config: GlobalConfigShape): string | null {
  const configured = config.inputOptimizationModel?.trim();
  if (!configured) return null;
  const ref = splitModelRef(configured);
  if (!ref) return null;
  const provider = config.providers.find((item) => item.id === ref.providerId);
  if (!provider || provider.kind !== "api" || provider.status === "inactive")
    return null;
  if (!provider.models.some((model) => model.id === ref.modelId)) return null;
  return configured;
}








export function configuredInputAssistModel(): string | null {
  try {
    return usableConfiguredModel(getGlobalConfig());
  } catch {
    return null;
  }
}










export function resolveInputAssistModel(selection: InputAssistSelection): string {
  const config = getGlobalConfig();
  const configured = config.inputOptimizationModel?.trim();
  const model = configured || selection.model?.trim();
  const separator = model?.indexOf("/") ?? -1;
  const provider = config.providers.find(
    (item) => item.id === model?.slice(0, separator),
  );
  if (
    !model ||
    (!configured && selection.backendId && selection.backendId !== "native") ||
    separator <= 0 ||
    separator === model.length - 1 ||
    (!configured && (!provider || provider.kind !== "api"))
  )
    throw new AgentRuntimeError(
      "请在设置中选择输入优化 API 模型，或在输入框选择 API 模型 / Select an input optimization API model in Settings or an API model in the composer.",
      "INPUT_OPTIMIZATION_MODEL_UNAVAILABLE",
      422,
    );
  return model;
}
