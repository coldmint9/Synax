








import {
  FLOW_ROUTER_DEFAULT_MODEL,
  FLOW_ROUTER_DEFAULT_REASONING_EFFORT,
  FLOW_ROUTER_REASONING_EFFORTS,
  type FlowConfig,
  type FlowRouterSettings,
} from "../../../../packages/contracts/flow.js";
import { getGlobalConfigForRuntime } from "../../infrastructure/runtime/config/config-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  subagentModelOptions,
  type SubagentModelOption,
} from "../agent-runtime/subagent-models.js";

export type FlowRouterReasoningEffort = NonNullable<FlowRouterSettings["reasoningEffort"]>;

export interface ResolvedFlowRouterSettings {
  
  model?: string;
  reasoningEffort: FlowRouterReasoningEffort;
  
  source: "configured" | "auto" | "default";
  
  warning?: string;
}


export class FlowRouterModelUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FlowRouterModelUnavailableError";
  }
}

export interface FlowRouterSettingsDeps {
  now?: () => number;
  
  config?: () => { flow?: FlowConfig };
  
  options?: (projectId: string | null | undefined) => Promise<readonly SubagentModelOption[]>;
  warn?: (message: string) => void;
}

export interface FlowRouterSettingsInput {
  
  projectId?: string | null;
  
  overrideModel?: string | null;
  deps?: FlowRouterSettingsDeps;
}


const CACHE_TTL_MS = 1_000;
const cache = new Map<string, { at: number; settings: ResolvedFlowRouterSettings }>();


export function clearFlowRouterSettingsCache(): void {
  cache.clear();
}

function asReasoningEffort(value: unknown): FlowRouterReasoningEffort {
  return FLOW_ROUTER_REASONING_EFFORTS.includes(value as FlowRouterReasoningEffort)
    ? (value as FlowRouterReasoningEffort)
    : FLOW_ROUTER_DEFAULT_REASONING_EFFORT;
}





export function sanitizeFlowRouterSettings(raw: unknown): FlowRouterSettings {
  if (!raw || typeof raw !== "object") return {};
  const router = (raw as FlowConfig).router;
  if (!router || typeof router !== "object") return {};
  const model = typeof router.model === "string" ? router.model.trim() : undefined;
  return {
    ...(model ? { model } : {}),
    reasoningEffort: asReasoningEffort(router.reasoningEffort),
  };
}


function pickDefaultModel(options: readonly SubagentModelOption[]): SubagentModelOption | undefined {
  const wanted = FLOW_ROUTER_DEFAULT_MODEL.toLowerCase();
  return (
    options.find((o) => o.modelId.toLowerCase() === wanted) ??
    options.find((o) => o.modelId.toLowerCase().includes("flash") && /deepseek/i.test(o.modelId)) ??
    options.find((o) => o.modelId.toLowerCase().includes("flash"))
  );
}

function matchConfiguredModel(
  options: readonly SubagentModelOption[],
  requested: string,
): SubagentModelOption | undefined {
  const value = requested.toLowerCase();
  const exact = options.find((o) => o.ref.toLowerCase() === value);
  if (exact) return exact;
  if (value.includes("/")) return undefined;
  const byId = options.filter((o) => o.modelId.toLowerCase() === value);
  return byId.length === 1 ? byId[0] : undefined;
}






export async function resolveFlowRouterSettings(
  input: FlowRouterSettingsInput = {},
): Promise<ResolvedFlowRouterSettings> {
  const deps = input.deps ?? {};
  const now = deps.now ?? Date.now;
  const override = input.overrideModel?.trim() || undefined;
  const key = `${input.projectId ?? ""}\u0000${override ?? ""}`;
  const cached = cache.get(key);
  if (cached && now() - cached.at < CACHE_TTL_MS) return cached.settings;

  const settings = sanitizeFlowRouterSettings(
    (deps.config ?? getGlobalConfigForRuntime)().flow,
  );
  const reasoningEffort = settings.reasoningEffort ?? FLOW_ROUTER_DEFAULT_REASONING_EFFORT;
  const remember = (value: ResolvedFlowRouterSettings): ResolvedFlowRouterSettings => {
    cache.set(key, { at: now(), settings: value });
    return value;
  };

  const list = deps.options ?? subagentModelOptions;
  const options = await list(input.projectId).catch(() => [] as SubagentModelOption[]);

  const wanted = override ?? settings.model;
  if (wanted) {
    const match = matchConfiguredModel(options, wanted);
    if (!match)
      throw new FlowRouterModelUnavailableError(
        `Flow router model '${wanted}' is not configured on any enabled provider. Pick another model in Settings.`,
      );
    return remember({ model: match.ref, reasoningEffort, source: "configured" });
  }

  const fallback = pickDefaultModel(options);
  if (fallback) return remember({ model: fallback.ref, reasoningEffort, source: "auto" });

  const warning = `No '${FLOW_ROUTER_DEFAULT_MODEL}' model is configured; the router falls back to the default model. Pick a router model in Settings.`;
  (deps.warn ?? ((message: string) => logger.warn(message)))(warning);
  return remember({ reasoningEffort, source: "default", warning });
}
