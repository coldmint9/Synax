import { Hono } from "hono";
import type { Context } from "hono";
import * as z from "zod/v4";
import { getGlobalConfig } from "../../../infrastructure/runtime/config/config-store.js";
import { logger } from "../../../infrastructure/runtime/logger.js";
import type { AgentSession } from "../../../modules/agent-runtime/contracts.js";
import { agentRuntimeStore, agentSessionRuntime, clearInactiveSessionsBodySchema } from "../../../modules/agent-runtime/index.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { AgentNotFoundError, AgentValidationError } from "../../../modules/agent-runtime/runtime-errors.js";
import { invalidateSessionEnvironment } from "../../../modules/agent-runtime/session-environment.js";
import { projectSessionState } from "../../../modules/agent-runtime/session-projection.js";
import { filterInactiveArchiveCandidates, isSessionActive, planInactiveArchive } from "../../../modules/agent-runtime/inactive-session-archive.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { stopSessionEngineRuns } from "../../../modules/agent-runtime/session-engine-lifecycle.js";
import {
  archiveSessionAfterShutdown,
  archiveSessionTree,
  deleteSessionPermanently,
  permanentlyDeleteSessions,
} from "../../../modules/agent-runtime/session-lifecycle-service.js";
import { readControl, readJson, runtimeError, validationError, runtimeRoute } from "./shared.js";

const routes = new Hono();

const listArchivesQuerySchema = z.object({
  projectId: z.string().trim().min(1).max(256).optional(),
  q: z.string().trim().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).default(0),
});

type ArchiveBatch = {
  archiveBatchId: string;
  rootSessionId: string;
  title: string | null;
  prompt: string;
  projectId: string;
  archivedAt: string;
  sessionCount: number;
};





async function listArchiveBatches(filter: {
  projectId?: string;
  q?: string;
}): Promise<ArchiveBatch[]> {
  const query = filter.q?.toLocaleLowerCase();
  const groups = new Map<string, ArchiveBatch>();
  for (const raw of await runtimeSessionControl.listSessionProjection()) {
    const session = projectSessionState(raw as never) as AgentSession;
    const metadata = session.sessionMetadata ?? {};
    const archivedAt =
      typeof metadata.archivedAt === "string" ? metadata.archivedAt : undefined;
    const archiveBatchId =
      typeof metadata.archiveBatchId === "string"
        ? metadata.archiveBatchId
        : undefined;
    if (
      !archivedAt ||
      !archiveBatchId ||
      session.sessionMetadata?.deletedAt ||
      (filter.projectId && session.projectId !== filter.projectId)
    )
      continue;
    if (
      query &&
      !session.title?.toLocaleLowerCase().includes(query) &&
      !session.prompt.toLocaleLowerCase().includes(query)
    )
      continue;
    const existing = groups.get(archiveBatchId);
    if (existing) existing.sessionCount += 1;
    else
      groups.set(archiveBatchId, {
        archiveBatchId,
        rootSessionId: archiveBatchId,
        title: session.title,
        prompt: session.prompt,
        projectId: session.projectId,
        archivedAt,
        sessionCount: 1,
      });
  }
  return [...groups.values()].sort(
    (a, b) =>
      b.archivedAt.localeCompare(a.archivedAt) ||
      a.rootSessionId.localeCompare(b.rootSessionId),
  );
}

function readArchiveFilter(c: Context) {
  return listArchivesQuerySchema.safeParse(
    Object.fromEntries(new URL(c.req.url).searchParams),
  );
}

routes.get("/session-archives", async (c) => {
  const parsed = readArchiveFilter(c);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const { projectId, q, limit, offset } = parsed.data;
    const all = await listArchiveBatches({ projectId, q });
    const page = all.slice(offset, offset + limit);
    const retentionDays = getGlobalConfig().sessionArchiveRetentionDays;
    const retention = retentionDays === undefined ? 7 : retentionDays;
    return c.json({
      totalCount: all.length,
      items: page.map((item) => ({
        ...item,
        scheduledDeletionAt:
          retention === null
            ? null
            : new Date(
                Date.parse(item.archivedAt) + retention * 86400000,
              ).toISOString(),
      })),
    });
  } catch (error) {
    return runtimeError(c, error);
  }
});





