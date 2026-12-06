export interface CacheUsageSample {
  stepId: string;
  measuredAt: string;
  model: string | null;
  unit: "request" | "external-turn";
  inputTokens: number | null;
  cacheReadTokens: number | null;
  ratio: number | null;
  status: "reported" | "missing" | "invalid" | "empty";
  inputSource: string;
  cacheSource: string;
}

export interface CacheUsageSummary {
  inputTokens: number;
  cacheReadTokens: number;
  ratio: number | null;
  weightedRatio: number | null;
  empty: number;
  aggregated: number;
  samples: number;
  matched: number;
  missing: number;
  invalid: number;
}

export interface SessionCacheUsage {
  latest: CacheUsageSample | null;
  recent: CacheUsageSummary;
  session: CacheUsageSummary;
  recentSamples: CacheUsageSample[];
  pending: number;
}

export type SessionInvocationKind = 'tool' | 'skill' | 'mcp';

export interface SessionInvocationUsageItem {
  kind: SessionInvocationKind;
  id: string;
  label: string;
  callCount: number;
  lastCalledAt: string;
}

export interface SessionInvocationUsageResponse {
  items: SessionInvocationUsageItem[];
  totalCalls: number;
}
