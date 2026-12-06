import type {
  AgentSession,
  ContextUsageSnapshot,
  SessionAnalytics,
} from "../../adapters/transport/agentRuntime";

const tokenCount = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

export type ComposerContextUsage = ContextUsageSnapshot | {
  source: "compaction-estimate";
  total: number;
  limit: number;
  measuredAt: string;
};





export function readSessionContextUsage(
  session?: Pick<AgentSession, "sessionMetadata"> | null,
  modelId?: string | null,
  modelRef?: string,
): ComposerContextUsage | null {
  const estimate = session?.sessionMetadata?.contextCompactionEstimate;
  const measured = readMeasuredContextUsage(session?.sessionMetadata?.contextUsage);
  const estimatedAt = estimate ? Date.parse(estimate.completedAt) : NaN;
  if (estimate && modelRef && estimate.modelRef === modelRef &&
    tokenCount(estimate.total) && estimate.total > 0 && tokenCount(estimate.limit) && estimate.limit > 0 &&
    Number.isFinite(estimatedAt) && !(measured && Date.parse(measured.measuredAt) >= estimatedAt)) {
    return { source: "compaction-estimate", total: estimate.total, limit: estimate.limit, measuredAt: estimate.completedAt };
  }
  
  return modelId && modelId !== measured?.modelId ? null : measured;
}

function readMeasuredContextUsage(
  raw: ContextUsageSnapshot | null | undefined,
): ContextUsageSnapshot | null {
  if (!raw || typeof raw !== "object") return null;
  
  const measured = tokenCount(raw.measured) && raw.measured > 0;
  if (raw.source !== "provider" && !measured) return null;
  const composition = raw.composition;
  if (!composition || typeof composition !== "object") return null;
  const total = tokenCount(raw.total) ? raw.total : composition.total;
  if (!tokenCount(total) || total <= 0) return null;
  const limit =
    typeof raw.limit === "number" &&
    Number.isFinite(raw.limit) &&
    raw.limit > 0
      ? raw.limit
      : null;
  return {
    version: 1,
    source: "provider",
    ...(typeof raw.modelId === "string" && raw.modelId ? { modelId: raw.modelId } : {}),
    stepId: typeof raw.stepId === "string" ? raw.stepId : "",
    total,
    limit,
    composition,
    measuredAt:
      typeof raw.measuredAt === "string"
        ? raw.measuredAt
        : composition.measuredAt,
  };
}

export function readSessionAnalytics(
  session?: AgentSession | null,
): SessionAnalytics | null {
  const raw = session?.sessionMetadata?.runtimeAnalytics;
  return raw &&
    typeof raw === "object" &&
    (raw.version === 1 || raw.version === 2 || raw.version === 3 || raw.version === 4 || raw.version === 5)
    ? raw
    : null;
}
