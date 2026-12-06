import {
  isMultiRequestUsage,
  isTokenCount,
  normalizeRecordedUsage,
  recordedUsageRequests,
  usageRequestCount,
  type NormalizedUsage,
  type UsageContext,
} from "../../infrastructure/llm-runtime/usage.js";
import {
  CacheUsageAccumulator,
  cacheUsageSampleFromReceipt,
  type SessionCacheUsage,
} from "./cache-usage.js";
import type { AgentRunStep } from "./contracts.js";
import type { AgentRuntimeStore } from "./session-store.js";
import { AgentRuntimeError } from "./runtime-errors.js";

export interface UsageTotals {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  total: number;
  cacheReadMatched: number;
  cacheInputMatched: number;
  cacheReadRatio: number | null;
}
export interface UsageCoverage {
  requests: number;
  recorded: number;
  missing: number;
  complete: boolean;
  cacheReadKnown: number;
  cacheReadUnknown: number;
  cacheWriteKnown: number;
  cacheWriteUnknown: number;
  cacheMatched: number;
}
type Groups<T> = { self: T; tree: T };
export interface SessionUsageProjection {
  context: {
    inputTokens: number | null;
    source: "provider" | null;
    stale: boolean;
    requestId: string | null;
    measuredAt: string | null;
    latestRequestUsageAvailable: boolean;
  };
  
  contextComposition: null;
  cache: SessionCacheUsage;
  
  usage: Groups<UsageTotals> & {
    steps: Groups<UsageTotals>;
    auxiliary: Groups<UsageTotals>;
  };
  coverage: Groups<UsageCoverage> & {
    steps: Groups<UsageCoverage>;
    auxiliary: Groups<UsageCoverage>;
  };
  durationMs: number;
  reportedWindow: number | null;
}
export const emptyUsageTotals = (): UsageTotals => ({
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  total: 0,
  cacheReadMatched: 0,
  cacheInputMatched: 0,
  cacheReadRatio: null,
});
export const emptyUsageCoverage = (): UsageCoverage => ({
  requests: 0,
  recorded: 0,
  missing: 0,
  complete: true,
  cacheReadKnown: 0,
  cacheReadUnknown: 0,
  cacheWriteKnown: 0,
  cacheWriteUnknown: 0,
  cacheMatched: 0,
});
function usageGroups<T>(create: () => T) {
  const group = () => ({ self: create(), tree: create() });
  return { ...group(), steps: group(), auxiliary: group() };
}

export function stepReceipts(metadata: Record<string, unknown> | null) {
  const context = stepUsageContext(metadata);
  const requests = recordedUsageRequests(metadata?.usage, context);
  const external = Boolean(metadata?.externalTurn);
  const contextUsage = external ? normalizeRecordedUsage(metadata?.contextUsage, context)
    : requests.length === 1 ? requests[0] : undefined;
  return { requests, contextUsage, external };
}

export class SessionUsageAccumulator {
  readonly usage = usageGroups(emptyUsageTotals);
  readonly coverage = usageGroups(emptyUsageCoverage);
  private readonly samples = new CacheUsageAccumulator();
  private pending = 0;

  add(isSelf: boolean, kind: "steps" | "auxiliary", requests: Array<NormalizedUsage | undefined>): void {
    for (const group of isSelf ? ["self", "tree"] as const : ["tree"] as const) {
      for (const request of requests) {
        accumulateUsage(this.usage[group], this.coverage[group], request);
        accumulateUsage(this.usage[kind][group], this.coverage[kind][group], request);
      }
    }
  }

  sample(
    step: Pick<AgentRunStep, "id" | "model" | "status" | "completedAt" | "startedAt">,
    receipts: ReturnType<typeof stepReceipts>,
    awaitingUsage: boolean,
  ): void {
    if (awaitingUsage && receipts.requests.length === 1 && !step.completedAt &&
        ["running", "waiting_permission", "waiting_input"].includes(step.status)) {
      this.pending++;
      return;
    }
    const { requests, external, contextUsage } = receipts;
    for (const request of external ? [contextUsage] : requests) {
      this.samples.push(cacheUsageSampleFromReceipt({
        stepId: step.id, measuredAt: step.completedAt ?? step.startedAt,
        model: step.model, unit: external ? "external-turn" : "request",
      }, request));
    }
  }

  cache(): SessionCacheUsage {
    return this.samples.result(this.pending);
  }
}

function usageRecordSnapshot(raw: unknown): Record<string, unknown> | null {
  const encoded = JSON.stringify(raw);
  const value = encoded ? JSON.parse(encoded) : null;
  return value && typeof value === "object" && !Array.isArray(value) ? value : null;
}

export function hasMeasuredUsage(u: NormalizedUsage | undefined): u is NormalizedUsage {
  return (
    !!u &&
    (isTokenCount(u.totalTokens) ||
      (
        ["input", "output", "reasoning", "cacheRead", "cacheWrite"] as const
      ).some((key) => u.normalization[key].status === "known"))
  );
}

export function measuredTokenTotal(usage: NormalizedUsage | undefined): number {
  const subtotal = (usage?.normalization.input.value ?? 0) + (usage?.normalization.output.value ?? 0);
  return isTokenCount(usage?.totalTokens) ? Math.max(subtotal, usage.totalTokens) : subtotal;
}

export function recordedUsageModel(model: unknown, usage: NormalizedUsage | undefined): string {
  const recorded = typeof model === "string" ? model.trim() : "";
  const resolved = typeof usage?.modelId === "string" ? usage.modelId.trim() : "";
  return recorded || resolved || "unknown";
}

