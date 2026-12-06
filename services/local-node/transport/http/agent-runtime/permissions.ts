import { Hono } from "hono";
import { retireExpiredPermission } from "../../../modules/agent-runtime/permission-timeout-sweeper.js";
import { logger } from "../../../infrastructure/runtime/logger.js";
import { resolveSessionBackend, validateBackendTurnInput } from "../../../modules/agent-runtime/backends/backend-binding.js";
import type { AgentSession, PermissionDecision } from "../../../modules/agent-runtime/contracts.js";
import { interactionReplySchema } from "../../../modules/agent-runtime/control-contracts.js";
import { agentRuntimeStore, applySessionPermissionUpdateAuthoritative, permissionReplyRequestSchema, pushLiveSessionPolicy, readSessionPermissionConfig, settleApprovalsForUnrestricted, updateSessionPermissionRequestSchema } from "../../../modules/agent-runtime/index.js";
import { replyAndContinueInteraction } from "../../../modules/agent-runtime/interaction-reply.js";
import { grantProjectTool } from "../../../modules/agent-runtime/project-tool-grants.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { answerEngineInteraction, answerEnginePermission } from "../../../modules/agent-runtime/session-engine-answers.js";
import { AgentRuntimeError } from "../../../modules/agent-runtime/runtime-errors.js";
import { projectSessionState } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { readJson, runtimeError, validationError, withAuthoritativeSessionPayload, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();

runtimeRoute(routes, "GET", "/sessions/:sessionId/permissions", async (c) => {
  return c.json({ items: await runtimeHistory.listHistoryObjects(c.req.param('sessionId'), 'list_permissions') });
});
routes.patch("/sessions/:sessionId/permissions", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = updateSessionPermissionRequestSchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  const sessionId = c.req.param("sessionId");
  try {
    const session = projectSessionState(
      (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId)).session as never,
    );
    if (runCoordinator.isStopping(sessionId) || session.sessionMetadata?.runtimeControl)
      return c.json(
        { error: "Wait for execution shutdown before changing permissions." },
        409,
      );
    validateBackendTurnInput(resolveSessionBackend(sessionId).id, parsed.data);
    const updated = await applySessionPermissionUpdateAuthoritative(
      sessionId,
      parsed.data,
    );
    
    
    await pushLiveSessionPolicy(sessionId);
    
    if (
      readSessionPermissionConfig(updated.sessionMetadata).permissionTier ===
      "unrestricted"
    ) {
      await settleApprovalsForUnrestricted(sessionId);
    }
    return c.json(
      await withAuthoritativeSessionPayload(
        updated.id,
        await runtimeSessionControl.uiSnapshotAuthoritative(updated.id),
      ),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.post(
  "/sessions/:sessionId/permissions/:permissionId/reply",
  async (c) => {
    const body = await readJson(c);
    if (!body.ok) return c.json({ error: body.error }, 400);
    const parsed = permissionReplyRequestSchema.safeParse(body.data);
    if (!parsed.success) return validationError(c, parsed.error);
    const sessionId = c.req.param("sessionId");
    try {
      const engineAnswer = await answerEnginePermission({
        sessionId,
        permissionId: c.req.param("permissionId"),
        reply: parsed.data.reply,
        ...(parsed.data.message ? { message: parsed.data.message } : {}),
      });
      if (engineAnswer) return c.json(engineAnswer);
      const session = projectSessionState(
        (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId))
          .session as never,
      );
      const previous = (await runtimeHistory.listHistoryObjects(sessionId, 'list_permissions')).find(
        (item) =>
          item &&
          typeof item === "object" &&
          (
            item as {
              id?: unknown;
            }
          ).id === c.req.param("permissionId"),
      ) as PermissionDecision | undefined;
      if (previous?.resolvedAt) {
        return previous.userReply === parsed.data.reply
          ? c.json(previous)
          : c.json(
              {
                error: "Permission was already resolved differently.",
                code: "PERMISSION_CONFLICT",
              },
              409,
            );
      }
      if (runCoordinator.isStopping(sessionId))
        return c.json({ error: "Execution is stopping." }, 409);
      validateBackendTurnInput(resolveSessionBackend(sessionId).id);
      if (previous?.runId && session.activeRunId !== previous.runId) {
        
        await retireExpiredPermission(sessionId, previous.id);
        return c.json(
          {
            error: "This permission no longer belongs to the active execution.",
            code: "PERMISSION_EXPIRED",
          },
          409,
        );
      }
      let decision: PermissionDecision;
      {
        const nextState = await runtimeSessionControl.controlCommand({
          sessionId,
          requestId: `permission-reply:${c.req.param("permissionId")}:${parsed.data.reply}`,
          operation: "permission_reply",
          payload: {
            id: c.req.param("permissionId"),
            reply: parsed.data.reply,
            message: parsed.data.message,
          },
        });
        const updated = (nextState as { entity?: unknown }).entity;
        if (!updated || typeof updated !== "object")
          throw new AgentRuntimeError(
            "Permission response was not persisted.",
            "STORAGE_UNAVAILABLE",
            503,
          );
        decision = updated as PermissionDecision;
      }
      if (parsed.data.reply === "always" && typeof decision.metadata?.toolId === "string")
        grantProjectTool(sessionId, decision.metadata.toolId, decision.id, decision.patterns);
      logger.info(
        {
          sessionId,
          permissionId: decision.id,
          reply: parsed.data.reply,
          action: decision.action,
          resumeToken: decision.resumeToken,
        },
        "[agent-runtime] permission reply received",
      );
      let authoritativeSession: AgentSession | undefined;
      {
        authoritativeSession = projectSessionState(
          (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId))
            .session as never,
        );
      }
      return c.json(
        authoritativeSession
          ? { decision, session: authoritativeSession }
          : decision,
      );
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);

runtimeRoute(routes, "GET", "/sessions/:sessionId/interactions", async (c) => {
  return c.json({ interactions: await runtimeHistory.listHistoryObjects(c.req.param('sessionId'), 'list_interactions') });
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/interactions/:interactionId/reply", interactionReplySchema, async (c, data) => {
  const sessionId = c.req.param("sessionId");
  const engineInteraction = await answerEngineInteraction({
    sessionId,
    interactionId: c.req.param("interactionId"),
    reply: data,
  });
  if (engineInteraction) return c.json({ interaction: engineInteraction });
  if (
    runCoordinator.isStopping(sessionId) || agentRuntimeStore.getSession(sessionId).sessionMetadata?.runtimeControl
  )
    return c.json(
      { error: "Execution is stopping or requires recovery." },
      409,
    );
  const id = c.req.param("interactionId");
  validateBackendTurnInput(resolveSessionBackend(sessionId).id);
  const interaction = await replyAndContinueInteraction(sessionId, id, data);
  return c.json({ interaction });
});

export const permissionsRoutes = routes;
