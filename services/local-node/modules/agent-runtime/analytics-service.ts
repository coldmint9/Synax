import type { AgentSession } from "./contracts.js";
import {
  analyticsFromStats,
  buildProjectAnalytics,
  byUpdatedAtDesc,
  measuredContextUsageSnapshot,
  needsSessionAnalyticsBackfill,
  mergeWorkspaceAnalytics,
  projectAnalyticsSession,
  readContextUsage,
  readSessionAnalytics,
  usesFlowHistoryAnalytics,
  type GlobalAnalytics,
  type ProjectAnalytics,
  type ProjectAnalyticsRetainedSession,
  type ProjectAnalyticsSession,
} from "./analytics-projection.js";
import { persistRetiredSession, readAllRetiredSessions, readRetiredSessions, type RetiredSessionEntry } from "./analytics-retention.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { projectSessionState } from "./session-projection.js";
import { runtimeBus } from "./runtime-bus.js";
import {
  resetSessionContextLimitCache,
  resolveSessionContextLimit,
} from "./session-context-limit.js";
import { runtimeHistory } from "./sidecar/runtime-history.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";



const BACKFILL_PER_REQUEST = 8;
const BACKFILL_CONCURRENCY = 3;
const CACHE_MS = 4_000;

const BACKGROUND_INTERVAL_MS = 60_000;
const BACKGROUND_FIRST_DELAY_MS = 15_000;

const BACKGROUND_BATCH = 64;

const inFlightBackfills = new Map<string, Promise<void>>();
const attemptedBackfills = new Map<string, string>();
const failedBackfills = new Map<string, number>();
const FAILURE_COOLDOWN_MS = 60_000;
const cache = new Map<string, { at: number; value: ProjectAnalytics }>();
let globalCache: { at: number; value: GlobalAnalytics } | null = null;








async function sessionProjections(projectId?: string): Promise<AgentSession[]> {
  return (await runtimeSessionControl.listSessionProjection())
    .map((item) => projectSessionState(item as never))
    .filter(
      (session) =>
        (!projectId || session.projectId === projectId) &&
        !session.sessionMetadata?.deletedAt,
    );
}








async function retainedSessionRows(
  projectId: string,
  all: readonly AgentSession[],
  entries?: RetiredSessionEntry[],
): Promise<ProjectAnalyticsRetainedSession[]> {
  const rows: ProjectAnalyticsRetainedSession[] = all
    .filter((session) => session.sessionMetadata?.archivedAt)
    .map((session) => ({
      row: projectAnalyticsSession(
        session,
        readSessionAnalytics(session.sessionMetadata?.runtimeAnalytics),
        readContextUsage(session.sessionMetadata?.contextUsage),
      ),
      retiredReason: "archived" as const,
    }));
  const liveIds = new Set(all.map((session) => session.id));
  
  let retired: Awaited<ReturnType<typeof readRetiredSessions>> = [];
  try {
    const ledger = entries ?? await readRetiredSessions(projectId);
    if (Array.isArray(ledger)) retired = ledger;
  } catch (error) {
    logger.warn(
      { error, projectId },
      "[analytics] retired-session ledger could not be read",
    );
  }
  for (const entry of retired) {
    if (liveIds.has(entry.sessionId)) continue;
    rows.push({
      row: projectAnalyticsSession(
        {
          id: entry.sessionId,
          projectId,
          parentSessionId: entry.parentSessionId,
          title: entry.title,
          status: entry.status as ProjectAnalyticsSession["status"],
          createdAt: entry.createdAt,
          completedAt: entry.completedAt,
          updatedAt: entry.updatedAt,
          sessionMetadata: {
            intentCategory: entry.sessionGroup,
          } as AgentSession["sessionMetadata"],
        },
        readSessionAnalytics(entry.analytics),
        readContextUsage(entry.contextUsage),
      ),
      retiredReason: entry.retiredReason,
    });
  }
  return rows;
}

async function backfillSession(session: AgentSession): Promise<void> {
  const existing = inFlightBackfills.get(session.id);
  if (existing) return existing;
  const task = (async () => {
    try {
      await backfillSessionNow(session);
    } catch (error) {
      failedBackfills.set(session.id, Date.now());
      throw error;
    }
  })();
  inFlightBackfills.set(session.id, task);
  try {
    await task;
  } finally {
    inFlightBackfills.delete(session.id);
  }
}

