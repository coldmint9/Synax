import type * as Analytics from "../../../../packages/contracts/runtime-analytics.js";
import type { AnalyticsUsage, AnalyticsModelUsage, ProjectAnalyticsGroup } from "../../../../packages/contracts/runtime-analytics.js";
export type { AnalyticsUsage, AnalyticsModelUsage, ProjectAnalyticsGroup } from "../../../../packages/contracts/runtime-analytics.js";
import { recordedUsageRequests } from "../../infrastructure/llm-runtime/usage.js";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
} from "./contracts.js";
import type { ContextComposition } from "./context-composition.js";
import { normalizeIntentCategory } from "./session-classification.js";
import { stepExecutionDurationMs } from "./step-execution-time.js";
import { accumulateUsage, emptyUsageCoverage, emptyUsageTotals, recordedUsageModel, stepUsageContext } from "./usage-projection.js";








export const RUNTIME_ANALYTICS_VERSION = 5;
export const CONTEXT_USAGE_VERSION = 1;

export interface ContextUsageSnapshot {
  version: 1;
  
  source: "provider";
  stepId: string;
  modelId?: string;
  
  total: number;
  limit: number | null;
  
  composition: ContextComposition;
  measuredAt: string;
}





export interface SessionAnalytics extends Analytics.SessionAnalytics<typeof RUNTIME_ANALYTICS_VERSION> {
  requiresBackfill?: boolean;
  recentStepIds?: string[];
  recentCompletedRunIds?: string[];
  mirroredActivity?: string;
}


export function byUpdatedAtDesc(
  left: { updatedAt?: string | null },
  right: { updatedAt?: string | null },
): number {
  return (right.updatedAt ?? "").localeCompare(left.updatedAt ?? "");
}

export type ProjectAnalyticsSession = Analytics.ProjectAnalyticsSession<SessionAnalytics, ContextComposition>;

export type WorkspaceAnalytics = Analytics.WorkspaceAnalytics<Required<Analytics.ProjectAnalyticsTotals>, AnalyticsModelUsage & { model: string; sessions: number }>;

export interface ProjectAnalytics extends WorkspaceAnalytics, Analytics.AnalyticsSnapshot<ProjectAnalyticsSession> {}

export interface GlobalAnalytics extends Omit<ProjectAnalytics, "projectId"> {
  workspaces: WorkspaceAnalytics[];
}

const terminalStatuses = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);





const settledStepStatuses = new Set([
  ...terminalStatuses,
  "waiting_permission",
  "blocked",
]);


const activeStatuses = new Set([
  "queued",
  "running",
  "waiting_permission",
  "waiting_input",
  "stopping",
]);

const MAX_RECENT_DEDUPE_IDS = 128;

const number = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : 0;
const count = (value: unknown): number => Math.trunc(number(value));
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

function recentIds(value: unknown, fallback: string | null): string[] {
  
  const ids: string[] = fallback ? [fallback] : [];
  const seen = new Set(ids);
  const candidates = Array.isArray(value) ? value : [];
  for (let i = candidates.length - 1; i >= 0 && ids.length < MAX_RECENT_DEDUPE_IDS; i--) {
    const candidate = candidates[i];
    if (typeof candidate === "string" && candidate && !seen.has(candidate)) {
      seen.add(candidate);
      ids.push(candidate);
    }
  }
  return ids.reverse();
}

function rememberId(current: readonly string[], id: string): string[] {
  return [...current, id].slice(-MAX_RECENT_DEDUPE_IDS);
}

export function emptySessionAnalytics(): SessionAnalytics {
  return {
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: new Date(0).toISOString(),
    steps: 0,
    completedRuns: 0,
    completedRunSteps: 0,
    toolCalls: 0,
    toolCounts: {},
    usage: {
      input: 0,
      output: 0,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      total: 0,
      requests: 0,
      recorded: 0,
      missing: 0,
      matchedCache: { input: 0, read: 0, requests: 0 },
    },
    models: {},
    durationMs: 0,
    userInputCount: 0,
    lastUserInputId: null,
    lastStepId: null,
    lastCompletedRunId: null,
  };
}





