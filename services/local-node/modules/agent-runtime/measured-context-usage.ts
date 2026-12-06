import { normalizeUsage } from "../../infrastructure/llm-runtime/usage.js";
import { contextTokenEstimateScale } from "./context-compaction-policy.js";
import { measuredContextUsageSnapshot, readContextUsage } from "./analytics-projection.js";

type MeasuredContextStore = {
  getRunStep(id: string): { model?: string | null; metadata?: Record<string, unknown> | null } | null | undefined;
  tryGetSession(id: string): { sessionMetadata?: Record<string, unknown> | null } | null | undefined;
  updateSessionMetadata(id: string, patch: Record<string, unknown>): unknown;
};









export function persistMeasuredContextUsage(
  store: MeasuredContextStore,
  sessionId: string,
  stepId: string,
  usage: unknown,
  limit?: number | null,
): void {
  
  const requests =
    usage !== null && typeof usage === "object"
      ? (usage as { providerRequestCount?: unknown }).providerRequestCount
      : undefined;
  if (typeof requests === "number" && requests > 1) return;
  const input = normalizeUsage(usage)?.normalization.input;
  if (input?.status !== "known" || typeof input.value !== "number") return;
  const step = store.getRunStep(stepId);
  const snapshot = measuredContextUsageSnapshot(
    step?.metadata?.contextComposition,
    input.value,
    stepId,
    limit ?? null,
    undefined,
    step?.model ?? undefined,
  );
  if (snapshot) store.updateSessionMetadata(sessionId, { contextUsage: snapshot });
}


function estimatedPromptTokens(metadata: unknown): number | null {
  const composition = (metadata as { contextComposition?: { total?: unknown } } | null | undefined)
    ?.contextComposition;
  const total = composition?.total;
  return typeof total === "number" && Number.isFinite(total) ? total : null;
}









export function measuredTokenScale(
  store: MeasuredContextStore,
  sessionId: string,
): number {
  const usage = readContextUsage(store.tryGetSession(sessionId)?.sessionMetadata?.contextUsage);
  if (!usage?.stepId) return 1;
  let estimated: number | null;
  try {
    estimated = estimatedPromptTokens(store.getRunStep(usage.stepId)?.metadata);
  } catch {
    return 1;
  }
  return contextTokenEstimateScale({ estimatedTokens: estimated, providerTokens: usage.total });
}