async function backfillSessionNow(session: AgentSession): Promise<void> {
  
  
  const contextLimit = await resolveSessionContextLimit(session);
  const needsAnalytics = needsSessionAnalyticsRemirror(session);
  const previousUsage = readContextUsage(session.sessionMetadata?.contextUsage);
  if (!needsAnalytics && previousUsage && (contextLimit === null || contextLimit === previousUsage.limit)) {
    
    
    attemptedBackfills.set(session.id, backfillActivity(session));
    failedBackfills.delete(session.id);
    return;
  }
  const stats = await readSelfStats(session.id, contextLimit);
  const analytics = {
    ...analyticsFromStats(stats),
    mirroredActivity: backfillActivity(session),
  };
  const contextUsage = contextUsageFromStats(session.id, stats);
  const repairingMissingContext = !needsAnalytics && !previousUsage;
  const sessionMetadata = {
    ...(!repairingMissingContext ? { runtimeAnalytics: analytics } : {}),
    ...(contextLimit && contextLimit !== session.sessionMetadata?.contextLimit
      ? { contextLimit }
      : {}),
    ...(contextUsage ? { contextUsage } : {}),
  };
  if (Object.keys(sessionMetadata).length > 0) {
    await runtimeSessionControl.sessionPatch(
      session.id,
      `analytics-backfill:${session.id}:${Date.now()}`,
      { sessionMetadata },
      
      contextUsage
        ? { key: "contextUsage", value: session.sessionMetadata?.contextUsage ?? null }
        : undefined,
    );
    if (contextUsage) {
      runtimeBus.emit({
        type: "session_changed",
        sessionId: session.id,
        patch: { sessionMetadata: { contextUsage } },
      });
    }
  }
  attemptedBackfills.set(session.id, backfillActivity(session));
  failedBackfills.delete(session.id);
  cache.delete(session.projectId);
  globalCache = null;
}

function readSelfStats(sessionId: string, contextLimit: number | null) {
  return runtimeHistory.sessionStatsAuthoritative(
    sessionId,
    contextLimit,
    
    
    { tree: false },
  );
}

function contextUsageFromStats(sessionId: string, stats: Record<string, unknown>) {
  const context = (stats.context ?? {}) as {
    requestId?: unknown;
    modelId?: unknown;
    inputTokens?: unknown;
    measuredAt?: unknown;
  };
  const inputTokens = context.inputTokens;
  return (
    typeof inputTokens === "number" && Number.isSafeInteger(inputTokens) && inputTokens > 0
      ? measuredContextUsageSnapshot(
          stats.contextComposition,
          inputTokens,
          typeof context.requestId === "string" ? context.requestId : sessionId,
          typeof stats.contextLimit === "number" ? stats.contextLimit : null,
          typeof context.measuredAt === "string" ? context.measuredAt : undefined,
          typeof context.modelId === "string" ? context.modelId : undefined,
        )
      : null
  );
}








function pendingContextLimitRefresh(session: AgentSession): boolean {
  const snapshot = readContextUsage(session.sessionMetadata?.contextUsage);
  if (!snapshot) return false;
  const recorded = session.sessionMetadata?.contextLimit;
  const window = typeof recorded === "number" && recorded > 0 ? recorded : null;
  
  if (window === null) return !attemptedBackfills.has(session.id);
  return snapshot.limit !== window && attemptedBackfills.get(session.id) !== backfillActivity(session);
}

type AnalyticsActivitySession = Pick<AgentSession, "status" | "completedAt" | "sessionMetadata"> &
  Partial<Pick<AgentSession, "activeRunId">>;

function backfillActivity(session: AnalyticsActivitySession): string {
  const activity = session.activeRunId ?? session.completedAt ?? session.status;
  const auxiliary = session.sessionMetadata?.lastAuxiliaryUsageId;
  
  const key = usesFlowHistoryAnalytics(session) ? `flow:${activity}` : activity;
  return typeof auxiliary === "string" ? `${key}|${auxiliary}` : key;
}






export function needsSessionAnalyticsRemirror(session: AnalyticsActivitySession): boolean {
  const raw = session.sessionMetadata?.runtimeAnalytics;
  if (needsSessionAnalyticsBackfill(raw)) return true;
  const analytics = readSessionAnalytics(raw);
  if (!analytics) return true;
  const activity = backfillActivity(session);
  if (analytics.mirroredActivity || usesFlowHistoryAnalytics(session) ||
      typeof session.sessionMetadata?.lastAuxiliaryUsageId === "string")
    return analytics.mirroredActivity !== activity;
  return (
    analytics.steps === 0 &&
    Boolean(session.activeRunId || session.completedAt || analytics.userInputCount)
  );
}