export function needsSessionAnalyticsBackfill(value: unknown): boolean {
  const raw = record(value);
  return (
    raw.version !== RUNTIME_ANALYTICS_VERSION ||
    raw.requiresBackfill === true ||
    typeof raw.durationMs !== "number" ||
    typeof raw.userInputCount !== "number"
  );
}

function readToolCounts(raw: unknown): SessionAnalytics["toolCounts"] {
  return Object.fromEntries(
    Object.entries(record(raw))
      .map(([id, calls]) => [id, count(calls)] as const)
      .filter(([id, calls]) => id && calls > 0),
  );
}

function readModelUsage(raw: unknown): SessionAnalytics["models"] {
  return Object.fromEntries(
    Object.entries(record(raw)).flatMap(([model, value]) => {
      const entry = record(value);
      const steps = count(entry.steps);
      const input = count(entry.input);
      const output = count(entry.output);
      const total = Math.max(count(entry.total), input + output);
      return model && (steps || total)
        ? [[model, { steps, input, output, total }] as const]
        : [];
    }),
  );
}

function readTokenUsage(usage: Record<string, unknown>, coverage: Record<string, unknown>): AnalyticsUsage {
  return {
    input: count(usage.input),
    output: count(usage.output),
    reasoning: count(usage.reasoning),
    cacheRead: count(usage.cacheRead),
    cacheWrite: count(usage.cacheWrite),
    total: Math.max(count(usage.total), count(usage.input) + count(usage.output)),
    requests: count(coverage.requests),
    recorded: count(coverage.recorded),
    missing: count(coverage.missing),
  };
}

export function readSessionAnalytics(
  value: unknown,
): SessionAnalytics | null {
  const raw = record(value);
  if (
    raw.version !== 1 &&
    raw.version !== 2 &&
    raw.version !== 3 &&
    raw.version !== 4 &&
    raw.version !== RUNTIME_ANALYTICS_VERSION
  )
    return null;
  const recentStepIds = Array.isArray(raw.recentStepIds)
    ? recentIds(
        raw.recentStepIds,
        typeof raw.lastStepId === "string" ? raw.lastStepId : null,
      )
    : undefined;
  const recentCompletedRunIds = Array.isArray(raw.recentCompletedRunIds)
    ? recentIds(
        raw.recentCompletedRunIds,
        typeof raw.lastCompletedRunId === "string"
          ? raw.lastCompletedRunId
          : null,
      )
    : undefined;
  const usage = record(raw.usage);
  const matchedCache = record(usage.matchedCache);
  return {
    version: RUNTIME_ANALYTICS_VERSION,
    ...(needsSessionAnalyticsBackfill(value) ? { requiresBackfill: true } : {}),
    ...(recentStepIds ? { recentStepIds } : {}),
    ...(recentCompletedRunIds ? { recentCompletedRunIds } : {}),
    updatedAt:
      typeof raw.updatedAt === "string" ? raw.updatedAt : new Date(0).toISOString(),
    steps: count(raw.steps),
    completedRuns: count(raw.completedRuns),
    completedRunSteps: count(raw.completedRunSteps),
    toolCalls: count(raw.toolCalls),
    toolCounts: readToolCounts(raw.toolCounts),
    usage: {
      ...readTokenUsage(usage, usage),
      ...(typeof matchedCache.requests === "number" &&
        count(matchedCache.read) <= count(matchedCache.input) && {
        matchedCache: {
          input: count(matchedCache.input),
          read: count(matchedCache.read),
          requests: count(matchedCache.requests),
        },
      }),
    },
    models: readModelUsage(raw.models),
    durationMs: count(raw.durationMs),
    userInputCount: count(raw.userInputCount),
    lastUserInputId:
      typeof raw.lastUserInputId === "string" ? raw.lastUserInputId : null,
    lastStepId:
      typeof raw.lastStepId === "string" ? raw.lastStepId : null,
    lastCompletedRunId:
      typeof raw.lastCompletedRunId === "string"
        ? raw.lastCompletedRunId
        : null,
    ...(typeof raw.mirroredActivity === "string" && raw.mirroredActivity
      ? { mirroredActivity: raw.mirroredActivity }
      : {}),
  };
}

export function isUserInputMessage(message: AgentRuntimeMessage): boolean {
  return message.role === "user" && message.metadata?.source !== "system_injection";
}

