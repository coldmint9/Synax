import type { ZodType } from "zod";
import type { LlmGatewayRequest } from "../../infrastructure/llm-runtime/types.js";
import type { GatewayObjectResult } from "../../infrastructure/llm-runtime/gateway.js";
import { resolveFlowRouterSettings, type ResolvedFlowRouterSettings } from "./router-settings.js";

type GenerateObject = <T>(request: LlmGatewayRequest, schema: ZodType<T>, signal?: AbortSignal) => Promise<GatewayObjectResult<T>>;
type ResolveSettings = (input: { projectId?: string | null; overrideModel?: string | null }) => Promise<ResolvedFlowRouterSettings>;

const defaultGenerate: GenerateObject = async (request, schema, signal) =>
  (await import("../../infrastructure/llm-runtime/gateway.js")).generateGatewayObjectResult(request, schema, signal);

export function flowModelSignal(signal: AbortSignal | undefined, ms: number): AbortSignal {
  const timeout = AbortSignal.timeout(ms);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export abstract class FlowModelGateway {
  constructor(
    private readonly generate: GenerateObject = defaultGenerate,
    protected readonly resolveSettings: ResolveSettings = resolveFlowRouterSettings,
    protected readonly timeoutMs?: number,
  ) {}

  protected generateObject<T>(
    input: Pick<LlmGatewayRequest, "projectId" | "purpose" | "messages">,
    settings: ResolvedFlowRouterSettings, schema: ZodType<T>, signal: AbortSignal, maxTokens = 1_024,
  ): Promise<GatewayObjectResult<T>> {
    return this.generate({
      projectId: input.projectId,
      purpose: input.purpose,
      ...(settings.model ? { model: settings.model } : {}),
      reasoningEffort: settings.reasoningEffort,
      messages: input.messages,
      temperature: 0,
      maxTokens,
      maxRetries: 0,
    }, schema, signal);
  }
}