export async function retainAnalyticsBeforePurge(sessionId: string, fallback?: AgentSession): Promise<void> {
  await inFlightBackfills.get(sessionId)?.catch(() => {});
  let latest = fallback;
  try {
    latest = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId);
    if (needsSessionAnalyticsRemirror(latest) || !readSessionAnalytics(latest.sessionMetadata?.runtimeAnalytics)?.mirroredActivity) {
      const stats = await readSelfStats(sessionId, await resolveSessionContextLimit(latest));
      latest = {
        ...latest,
        sessionMetadata: {
          ...latest.sessionMetadata,
          runtimeAnalytics: analyticsFromStats(stats),
          contextUsage: contextUsageFromStats(sessionId, stats) ?? latest.sessionMetadata?.contextUsage,
        },
      };
    }
  } catch (error) {
    const code = (error as { code?: string })?.code;
    if (code === "NOT_FOUND") return;
    if (!latest) {
      if (code === "PROJECTION_MISSING" || code === "session_unavailable") return;
      throw error;
    }
    logger.warn({ error, sessionId }, "[analytics] history could not be mirrored before purge");
  }
  if (latest) await persistRetiredSession(latest, "deleted");
}

function pendingContextUsageBackfill(session: AgentSession): boolean {
  if (
    attemptedBackfills.get(session.id) === backfillActivity(session) ||
    readContextUsage(session.sessionMetadata?.contextUsage)
  ) {
    return false;
  }
  const analytics = readSessionAnalytics(session.sessionMetadata?.runtimeAnalytics);
  return Boolean(session.activeRunId || session.completedAt || analytics?.userInputCount || analytics?.steps);
}








export async function refreshSessionContextLimit(
  session: AgentSession,
): Promise<void> {
  try {
    await backfillSessionNow(session);
  } catch (error) {
    logger.warn(
      { error, sessionId: session.id },
      "[analytics] context window refresh failed",
    );
  }
}

let providerWindowRefresh: Promise<number> | null = null;
let providerWindowRefreshQueued = false;








export function refreshProviderContextLimits(): Promise<number> {
  if (providerWindowRefresh) {
    providerWindowRefreshQueued = true;
    return providerWindowRefresh;
  }
  providerWindowRefresh = runProviderWindowRefresh().finally(() => {
    providerWindowRefresh = null;
  });
  return providerWindowRefresh;
}

async function runProviderWindowRefresh(): Promise<number> {
  let refreshed = 0;
  do {
    providerWindowRefreshQueued = false;
    
    resetSessionContextLimitCache();
    for (const session of await sessionProjections()) {
      const snapshot = readContextUsage(session.sessionMetadata?.contextUsage);
      if (!snapshot) continue;
      const window = await resolveSessionContextLimit(session);
      if (window === null || window === snapshot.limit) continue;
      await refreshSessionContextLimit(session);
      refreshed++;
    }
  } while (providerWindowRefreshQueued);
  return refreshed;
}

function pendingBackfills(sessions: readonly AgentSession[]): AgentSession[] {
  const now = Date.now();
  return sessions
    .filter((session) => {
      if ("unavailable" in session && session.unavailable) {
        failedBackfills.delete(session.id);
        return false;
      }
      const analyticsPending =
        needsSessionAnalyticsRemirror(session) &&
        attemptedBackfills.get(session.id) !== backfillActivity(session);
      if (
        !analyticsPending &&
        !pendingContextLimitRefresh(session) &&
        !pendingContextUsageBackfill(session)
      ) {
        return false;
      }
      return (failedBackfills.get(session.id) ?? 0) + FAILURE_COOLDOWN_MS < now;
    })
    
    .sort(byUpdatedAtDesc);
}


async function backfillBatch(
  sessions: readonly AgentSession[],
  limit: number,
): Promise<number> {
  const pending = pendingBackfills(sessions);
  const batch = pending.slice(0, limit);
  let cursor = 0;
  const worker = async () => {
    while (cursor < batch.length) {
      const session = batch[cursor++];
      try {
        await backfillSession(session);
      } catch {
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(BACKFILL_CONCURRENCY, batch.length) }, worker),
  );
  return Math.max(0, pending.length - batch.length);
}

export async function projectAnalytics(
  projectId: string,
): Promise<ProjectAnalytics> {
  const cached = cache.get(projectId);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  let sessions = await sessionProjections(projectId);
  const pending = await backfillBatch(sessions, BACKFILL_PER_REQUEST);
  sessions = await sessionProjections(projectId);
  const pendingAfter = sessions.filter((session) =>
    needsSessionAnalyticsRemirror(session),
  ).length;
  const retained = await retainedSessionRows(projectId, sessions);
  const value = buildProjectAnalytics(
    projectId,
    sessions
      .filter((session) => !session.sessionMetadata?.archivedAt)
      .map((session) => ({
        session,
        analytics: readSessionAnalytics(
          session.sessionMetadata?.runtimeAnalytics,
        ),
        contextUsage: readContextUsage(session.sessionMetadata?.contextUsage),
      })),
    Math.max(pending, pendingAfter),
    new Date().toISOString(),
    retained,
  );
  cache.set(projectId, { at: Date.now(), value });
  if (cache.size > 16) cache.delete(cache.keys().next().value!);
  return value;
}