export function countUserInputs(messages: readonly AgentRuntimeMessage[]): number {
  return messages.reduce(
    (count, message) => count + (isUserInputMessage(message) ? 1 : 0),
    0,
  );
}

export function withUserInputAnalytics(
  current: SessionAnalytics | null,
  messageId: string,
  now = new Date().toISOString(),
): SessionAnalytics {
  const base = current ?? emptySessionAnalytics();
  if (!messageId || base.lastUserInputId === messageId) return base;
  return {
    ...base,
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: now,
    userInputCount: base.userInputCount + 1,
    lastUserInputId: messageId,
  };
}

function sanitizeComposition(value: unknown): ContextComposition | null {
  const raw = record(value);
  const messages = count(raw.messages);
  const tools = count(raw.tools);
  const mcp = count(raw.mcp);
  const skills = count(raw.skills);
  const system = count(raw.system);
  const total = count(raw.total) || messages + tools + mcp + skills + system;
  if (total <= 0) return null;
  return {
    version: 2,
    messages,
    tools,
    mcp,
    skills,
    system,
    total,
    measuredAt:
      typeof raw.measuredAt === "string"
        ? raw.measuredAt
        : new Date().toISOString(),
  };
}









export function measuredContextUsageSnapshot(
  composition: unknown,
  inputTokens: number,
  stepId: string,
  limit?: number | null,
  measuredAt = new Date().toISOString(),
  modelId?: string,
): ContextUsageSnapshot | null {
  if (!stepId) return null;
  if (!Number.isSafeInteger(inputTokens) || inputTokens <= 0) return null;
  const source = sanitizeComposition(composition);
  const categories = ["messages", "tools", "mcp", "skills", "system"] as const;
  const split = {
    version: 2 as const,
    messages: 0,
    tools: 0,
    mcp: 0,
    skills: 0,
    system: 0,
    total: inputTokens,
    measuredAt,
  };
  if (source && source.total > 0) {
    let assigned = 0;
    for (const category of categories) {
      const value = Math.max(0, Math.trunc(number(source[category])));
      const scaled = Math.round((value / source.total) * inputTokens);
      split[category] = scaled;
      assigned += scaled;
    }
    split.messages = Math.max(0, split.messages + inputTokens - assigned);
  } else {
    
    split.messages = inputTokens;
  }
  return {
    version: CONTEXT_USAGE_VERSION,
    source: "provider",
    stepId,
    ...(modelId ? { modelId } : {}),
    total: inputTokens,
    limit:
      typeof limit === "number" && Number.isFinite(limit) && limit > 0
        ? Math.trunc(limit)
        : null,
    composition: split,
    measuredAt,
  };
}

