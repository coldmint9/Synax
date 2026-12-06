import { retainedAnalyticsStore, type RetiredSessionEntry, type RetiredSessionReason } from "../../infrastructure/analytics/retained-analytics-store.js";
import { logger } from "../../infrastructure/runtime/logger.js";
import { projectAnalyticsSessionStatus } from "./analytics-projection.js";
import type { AgentSession } from "./contracts.js";
import { normalizeIntentCategory } from "./session-classification.js";
import { onSessionRetired } from "./session-store.js";

export type { RetiredSessionEntry, RetiredSessionReason };

function recordValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}








export function retiredSessionEntry(
  session: AgentSession,
  reason: RetiredSessionReason,
  now = new Date().toISOString(),
): RetiredSessionEntry | null {
  if (!session?.id || !session.projectId) return null;
  const metadata = recordValue(session.sessionMetadata);
  return {
    sessionId: session.id,
    projectId: session.projectId,
    title:
      session.title?.trim() || session.prompt?.slice(0, 120) || session.id,
    sessionGroup: normalizeIntentCategory(metadata.intentCategory),
    parentSessionId: session.parentSessionId ?? null,
    status: typeof session.status === "string" ? projectAnalyticsSessionStatus(session) : "completed",
    createdAt: session.createdAt,
    completedAt: session.completedAt ?? null,
    updatedAt: session.updatedAt,
    retiredAt: now,
    retiredReason: reason,
    analytics: metadata.runtimeAnalytics ?? null,
    contextUsage: metadata.contextUsage ?? null,
  };
}


export async function readRetiredSessions(
  projectId: string,
): Promise<RetiredSessionEntry[]> {
  return retainedAnalyticsStore.read(projectId);
}

export function readAllRetiredSessions(): Promise<Map<string, RetiredSessionEntry[]>> {
  return retainedAnalyticsStore.readAll();
}

export async function persistRetiredSession(
  session: AgentSession,
  reason: RetiredSessionReason,
): Promise<void> {
  const entry = retiredSessionEntry(session, reason);
  if (!entry) return;
  await retainedAnalyticsStore.upsert(entry.projectId, [entry]);
}

let dispose: (() => void) | null = null;







export function registerAnalyticsRetention(): () => void {
  if (dispose) return dispose;
  const off = onSessionRetired(({ session, reason }) => {
    
    void persistRetiredSession(session, reason).catch((error) => {
      logger.warn({ error, sessionId: session.id }, "[analytics] retired session could not be recorded");
    });
  });
  dispose = () => {
    off();
    dispose = null;
  };
  return dispose;
}