export function matchedCacheRead(usage: NormalizedUsage | undefined): { input: number; read: number } | null {
  const input = usage?.normalization.input.value;
  const read = usage?.normalization.cacheRead.value;
  
  
  if (isMultiRequestUsage(usage)) return null;
  return input !== undefined && read !== undefined && read <= input ? { input, read } : null;
}

export function accumulateUsage(
  total: UsageTotals,
  coverage: UsageCoverage,
  usage: NormalizedUsage | undefined,
): void {
  const requests = usageRequestCount(usage);
  coverage.requests += requests;
  const n = usage?.normalization;
  for (const metric of ["cacheRead", "cacheWrite"] as const)
    coverage[`${metric}${requests === 1 && n?.[metric].status === "known" ? "Known" : "Unknown"}`] += requests;
  if (!hasMeasuredUsage(usage)) {
    coverage.missing += requests;
    coverage.complete = false;
    return;
  }
  coverage.recorded++;
  coverage.missing += requests - 1;
  const { input, output, reasoning, cacheRead, cacheWrite } = usage.normalization;
  if (requests > 1 || input.status !== "known" || output.status !== "known") coverage.complete = false;
  total.input += input.value ?? 0;
  total.output += output.value ?? 0;
  total.reasoning += reasoning.value ?? 0;
  total.cacheRead += cacheRead.value ?? 0;
  total.cacheWrite += cacheWrite.value ?? 0;
  total.total += measuredTokenTotal(usage);
  const matched = matchedCacheRead(usage);
  if (matched) {
    coverage.cacheMatched++;
    total.cacheReadMatched += matched.read;
    total.cacheInputMatched += matched.input;
    total.cacheReadRatio = total.cacheInputMatched > 0 ? total.cacheReadMatched / total.cacheInputMatched : null;
  }
}

export function stepUsageContext(metadata?: Record<string, unknown> | null): UsageContext {
  const context: UsageContext = { providerMetadata: metadata?.providerMetadata };
  if (metadata?.backendId === "codex" || metadata?.backendId === "claude-code") context.source = "cli";
  else if (metadata?.engine === "acp") context.source = "acp";
  return context;
}
export function projectSessionUsage(
  sessionId: string,
  treeIds: string[],
  store: Pick<AgentRuntimeStore, "listSessionSteps" | "getRun" | "listRecords">,
): SessionUsageProjection {
  const ids = [...new Set([sessionId, ...treeIds])];
  const rows = ids.flatMap(id => store.listSessionSteps(id).map((step, sequence) => ({
    sequence, sessionId: id, id: step.id, model: step.model, startedAt: step.startedAt,
    completedAt: step.completedAt, runEndedAt: store.getRun(step.runId).completedAt,
    status: step.status, metadata: usageRecordSnapshot(step.metadata),
  }))).sort((a, b) => a.startedAt.localeCompare(b.startedAt) || a.sequence - b.sequence);
  const auxiliary = ids.flatMap(id => store.listRecords<{id: string; sessionId: string; usage: unknown}>("aux_usage", id)
    .map(row => ({ isSelf: id === sessionId, usage: usageRecordSnapshot(row.usage ?? null) })));
  const accounting = new SessionUsageAccumulator();
  const context: SessionUsageProjection["context"] = {
    inputTokens: null,
    source: null,
    stale: false,
    requestId: null,
    measuredAt: null,
    latestRequestUsageAvailable: false,
  };
  let durationMs = 0;
  let reportedWindow: number | null = null;
  for (const row of rows) {
    const metadata = row.metadata;
    if (metadata?.historyBudgetExceeded) throw new AgentRuntimeError("An accounting record exceeds its bounded read budget; totals were not silently truncated.", "HISTORY_PAGE_REQUIRED", 413);
    const receipts = stepReceipts(metadata);
    const { contextUsage, requests } = receipts;
    const rawContext = metadata?.contextUsage;
    if (receipts.external && rawContext && typeof rawContext === "object" && "contextWindowSize" in rawContext) {
      const size = rawContext.contextWindowSize;
      if (typeof size === "number" && size > 0) reportedWindow = size;
    }
    const isSelf = row.sessionId === sessionId;
    accounting.add(isSelf, "steps", requests);
    if (!isSelf) continue;
    accounting.sample(row, receipts, !row.runEndedAt && !hasMeasuredUsage(requests[0]));
    const start = Date.parse(row.startedAt);
    const end = row.completedAt ?? row.runEndedAt;
    durationMs +=
      Math.max(
        0,
        (end
          ? Date.parse(end)
          : ["running", "waiting_permission", "waiting_input"].includes(
                row.status,
              )
            ? Date.now()
            : start) - start,
      ) || 0;
    
    context.stale = context.inputTokens !== null;
    context.latestRequestUsageAvailable =
      contextUsage?.normalization.input.status === "known" && !isMultiRequestUsage(contextUsage);
    if (context.latestRequestUsageAvailable) {
      context.source = "provider";
      context.stale = false;
      context.inputTokens = contextUsage!.normalization.input.value!;
      context.requestId =
        typeof contextUsage!.requestId === "string"
          ? contextUsage!.requestId
          : row.id;
      context.measuredAt =
        typeof contextUsage!.measuredAt === "string"
          ? contextUsage!.measuredAt
          : (row.completedAt ?? row.startedAt);
    }
  }
  for (const row of auxiliary) {
    accounting.add(row.isSelf, "auxiliary", recordedUsageRequests(row.usage));
  }
  return {
    context,
    contextComposition: null,
    cache: accounting.cache(),
    usage: accounting.usage,
    coverage: accounting.coverage,
    durationMs,
    reportedWindow,
  };
}