export function readContextUsage(
  value: unknown,
): ContextUsageSnapshot | null {
  const raw = record(value);
  if (raw.version !== CONTEXT_USAGE_VERSION) return null;
  const measured = count(raw.measured);
  if (raw.source !== "provider" && measured <= 0) return null;
  const composition = sanitizeComposition(raw.composition);
  const total = count(raw.total) || composition?.total || 0;
  if (!composition || total <= 0) return null;
  const limit =
    typeof raw.limit === "number" && Number.isFinite(raw.limit) && raw.limit > 0
      ? Math.trunc(raw.limit)
      : null;
  return {
    version: CONTEXT_USAGE_VERSION,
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





export function withStepAnalytics(
  current: SessionAnalytics | null,
  step: AgentRunStep,
  now = new Date().toISOString(),
): SessionAnalytics | null {
  if (!settledStepStatuses.has(step.status)) return current;
  if (current?.mirroredActivity) return current;
  const base = current ?? emptySessionAnalytics();
  const recentStepIds = recentIds(base.recentStepIds, base.lastStepId);
  if (!step.id || recentStepIds.includes(step.id)) return current;
  const metadata = record(step.metadata);
  const requests = recordedUsageRequests(metadata.usage, stepUsageContext(metadata));
  const tokens = emptyUsageTotals();
  const coverage = emptyUsageCoverage();
  for (const request of requests) accumulateUsage(tokens, coverage, request);
  const { input, output, total, reasoning, cacheRead, cacheWrite } = tokens;
  const matchedCache = base.usage.matchedCache;
  const model = recordedUsageModel(step.model, requests.find((request) => typeof request?.modelId === "string"));
  const previous = Object.hasOwn(base.models, model) ? base.models[model] : undefined;
  return {
    ...base,
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: now,
    steps: base.steps + 1,
    usage: {
      ...base.usage,
      requests: base.usage.requests + coverage.requests,
      recorded: base.usage.recorded + coverage.recorded,
      missing: base.usage.missing + coverage.missing,
      input: base.usage.input + input,
      output: base.usage.output + output,
      total: base.usage.total + total,
      reasoning: base.usage.reasoning + reasoning,
      cacheRead: base.usage.cacheRead + cacheRead,
      cacheWrite: base.usage.cacheWrite + cacheWrite,
      ...(coverage.cacheMatched > 0 && {
        matchedCache: {
          input: (matchedCache?.input ?? 0) + tokens.cacheInputMatched,
          read: (matchedCache?.read ?? 0) + tokens.cacheReadMatched,
          requests: (matchedCache?.requests ?? 0) + coverage.cacheMatched,
        },
      }),
    },
    models: {
      ...base.models,
      [model]: {
        steps: (previous?.steps ?? 0) + 1,
        input: (previous?.input ?? 0) + input,
        output: (previous?.output ?? 0) + output,
        total: (previous?.total ?? 0) + total,
      },
    },
    durationMs: base.durationMs + stepExecutionDurationMs(step),
    lastStepId: step.id,
    recentStepIds: rememberId(recentStepIds, step.id),
  };
}

export function withCompletedRunAnalytics(
  current: SessionAnalytics | null,
  run: AgentRun,
  runStepCount: number,
  now = new Date().toISOString(),
): SessionAnalytics | null {
  if (run.status !== "completed") return current;
  const base = current ?? emptySessionAnalytics();
  const recentCompletedRunIds = recentIds(
    base.recentCompletedRunIds,
    base.lastCompletedRunId,
  );
  if (!run.id || recentCompletedRunIds.includes(run.id)) return current;
  return {
    ...base,
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: now,
    completedRuns: base.completedRuns + 1,
    completedRunSteps: base.completedRunSteps + Math.max(0, count(runStepCount)),
    lastCompletedRunId: run.id,
    recentCompletedRunIds: rememberId(recentCompletedRunIds, run.id),
  };
}

export function withToolCallAnalytics(
  current: SessionAnalytics | null,
  toolId: string,
  now = new Date().toISOString(),
): SessionAnalytics {
  const base = current ?? emptySessionAnalytics();
  const id = toolId.trim() || "unknown";
  return {
    ...base,
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: now,
    toolCalls: base.toolCalls + 1,
    toolCounts: {
      ...base.toolCounts,
      [id]: (base.toolCounts[id] ?? 0) + 1,
    },
  };
}


export function analyticsFromStats(stats: Record<string, unknown>): SessionAnalytics {
  const usage = record(record(stats.usage).self);
  const coverage = record(record(stats.coverage).self);
  return {
    version: RUNTIME_ANALYTICS_VERSION,
    updatedAt: new Date().toISOString(),
    steps: count(stats.roundCount),
    completedRuns: count(stats.completedRunCount),
    completedRunSteps: count(stats.completedRunSteps),
    toolCalls: count(stats.toolCallCount),
    toolCounts: readToolCounts(stats.toolBreakdown),
    usage: {
      ...readTokenUsage(usage, coverage),
      ...(typeof coverage.cacheMatched === "number" && {
        matchedCache: {
          input: count(usage.cacheInputMatched),
          read: count(usage.cacheReadMatched),
          requests: count(coverage.cacheMatched),
        },
      }),
    },
    models: readModelUsage(stats.modelBreakdown),
    durationMs: count(stats.runningDuration),
    userInputCount: count(stats.userInputCount),
    lastUserInputId: null,
    lastStepId:
      typeof stats.lastStepId === "string" ? stats.lastStepId : null,
    lastCompletedRunId:
      typeof stats.lastCompletedRunId === "string"
        ? stats.lastCompletedRunId
        : null,
  };
}

export function compositionTotals(
  composition: ContextComposition | null,
): ProjectAnalytics["totals"]["composition"] {
  return {
    messages: count(composition?.messages),
    tools: count(composition?.tools),
    mcp: count(composition?.mcp),
    skills: count(composition?.skills),
    system: count(composition?.system),
    total: count(composition?.total),
  };
}





export type ProjectAnalyticsSessionInput = Pick<
  AgentSession,
  | "id"
  | "projectId"
  | "parentSessionId"
  | "createdAt"
  | "completedAt"
  | "updatedAt"
  | "sessionMetadata"
> & {
  title: string | null;
  prompt?: string;
  activeRunId?: string | null;
  status: ProjectAnalyticsSession["status"];
};


export function usesFlowHistoryAnalytics(session: Pick<AgentSession, "sessionMetadata">): boolean {
  const { channelId } = record(session.sessionMetadata?.flow);
  return typeof channelId === "string" && channelId.length > 0;
}

export function projectAnalyticsSessionStatus(
  session: Pick<ProjectAnalyticsSessionInput, "activeRunId" | "sessionMetadata" | "status">,
): ProjectAnalyticsSession["status"] {
  if ((session.status === "running" || session.status === "queued") &&
      !session.activeRunId && usesFlowHistoryAnalytics(session)) return "idle";
  return session.status;
}


function includeUnattributedModelUsage(analytics: SessionAnalytics): SessionAnalytics {
  const { input, output, total } = Object.values(analytics.models).reduce(
    (remaining, model) => ({
      input: remaining.input - model.input,
      output: remaining.output - model.output,
      total: remaining.total - model.total,
    }),
    { input: analytics.usage.input, output: analytics.usage.output, total: analytics.usage.total },
  );
  if (input <= 0 && output <= 0 && total <= 0) return analytics;
  const model = analytics.models.unknown;
  return {
    ...analytics,
    models: {
      ...analytics.models,
      unknown: {
        steps: model?.steps ?? 0,
        input: (model?.input ?? 0) + Math.max(0, input),
        output: (model?.output ?? 0) + Math.max(0, output),
        total: (model?.total ?? 0) + Math.max(0, total),
      },
    },
  };
}


export interface ProjectAnalyticsRetainedSession {
  row: ProjectAnalyticsSession;
  retiredReason: "archived" | "deleted";
}

export function projectAnalyticsSession(
  session: ProjectAnalyticsSessionInput,
  analytics: SessionAnalytics | null,
  contextUsage: ContextUsageSnapshot | null,
): ProjectAnalyticsSession {
  const composition = contextUsage?.composition ?? null;
  const flow = record(session.sessionMetadata?.flow);
  const flowEpoch = flow.role === "member" ? count(flow.epoch) : 0;
  const models = Object.entries(analytics?.models ?? {}).sort((a, b) => b[1].total - a[1].total);
  const dominantModel = models.find(([name, model]) => name !== "unknown" && model.steps > 0)?.[0] ?? models[0]?.[0] ?? null;
  return {
    id: session.id,
    projectId: session.projectId,
    parentSessionId: session.parentSessionId,
    sessionGroup: normalizeIntentCategory(session.sessionMetadata?.intentCategory),
    title: session.title?.trim() || session.prompt?.slice(0, 120) || session.id,
    status: projectAnalyticsSessionStatus(session),
    ...(flowEpoch > 0 ? { flowEpoch } : {}),
    createdAt: session.createdAt,
    completedAt: session.completedAt,
    durationMs: analytics?.durationMs ?? 0,
    userInputCount: analytics?.userInputCount ?? 0,
    updatedAt: session.updatedAt,
    model: dominantModel,
    context: contextUsage
      ? {
          total: contextUsage.total,
          limit: contextUsage.limit,
          percent:
            contextUsage.limit && contextUsage.limit > 0
              ? Number(
                  Math.min(
                    100,
                    (contextUsage.total / contextUsage.limit) * 100,
                  ).toFixed(1),
                )
              : null,
          composition: composition!,
          measuredAt: contextUsage.measuredAt,
        }
      : null,
    analytics: analytics?.requiresBackfill ? includeUnattributedModelUsage(analytics) : analytics,
  };
}


export function emptyAnalyticsTotals(): ProjectAnalytics["totals"] {
  return {
    sessions: 0,
    activeSessions: 0,
    archivedSessions: 0,
    deletedSessions: 0,
    steps: 0,
    completedRuns: 0,
    toolCalls: 0,
    userInputs: 0,
    durationMs: 0,
    tokens: { input: 0, output: 0, total: 0 },
    cache: {
      inputTokens: 0,
      cacheReadTokens: 0,
      ratio: null as number | null,
      recorded: 0,
      requests: 0,
    },
    context: {
      totalTokens: 0,
      windowTokens: 0,
      percent: null as number | null,
      measuredSessions: 0,
    },
    composition: {
      messages: 0,
      tools: 0,
      mcp: 0,
      skills: 0,
      system: 0,
      total: 0,
    },
  };
}





export function finalizeAnalyticsTotals(
  totals: ProjectAnalytics["totals"],
): void {
  totals.cache.ratio =
    totals.cache.inputTokens > 0
      ? totals.cache.cacheReadTokens / totals.cache.inputTokens
      : null;
  totals.context.percent =
    totals.context.windowTokens > 0
      ? Number(
          Math.min(
            100,
            (totals.context.totalTokens / totals.context.windowTokens) * 100,
          ).toFixed(2),
        )
      : null;
}

type AnalyticsTotals = ProjectAnalytics["totals"];

function addCounts<K extends string>(target: Record<K, number>, source: Record<K, number>, keys: readonly K[]): void {
  for (const key of keys) target[key] += source[key];
}

const tokenCounts = ["input", "output", "total"] as const;
const activityCounts = ["steps", "completedRuns", "toolCalls"] as const;
const sessionCounts = ["sessions", "activeSessions", "userInputs", "durationMs"] as const;
const compositionCounts = ["messages", "tools", "mcp", "skills", "system", "total"] as const;

class AnalyticsBreakdown {
  private readonly models = new Map<string, ProjectAnalytics["models"][number]>();
  private readonly tools = new Map<string, number>();
  private readonly groups = new Map<string, ProjectAnalyticsGroup>();

  group(name: string | null): ProjectAnalyticsGroup {
    const key = name ?? "";
    let group = this.groups.get(key);
    if (!group) {
      group = {
        sessionGroup: name,
        sessions: 0, activeSessions: 0, steps: 0, completedRuns: 0,
        toolCalls: 0, userInputs: 0, durationMs: 0,
        tokens: { input: 0, output: 0, total: 0 },
      };
      this.groups.set(key, group);
    }
    return group;
  }

  addModel(model: string, usage: AnalyticsModelUsage, sessions: number): void {
    const current = this.models.get(model) ?? { model, sessions: 0, steps: 0, input: 0, output: 0, total: 0 };
    current.sessions += sessions;
    current.steps += usage.steps;
    addCounts(current, usage, tokenCounts);
    this.models.set(model, current);
  }

  addTool(id: string, calls: number): void {
    this.tools.set(id, (this.tools.get(id) ?? 0) + calls);
  }

  result() {
    return {
      models: [...this.models.values()].sort((a, b) => b.total - a.total),
      tools: [...this.tools].map(([toolId, calls]) => ({ toolId, calls }))
        .sort((a, b) => b.calls - a.calls).slice(0, 24),
      groups: [...this.groups.values()].sort((a, b) => b.sessions - a.sessions || b.durationMs - a.durationMs),
    };
  }
}

export function buildProjectAnalytics(
  projectId: string,
  sessions: Array<{
    session: AgentSession;
    analytics: SessionAnalytics | null;
    contextUsage: ContextUsageSnapshot | null;
  }>,
  pendingBackfill: number,
  now = new Date().toISOString(),
  retained: readonly ProjectAnalyticsRetainedSession[] = [],
): ProjectAnalytics {
  const rows = sessions
    .map(({ session, analytics, contextUsage }) =>
      projectAnalyticsSession(session, analytics, contextUsage),
    )
    .sort(byUpdatedAtDesc);
  
  const counted = [...rows, ...retained.map((entry) => entry.row)];
  const totals = emptyAnalyticsTotals();
  totals.sessions = counted.length;
  totals.activeSessions = counted.filter((row) => activeStatuses.has(row.status))
    .length;
  totals.archivedSessions = retained.filter(
    (entry) => entry.retiredReason === "archived",
  ).length;
  totals.deletedSessions = retained.filter(
    (entry) => entry.retiredReason === "deleted",
  ).length;
  const breakdown = new AnalyticsBreakdown();
  for (const row of counted) {
    const group = breakdown.group(row.sessionGroup);
    group.sessions += 1;
    if (activeStatuses.has(row.status)) group.activeSessions += 1;
    group.userInputs += row.userInputCount;
    group.durationMs += row.durationMs;
    const analytics = row.analytics;
    if (analytics) {
      addCounts(totals, analytics, activityCounts);
      totals.userInputs += analytics.userInputCount;
      totals.durationMs += analytics.durationMs;
      addCounts(group, analytics, activityCounts);
      addCounts(group.tokens, analytics.usage, tokenCounts);
      addCounts(totals.tokens, analytics.usage, tokenCounts);
      const matchedCache = analytics.usage.matchedCache;
      totals.cache.inputTokens += matchedCache?.input ?? 0;
      totals.cache.cacheReadTokens += matchedCache?.read ?? 0;
      totals.cache.recorded += matchedCache?.requests ?? 0;
      totals.cache.requests += analytics.usage.requests;
      for (const [model, usage] of Object.entries(analytics.models)) breakdown.addModel(model, usage, 1);
      for (const [toolId, calls] of Object.entries(analytics.toolCounts)) breakdown.addTool(toolId, calls);
    }
    if (row.context) {
      totals.context.totalTokens += row.context.total;
      totals.context.measuredSessions += 1;
      if (row.context.limit) totals.context.windowTokens += row.context.limit;
      addCounts(totals.composition, compositionTotals(row.context.composition), compositionCounts);
    }
  }
  finalizeAnalyticsTotals(totals);
  return {
    projectId,
    generatedAt: now,
    pendingBackfill,
    sessions: rows,
    totals,
    ...breakdown.result(),
  };
}

function addTotals(target: AnalyticsTotals, source: AnalyticsTotals): void {
  addCounts(target, source, sessionCounts);
  addCounts(target, source, activityCounts);
  addCounts(target, source, ["archivedSessions", "deletedSessions"]);
  addCounts(target.tokens, source.tokens, tokenCounts);
  addCounts(target.cache, source.cache, ["inputTokens", "cacheReadTokens", "recorded", "requests"]);
  addCounts(target.context, source.context, ["totalTokens", "windowTokens", "measuredSessions"]);
  addCounts(target.composition, source.composition, compositionCounts);
}

export function mergeWorkspaceAnalytics(
  perWorkspace: readonly ProjectAnalytics[],
  pendingBackfill: number,
  now = new Date().toISOString(),
): GlobalAnalytics {
  const totals = emptyAnalyticsTotals();
  const breakdown = new AnalyticsBreakdown();
  const sessions: ProjectAnalyticsSession[] = [];
  for (const analysis of perWorkspace) {
    sessions.push(...analysis.sessions);
    addTotals(totals, analysis.totals);
    for (const model of analysis.models) breakdown.addModel(model.model, model, model.sessions);
    for (const tool of analysis.tools) breakdown.addTool(tool.toolId, tool.calls);
    for (const group of analysis.groups) {
      const current = breakdown.group(group.sessionGroup);
      addCounts(current, group, sessionCounts);
      addCounts(current, group, activityCounts);
      addCounts(current.tokens, group.tokens, tokenCounts);
    }
  }
  finalizeAnalyticsTotals(totals);
  return {
    generatedAt: now,
    pendingBackfill,
    totals,
    ...breakdown.result(),
    sessions: sessions.sort(byUpdatedAtDesc),
    workspaces: perWorkspace
      .map((analysis) => ({
        projectId: analysis.projectId,
        totals: analysis.totals,
        models: analysis.models,
        tools: analysis.tools,
        groups: analysis.groups,
      }))
      .sort(
        (a, b) =>
          b.totals.sessions - a.totals.sessions ||
          b.totals.durationMs - a.totals.durationMs,
      ),
  };
}