export async function globalAnalytics(): Promise<GlobalAnalytics> {
  if (globalCache && Date.now() - globalCache.at < CACHE_MS)
    return globalCache.value;
  let sessions = await sessionProjections();
  await backfillBatch(sessions, BACKFILL_PER_REQUEST);
  sessions = await sessionProjections();
  const byProject = new Map<string, AgentSession[]>();
  for (const session of sessions) {
    const list = byProject.get(session.projectId) ?? [];
    list.push(session);
    byProject.set(session.projectId, list);
  }
  const retiredByProject = await readAllRetiredSessions();
  for (const projectId of retiredByProject.keys()) {
    if (!byProject.has(projectId)) byProject.set(projectId, []);
  }
  const now = new Date().toISOString();
  let pendingBackfill = 0;
  const perWorkspace = await Promise.all(
    [...byProject.entries()].map(async ([projectId, projectSessions]) => {
      const pending = projectSessions.filter((session) =>
        needsSessionAnalyticsRemirror(session),
      ).length;
      pendingBackfill += pending;
      const retained = await retainedSessionRows(projectId, projectSessions, retiredByProject.get(projectId) ?? []);
      return buildProjectAnalytics(
        projectId,
        projectSessions
          .filter((session) => !session.sessionMetadata?.archivedAt)
          .map((session) => ({
            session,
            analytics: readSessionAnalytics(
              session.sessionMetadata?.runtimeAnalytics,
            ),
            contextUsage: readContextUsage(
              session.sessionMetadata?.contextUsage,
            ),
          })),
        pending,
        now,
        retained,
      );
    }),
  );
  const value = mergeWorkspaceAnalytics(perWorkspace, pendingBackfill, now);
  globalCache = { at: Date.now(), value };
  return value;
}







export async function runAnalyticsBackfillPass(
  limit = BACKGROUND_BATCH,
): Promise<number> {
  const sessions = await sessionProjections();
  if (failedBackfills.size) {
    const ids = new Set(sessions.map(session => session.id));
    for (const id of failedBackfills.keys()) {
      if (!ids.has(id)) failedBackfills.delete(id);
    }
  }
  return backfillBatch(sessions, limit);
}

let backgroundTimer: ReturnType<typeof setInterval> | null = null;
let backgroundKickoff: ReturnType<typeof setTimeout> | null = null;
let backgroundPass: Promise<void> | null = null;
let backgroundStopped = false;
let settledRevision: string | undefined;

function runBackgroundPass(): Promise<void> {
  return (backgroundPass ??= (async () => {
    try {
      const { revision } = await runtimeSessionControl.sessionMaintenance();
      if (revision && revision === settledRevision) return;
      const pending = await runAnalyticsBackfillPass();
      
      
      settledRevision = pending === 0 && failedBackfills.size === 0 ? revision : undefined;
      if (pending > 0)
        logger.debug(
          { pending },
          "[agent-runtime] analytics backfill continues on the next pass",
        );
    } catch (error) {
      logger.warn({ error }, "[agent-runtime] analytics backfill pass failed");
    } finally {
      backgroundPass = null;
    }
  })());
}

export function startAnalyticsBackfill(): void {
  if (backgroundTimer || backgroundStopped) return;
  backgroundKickoff = setTimeout(() => {
    backgroundKickoff = null;
    void runBackgroundPass();
  }, BACKGROUND_FIRST_DELAY_MS);
  backgroundKickoff.unref?.();
  backgroundTimer = setInterval(() => {
    void runBackgroundPass();
  }, BACKGROUND_INTERVAL_MS);
  backgroundTimer.unref?.();
}

export async function stopAnalyticsBackfill(): Promise<void> {
  backgroundStopped = true;
  settledRevision = undefined;
  if (backgroundKickoff) clearTimeout(backgroundKickoff);
  if (backgroundTimer) clearInterval(backgroundTimer);
  backgroundKickoff = null;
  backgroundTimer = null;
  await backgroundPass?.catch(() => {});
}

export function invalidateProjectAnalytics(projectId?: string): void {
  
  globalCache = null;
  if (projectId) cache.delete(projectId);
  else cache.clear();
}
