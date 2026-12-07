import { randomUUID } from "node:crypto";
import { Hono } from "hono";
import * as z from "zod/v4";
import { logger } from "../../../infrastructure/runtime/logger.js";
import type { AgentSession } from "../../../modules/agent-runtime/contracts.js";
import { agentRuntimeStore, createSessionRequestSchema, listSessionsQuerySchema } from "../../../modules/agent-runtime/index.js";
import { listSideChatSessionIds, openSideChat, readSideChat } from "../../../modules/agent-runtime/side-chat-service.js";
import { sideChatRequestSchema, sessionStopTargets, type SessionStopScope } from "../../../modules/agent-runtime/side-chat-contract.js";
import { withSessionWorkspaceLock } from "../../../modules/agent-runtime/session-workspace-lock.js";
import { compareSessions } from "../../../modules/agent-runtime/session-query/query.js";
import { flowRoleOf } from "../../../modules/flow/delivery-adapter.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { stopSessionEngineRuns } from "../../../modules/agent-runtime/session-engine-lifecycle.js";
import { AgentValidationError } from "../../../modules/agent-runtime/runtime-errors.js";
import { invalidateSessionEnvironment } from "../../../modules/agent-runtime/session-environment.js";
import { startManualContextCompaction } from "../../../modules/agent-runtime/manual-context-compaction.js";
import { projectSessionState, projectSessionSummary } from "../../../modules/agent-runtime/session-projection.js";
import { recordCloseoutDecision } from "../../../modules/agent-runtime/closeout-service.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { applySessionMode, deferSessionMode } from "../../../modules/agent-runtime/session-mode.js";
import { workflowMode } from "../../../modules/agent-runtime/workflow-mode.js";
import { clearGoalForSession, goalAfterUserAction } from "../../../modules/agent-runtime/goal-runtime.js";
import { MAX_ROUNDS_LIMIT } from "../../../modules/agent-runtime/goal-state.js";
import { GitWorkspaceError } from "../../../modules/git-workspaces.js";
import { createRootSession, RootSessionUnprocessableError } from "../../../modules/agent-runtime/root-session-service.js";
import {
  archiveSessionAfterShutdown,
  permanentlyDeleteSessions,
} from "../../../modules/agent-runtime/session-lifecycle-service.js";
import { isUnconfirmedStop, readControl, readJson, runtimeError, validationError, withAuthoritativeSessionPayload, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();
routes.post("/sessions", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = createSessionRequestSchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const session = await createRootSession(parsed.data);
    const payload = await withAuthoritativeSessionPayload(session.id, await runtimeSessionControl.uiSnapshotAuthoritative(session.id));
    return c.json(payload, 201);
  } catch (error) {
    if (error instanceof RootSessionUnprocessableError)
      return c.json({ error: error.message }, 422);
    if (error instanceof GitWorkspaceError) {
      return c.json(
        { error: error.message, code: "GIT_WORKSPACE_ERROR" },
        error.status as 400 | 404 | 409 | 500 | 503,
      );
    }
    return runtimeError(c, error);
  }
});

runtimeRoute(routes, "GET", "/sessions/:sessionId/side-chat", async (c) => {
  return c.json(await readSideChat(c.req.param("sessionId")));
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/side-chat", sideChatRequestSchema, async (c, data) => {
  const result = await openSideChat(c.req.param("sessionId"), data);
  return c.json(result, result.reused ? 200 : 201);
});






routes.delete("/sessions/:sessionId/side-chat", async (c) => {
  const parentSessionId = c.req.param("sessionId");
  try {
    
    const deletedSessionIds = await withSessionWorkspaceLock(parentSessionId, async () => {
      const removed: string[] = [];
      for (const id of await listSideChatSessionIds(parentSessionId)) {
        const summary = await runtimeSessionControl.sessionSummaryAuthoritative(id);
        if (summary.sessionMetadata?.archivedAt) removed.push(id);
        else removed.push(...(await archiveSessionAfterShutdown(id)).archivedSessionIds);
      }
      if (removed.length) await permanentlyDeleteSessions(removed, parentSessionId);
      return removed;
    });
    return c.json({ ok: true, deletedSessionIds });
  } catch (error) {
    return runtimeError(c, error);
  }
});