routes.delete("/session-archives", async (c) => {
  const parsed = readArchiveFilter(c);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const { projectId, q } = parsed.data;
    const batches = await listArchiveBatches({ projectId, q });
    const batchIds = new Set(batches.map((batch) => batch.archiveBatchId));
    const members = new Map<string, string[]>();
    for (const raw of await runtimeSessionControl.listSessionProjection()) {
      const session = projectSessionState(raw as never) as AgentSession;
      const metadata = session.sessionMetadata ?? {};
      const batchId =
        typeof metadata.archiveBatchId === "string"
          ? metadata.archiveBatchId
          : undefined;
      if (!batchId || !metadata.archivedAt || !batchIds.has(batchId)) continue;
      members.set(batchId, [...(members.get(batchId) ?? []), session.id]);
    }
    
    
    const ids = batches.flatMap((batch) => [
      batch.archiveBatchId,
      ...(members.get(batch.archiveBatchId) ?? []).filter(
        (id) => id !== batch.archiveBatchId,
      ),
    ]);
    if (ids.length === 0)
      return c.json({ ok: true, deletedBatchCount: 0, deletedSessionCount: 0 });
    
    
    try {
      await stopSessionEngineRuns({
        sessionIds: ids,
        reason: "Session deleted by user.",
      });
    } catch (error) {
      logger.warn(
        { error },
        "[runtime] archived engine stop failed before bulk purge",
      );
    }
    await permanentlyDeleteSessions(ids);
    return c.json({
      ok: true,
      deletedBatchCount: batches.length,
      deletedSessionCount: ids.length,
    });
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "POST", "/session-archives/:batchId/restore", async (c) => {
  {
    const batchId = c.req.param("batchId");
    const projected = (await runtimeSessionControl.listSessionProjection())
      .map((item) => projectSessionState(item as never) as AgentSession)
      .filter(
        (session) =>
          session.sessionMetadata?.archiveBatchId === batchId &&
          session.sessionMetadata?.archivedAt,
      );
    if (!projected.some((session) => session.id === batchId))
      throw new AgentNotFoundError(batchId);
    await Promise.all(
      projected.map((session) =>
        runtimeSessionControl.sessionPatch(
          session.id,
          `restore:${batchId}:${session.id}`,
          {
            sessionMetadata: {
              archivedAt: null,
              archiveBatchId: null,
              deletedAt: null,
            },
          },
        ),
      ),
    );
    let restoredSessionIds = projected.map((session) => session.id);
    try {
      restoredSessionIds = agentRuntimeStore.restoreArchivedBatch(batchId);
    } catch (error) {
      logger.warn(
        { batchId, error },
        "[runtime] archived batch compatibility mirror restore failed",
      );
    }
    return c.json({ ok: true, restoredSessionIds });
  }
});
runtimeRoute(routes, "DELETE", "/session-archives/:batchId", async (c) => {
  {
    const batchId = c.req.param("batchId");
    const archived = (await runtimeSessionControl.listSessionProjection())
      .map((item) => projectSessionState(item as never) as AgentSession)
      .filter(
        (session) =>
          session.sessionMetadata?.archiveBatchId === batchId &&
          session.sessionMetadata?.archivedAt,
      );
    if (!archived.some((session) => session.id === batchId))
      throw new AgentNotFoundError(batchId);
    await permanentlyDeleteSessions([batchId, ...archived.filter((session) => session.id !== batchId).map((session) => session.id)]);
    return c.json({
      ok: true,
      deletedSessionIds: archived.map((session) => session.id),
    });
  }
});
async function archiveSessionRoute(c: Context) {
  try {
    const id = c.req.param("sessionId");
    if (!id) throw new AgentValidationError("Session id is required.");
    const control = await readControl(c);
    const result = await archiveSessionTree(id, control.runId);
    return c.json({
      ok: true,
      ...result,
      ...(c.req.method === "DELETE"
        ? { deletedSessionIds: result.archivedSessionIds }
        : {}),
    });
  } catch (error) {
    return runtimeError(c, error);
  }
}
routes.post("/sessions/:sessionId/archive", archiveSessionRoute);

routes.delete("/sessions/:sessionId", archiveSessionRoute);
runtimeRoute(routes, "POST", "/sessions/:sessionId/delete-permanently", async (c) => {
  const deletedSessionIds = await deleteSessionPermanently(c.req.param("sessionId"));
  return c.json({ ok: true, deletedSessionIds });
});





export async function listInactiveArchiveCandidatesRoute(c: Context) {
  try {
    const projectId = c.req.query("projectId");
    if (!projectId) return c.json({ error: "projectId is required" }, 400);
    const listed = (await runtimeSessionControl.listSessionProjection()) as AgentSession[];
    const candidates = planInactiveArchive(
      listed.filter(
        (session) =>
          session.projectId === projectId &&
          !session.sessionMetadata?.archivedAt &&
          !session.sessionMetadata?.deletedAt &&
          !session.sessionMetadata?.forkPreparing,
      ),
      (id) => runCoordinator.isActive(id),
    );
    return c.json({
      ok: true,
      totalCount: candidates.length,
      items: candidates.map((candidate) => ({
        session: candidate.root,
        subtreeSize: candidate.sessionIds.length,
        lastActivityAt: candidate.lastActivityAt,
      })),
    });
  } catch (error) {
    return runtimeError(c, error);
  }
}

export async function archiveInactiveSessionsRoute(c: Context) {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = clearInactiveSessionsBodySchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const { projectId, before, after, sessionIds } = parsed.data;
    
    const plans = filterInactiveArchiveCandidates(
      planInactiveArchive(
        agentSessionRuntime.list({
          projectId,
          limit: Number.MAX_SAFE_INTEGER,
        }),
        (id) => runCoordinator.isActive(id),
      ),
      { before, after, sessionIds },
    );
    const archivedIds: string[] = [];
    const skippedSessionIds: string[] = [];
    let archivedBatchCount = 0;
    for (const plan of plans) {
      const startedDuringSweep = agentSessionRuntime
        .listSessionTree(plan.root.id)
        .some((session) => isSessionActive(session, (id) => runCoordinator.isActive(id)));
      if (startedDuringSweep) {
        skippedSessionIds.push(plan.root.id);
        continue;
      }
      const archived = await archiveSessionAfterShutdown(plan.root.id);
      archivedBatchCount += 1;
      archivedIds.push(...archived.archivedSessionIds);
      for (const archivedId of archived.archivedSessionIds)
        invalidateSessionEnvironment(archivedId);
      if (archived.parentId) invalidateSessionEnvironment(archived.parentId);
    }
    return c.json({
      ok: true,
      archivedBatchCount,
      archivedCount: archivedIds.length,
      archivedSessionIds: archivedIds,
      skippedSessionIds,
    });
  } catch (error) {
    return runtimeError(c, error);
  }
}

export const archivesRoutes = routes;
