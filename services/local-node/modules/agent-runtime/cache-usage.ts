import type { CacheUsageSample, CacheUsageSummary, SessionCacheUsage } from "../../../../packages/contracts/session-usage.js";
export type { CacheUsageSample, CacheUsageSummary, SessionCacheUsage } from "../../../../packages/contracts/session-usage.js";

import { isMultiRequestUsage, normalizeRecordedUsage, type NormalizedUsage, type UsageContext } from "../../infrastructure/llm-runtime/usage.js";

export function cacheUsageSample(
  identity: Pick<CacheUsageSample, "stepId" | "measuredAt" | "model" | "unit">,
  value: unknown,
  context: UsageContext,
): CacheUsageSample {
  return cacheUsageSampleFromReceipt(identity, normalizeRecordedUsage(value, context));
}

export function cacheUsageSampleFromReceipt(
  identity: Pick<CacheUsageSample, "stepId" | "measuredAt" | "model" | "unit">,
  u: NormalizedUsage | undefined,
): CacheUsageSample {
  const combined = isMultiRequestUsage(u);
  const input = u?.normalization.input;
  const read = u?.normalization.cacheRead;
  const i = input?.value ?? null;
  const r = read?.value ?? null;
  const status = combined || i === null || r === null ? "missing"
    : r > i ? "invalid" : i === 0 ? "empty" : "reported";
  return {
    ...identity,
    inputTokens: i,
    cacheReadTokens: r,
    ratio: status === "reported" ? r! / i! : null,
    status,
    inputSource: input?.source ?? "missing",
    cacheSource: read?.source ?? "missing",
  };
}

function summarize(samples: CacheUsageSample[]): CacheUsageSummary {
  const result: CacheUsageSummary = {
    inputTokens: 0, cacheReadTokens: 0, ratio: null, weightedRatio: null, empty: 0, aggregated: 0,
    samples: samples.length, matched: 0, missing: 0, invalid: 0,
  };
  let sumRatios = 0;
  for (const sample of samples) {
    if (sample.unit === "external-turn") { result.aggregated++; continue; }
    if (sample.status === "missing") result.missing++;
    else if (sample.status === "invalid") result.invalid++;
    else if (sample.status === "empty") result.empty++;
    else {
      result.matched++;
      sumRatios += sample.ratio!;
      result.inputTokens += sample.inputTokens!;
      result.cacheReadTokens += sample.cacheReadTokens!;
    }
  }
  if (result.matched > 0) result.ratio = sumRatios / result.matched;
  if (result.inputTokens > 0) result.weightedRatio = result.cacheReadTokens / result.inputTokens;
  return result;
}


export function projectCacheUsage(samples: CacheUsageSample[], pending = 0): SessionCacheUsage {
  const recent = samples.slice(-10);
  return {
    latest: samples.at(-1) ?? null,
    recent: summarize(recent),
    session: summarize(samples),
    recentSamples: recent.toReversed(),
    pending,
  };
}



export class CacheUsageAccumulator {
  private readonly total = summarize([]);
  private readonly recent: CacheUsageSample[] = [];
  private sumRatios = 0;
  push(sample: CacheUsageSample): void {
    this.recent.push(sample);
    if (this.recent.length > 10) this.recent.shift();
    const one = summarize([sample]);
    for (const key of ["inputTokens", "cacheReadTokens", "empty", "aggregated", "samples", "matched", "missing", "invalid"] as const)
      this.total[key] += one[key];
    if (sample.unit !== "external-turn" && sample.status === "reported") this.sumRatios += sample.ratio!;
  }
  result(pending: number): SessionCacheUsage {
    return { ...projectCacheUsage(this.recent, pending), session: {
      ...this.total,
      ratio: this.total.matched ? this.sumRatios / this.total.matched : null,
      weightedRatio: this.total.inputTokens ? this.total.cacheReadTokens / this.total.inputTokens : null,
    } };
  }
}