const compactContextSchema = z.object({
  
  model: z.string().trim().min(1).max(256).optional(),
});

runtimeRoute(routes, "POST", "/sessions/:id/context/compact", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = compactContextSchema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error);
  return c.json(
    startManualContextCompaction(c.req.param("id"), parsed.data.model),
    202,
  );
});

const closeoutDecisionSchema = z
  .object({
    stepId: z.string().trim().min(1).max(120),
    targetSessionId: z.string().trim().min(1).max(200).optional(),
  })
  .strict();


runtimeRoute(routes, "POST", "/sessions/:sessionId/closeouts/:runId/decision", async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const parsed = closeoutDecisionSchema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error);
  const report = recordCloseoutDecision(
    c.req.param("sessionId"),
    c.req.param("runId"),
    parsed.data,
  );
  if (!report)
    return c.json(
      {
        error: {
          code: "CLOSEOUT_NOT_FOUND",
          message: "No closeout step matches this run.",
        },
      },
      404,
    );
  return c.json({ ok: true, report });
});
routes.get("/sessions", async (c) => {
  const parsed = listSessionsQuerySchema.safeParse(
    Object.fromEntries(new URL(c.req.url).searchParams),
  );
  if (!parsed.success) return validationError(c, parsed.error);
  const { limit, offset, status, includeChildren, ...filter } = parsed.data;
  const startedAt = performance.now();
  {
    try {
      const all = (await runtimeSessionControl.listSessionProjection())
        .map((item) => projectSessionState(item as never))
        .filter(
          (session) =>
            !session.sessionMetadata?.archivedAt &&
            !session.sessionMetadata?.deletedAt &&
            !session.sessionMetadata?.forkPreparing &&
            (includeChildren || !session.parentSessionId),
        )
        .filter(
          (session) =>
            !filter.projectId || session.projectId === filter.projectId,
        )
        .filter((session) => !filter.nodeId || session.nodeId === filter.nodeId)
        .filter((session) =>
          filter.pinned === undefined ||
          (session.sessionMetadata?.pinned === true) === filter.pinned,
        )
        .filter((session) =>
          !filter.flowRole || flowRoleOf(session.sessionMetadata) === filter.flowRole,
        )
        .filter((session) => !status || session.status === status)
        
        .sort(compareSessions);
      const countByStatus = Object.fromEntries(
        all.reduce(
          (counts, session) =>
            counts.set(session.status, (counts.get(session.status) ?? 0) + 1),
          new Map<string, number>(),
        ),
      );
      logger.info(
        {
          event: "sessions.list",
          durationMs: Math.round(performance.now() - startedAt),
          totalCount: all.length,
          returned: Math.min(limit, Math.max(0, all.length - offset)),
          includeChildren: Boolean(includeChildren),
          projectScoped: Boolean(filter.projectId),
        },
        "Session list served",
      );
      return c.json({
        items: all.slice(offset, offset + limit).map(projectSessionSummary),
        totalCount: all.length,
        countByStatus,
      });
    } catch (error) {
      logger.warn(
        {
          event: "sessions.list_failed",
          durationMs: Math.round(performance.now() - startedAt),
          includeChildren: Boolean(includeChildren),
          error,
        },
        "Session list failed",
      );
      return runtimeError(c, error);
    }
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/summary", async (c) => {
  const sessionId = c.req.param("sessionId");
  const raw = await runtimeSessionControl.sessionSummaryAuthoritative(sessionId);
  const session = projectSessionSummary(projectSessionState(raw));
  return c.json({ session });
});
routes.get("/sessions/:sessionId", async (c) => {
  const sessionId = c.req.param("sessionId");
  try {
    const payload = await withAuthoritativeSessionPayload(sessionId, await runtimeSessionControl.uiSnapshotAuthoritative(sessionId));
    return c.json(payload);
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/cancel", async (c) => {
  const id = c.req.param("sessionId");
  if (!id) throw new AgentValidationError("Session id is required.");
  const parentId = agentRuntimeStore.getSession(id).parentSessionId;
  const control = await readControl(c);




  const scope: SessionStopScope | undefined = control.includeAgents
    ? { includeSideChats: true }
    : undefined;



  const rootWasActive = (() => {
    const row = agentRuntimeStore.tryGetSession(id);
    return row
      ? Boolean(row.activeRunId) ||
          ["running", "queued", "stopping", "waiting_permission", "waiting_input"].includes(row.status)
      : true;
  })();
  const targetsAtStop = sessionStopTargets(agentRuntimeStore.listSessionTree(id), id, scope);
  const stopShutdown = async () => {
    await Promise.all(
      targetsAtStop.map((session) => {
        const isRoot = session.id === id && !session.parentSessionId;
        if (isRoot && scope && !rootWasActive) return;
        return runtimeSessionControl.stopSessionAuthoritative(
          session.id,
          "interrupted",
          "User requested session stop.",
          session.activeRunId,
        );
      }),
    );
    for (const session of targetsAtStop)
      invalidateSessionEnvironment(session.id);
    if (parentId) invalidateSessionEnvironment(parentId);
  };
  try {

    const stoppedEngineRuns = await stopSessionEngineRuns({
      sessionIds: targetsAtStop.map((session) => session.id),
      reason: "User requested session stop.",
      ...(control.runId
        ? { expected: { sessionId: id, runId: control.runId } }
        : {}),
    });
    if (stoppedEngineRuns.length) {
      await stopShutdown();
    } else {
      await runCoordinator.interrupt(
        id,
        "User requested session stop.",
        stopShutdown,
        control.runId,
        scope,
      );
    }
  } catch (error) {

    if (!isUnconfirmedStop(error)) throw error;
    logger.warn(
      { sessionId: id, error: error instanceof Error ? error.message : String(error) },
      "Stop confirmed in the background",
    );
    await stopShutdown().catch((shutdownError) => {
      logger.warn(
        {
          sessionId: id,
          error:
            shutdownError instanceof Error
              ? shutdownError.message
              : String(shutdownError),
        },
        "Deferred stop projection will be applied by the runtime",
      );
    });
  }
  return c.json(
    projectSessionState(
      (await runtimeSessionControl.uiSnapshotAuthoritative(id)).session,
    ),
  );
});






runtimeRoute(routes, "POST", "/sessions/:sessionId/repair", async (c) => {
  const body: unknown = await c.req.json().catch(() => ({}));
  const dryRun = (body as { dryRun?: unknown } | null)?.dryRun !== false;
  return c.json(await runtimeSessionControl.sessionRepair(c.req.param("sessionId"), dryRun));
});
routes.patch("/sessions/:sessionId/title", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z.object({ title: z.string().trim().min(1).max(200) }).strict().safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const id = c.req.param("sessionId");
    await agentRuntimeStore.hydrateSessionSummary(id, true);
    const current = agentRuntimeStore.getSession(id);
    
    agentRuntimeStore.updateSession(id, {
      title: parsed.data.title,
      sessionMetadata: { ...current.sessionMetadata, titleSource: "user", titleSummarized: true },
    });
    await agentRuntimeStore.flushSession(id);
    const session = await runtimeSessionControl.sessionSummaryAuthoritative(id);
    return c.json({ session: projectSessionSummary(projectSessionState(session as never)) });
  } catch (error) { return runtimeError(c, error); }
});
routes.patch("/sessions/:sessionId/pin", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z
    .object({ pinned: z.boolean() })
    .strict()
    .safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const id = c.req.param("sessionId");
    {
      const patched = (await runtimeSessionControl.sessionPatch(
        id,
        `session-pin:${id}:${parsed.data.pinned}`,
        { sessionMetadata: { pinned: parsed.data.pinned } },
      )) as AgentSession;
      await agentRuntimeStore.hydrateSessionSummary(id, true);
      return c.json({
        session: projectSessionSummary(projectSessionState(patched as never)),
      });
    }
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.patch("/sessions/:sessionId/mode", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = z
    .object({ mode: z.enum(["chat", "goal", "super"]) })
    .strict()
    .safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const id = c.req.param("sessionId");
    const localSession = agentRuntimeStore.tryGetSession(id);
    const session = localSession
      ? projectSessionState(localSession)
      : projectSessionState((await runtimeSessionControl.uiSnapshotAuthoritative(id)).session as never);
    if (
      session.parentSessionId ||
      !["synax", "goal"].includes(session.profileId)
    )
      return c.json(
        { error: "Modes are only available on primary native Synax sessions." },
        400,
      );
    const mode = parsed.data.mode;
    const previousMode = workflowMode(session);
    if (
      session.sessionMetadata?.runtimeControl ||
      session.activeRunId ||
      ["queued", "running", "waiting_input", "waiting_permission"].includes(
        session.status,
      )
    ) {
      
      const patched = await deferSessionMode(
        id,
        mode === previousMode ? null : mode,
      );
      return c.json({ session: patched, deferred: mode !== previousMode });
    }
    return c.json({ session: await applySessionMode(id, mode), deferred: false });
  } catch (error) {
    return runtimeError(c, error);
  }
});

const goalActionSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("pause") }).strict(),
  z.object({ action: z.literal("resume") }).strict(),
  z.object({
    action: z.literal("edit"),
    objective: z.string().trim().min(1).max(16_000).optional(),
    doneWhen: z.string().max(16_000).nullable().optional(),
    maxRounds: z.number().int().min(1).max(MAX_ROUNDS_LIMIT).optional(),
  }).strict(),
]);


runtimeBodyRoute(routes, "PATCH", "/sessions/:sessionId/goal", goalActionSchema, async (c, data) => {
  const id = c.req.param("sessionId");
  await agentRuntimeStore.hydrateSession(id, true);
  const session = agentRuntimeStore.getSession(id);
  const goal = goalAfterUserAction(session, data);
  await runtimeSessionControl.sessionPatch(id, `session-goal:${id}:${data.action}:${randomUUID()}`, {
    sessionMetadata: { goal },
  });
  await agentRuntimeStore.hydrateSession(id, true);
  const current = agentRuntimeStore.getSession(id);
  const idle = !current.activeRunId && !current.sessionMetadata?.runtimeControl &&
    ["completed", "paused", "interrupted", "blocked"].includes(current.status);

  if (data.action === "resume" && goal.status === "active" && idle)
    await runCoordinator.submitAsync(id, {}, `goal-resume:${id}:${randomUUID()}`, "continue", { origin: "user" });
  return c.json({ goal, session: projectSessionState(agentRuntimeStore.getSession(id)) });
});






runtimeRoute(routes, "DELETE", "/sessions/:sessionId/goal", async (c) => {
  const id = c.req.param("sessionId");
  await agentRuntimeStore.hydrateSession(id, true);
  clearGoalForSession(agentRuntimeStore.getSession(id));
  await runtimeSessionControl.sessionPatch(id, `session-goal:${id}:delete:${randomUUID()}`, {
    sessionMetadata: { goal: null },
  });
  await agentRuntimeStore.hydrateSession(id, true);
  return c.json({ goal: null, session: projectSessionState(agentRuntimeStore.getSession(id)) });
});

export const sessionsRoutes = routes;
