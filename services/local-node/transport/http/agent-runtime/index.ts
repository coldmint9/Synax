import { isRuntimeSessionId, projectionBackoff } from "../session-projection-backoff.js";
import { Hono } from "hono";
import { matchedRoutes } from "hono/route";
import { createToolExecuteRoutes } from "../../../modules/agent-runtime/tool-execute-route.js";
import { agentRuntimeStore } from "../../../modules/agent-runtime/index.js";
import { AgentNotFoundError, AgentProjectionUnavailableError } from "../../../modules/agent-runtime/runtime-errors.js";
import { projectSessionState } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { RuntimeSidecarError } from "../../../modules/agent-runtime/sidecar/sidecar-client.js";
import { ensureSessionRecovered } from "../../../modules/agent-runtime/session-recovery.js";
import { subagentTemplateRoutes } from "../subagent-templates.js";
import { adminRoutes } from "./admin.js";
import { archivesRoutes } from "./archives.js";
import { artifactsRoutes } from "./artifacts.js";
import { environmentRoutes } from "./environment.js";
import { gitRoutes } from "./git.js";
import { historyRoutes } from "./history.js";
import { inputRoutes } from "./input.js";
import { mediaRoutes } from "./media.js";
import { permissionsRoutes } from "./permissions.js";
import { sessionCollectionsRoutes } from "./session-collections.js";
import { sessionsRoutes } from "./sessions.js";
import { streamRoutes } from "./stream.js";
import { superRoutes } from "./super.js";
import { toolGrantsRoutes } from "./tool-grants.js";
import { turnRoutes } from "./turn.js";
import { runtimeError } from "./shared.js";

export const agentRuntimeRoutes = new Hono();
agentRuntimeRoutes.route("/subagent-templates", subagentTemplateRoutes);










const SESSION_COLLECTION_SEGMENTS = new Set([
  'search',
  'badges',
  'archive-inactive',
  'archive-candidates',
  'clear-inactive',
  'auto-resume',
  
  'background-tasks',
]);

async function missingSessionProjection(sessionId: string) {
  if (await runtimeSessionControl.sessionExistence(sessionId) === "deleted") {
    projectionBackoff.remember(sessionId);
    return new AgentNotFoundError(sessionId);
  }
  return new AgentProjectionUnavailableError(sessionId);
}

agentRuntimeRoutes.use('*', async (c, next) => {
  if (!matchedRoutes(c).some(route => route.method !== 'ALL')) return next();
  
  const segment = /\/sessions\/([^/]+)/.exec(c.req.path)?.[1];
  const id = segment && !SESSION_COLLECTION_SEGMENTS.has(segment)
    ? decodeURIComponent(segment) : undefined;
  try {
    
    const historyRead = (c.req.method === 'GET' || c.req.method === 'POST' && c.req.path.endsWith('/checkpoints')) && /\/(summary|history-window|history-timeline|checkpoints|snapshot|stream)$|\/messages\/[^/]+\/content$/.test(c.req.path);
    if (historyRead) { await next(); return; }
    
    if (c.req.method === 'POST' && c.req.path.endsWith('/delete-permanently')) { await next(); return; }
    
    if (c.req.method === 'POST' && c.req.path.endsWith('/repair')) { await next(); return; }
    if (id) {
      await ensureSessionRecovered(id);
      
      const metadataOnly =
        (c.req.method === 'PATCH' && /\/(title|pin|mode|permissions)$/.test(c.req.path)) ||
        (c.req.method === 'POST' && (c.req.path.endsWith('/fork') || c.req.path.endsWith('/input-queue')));
      const loadsWorkingSet =
        c.req.method !== 'GET' &&
        !metadataOnly &&
        !c.req.path.endsWith('/runtime-ticket');
      if (!loadsWorkingSet) await agentRuntimeStore.hydrateSessionSummary(id);
      if (loadsWorkingSet) {
        
        if (c.req.method === 'POST' && (c.req.path.endsWith('/runs') || /\/input-queue\/[^/]+\/force$/.test(c.req.path)))
          await agentRuntimeStore.hydrateExecutionSession(id);
        else await agentRuntimeStore.hydrateSession(id);
      }
      if (/\/(cancel|archive|delete-permanently)$/.test(c.req.path) || c.req.method === 'DELETE') await agentRuntimeStore.hydrateSessions();
    } else if (c.req.method !== 'GET' && /\/(sessions(?:\/(search|badges|archive-inactive|clear-inactive))?|session-archives(?:\/[^/]+(?:\/restore)?)?)$/.test(c.req.path) && !(c.req.method === 'POST' && /\/sessions$/.test(c.req.path))) {
      
      await agentRuntimeStore.hydrateSessions();
    }
    await next();
    if (id) await agentRuntimeStore.flushSession(id);
    else if (c.req.method !== 'GET') await agentRuntimeStore.flush();
  } catch (error) {
    if (id && error instanceof RuntimeSidecarError && error.code === "PROJECTION_MISSING") {
      return runtimeError(c, await missingSessionProjection(id));
    }
    return runtimeError(c, error);
  }
});


agentRuntimeRoutes.route("/", toolGrantsRoutes);
agentRuntimeRoutes.route("/", sessionCollectionsRoutes);



for (const route of ["/sessions/:sessionId", "/sessions/:sessionId/*"]) {
  agentRuntimeRoutes.use(route, async (c, next) => {
    if (!matchedRoutes(c).some(route => route.method !== "ALL")) return next();
    if (c.req.method === 'POST' && c.req.path.endsWith('/delete-permanently')) return next();
    
    if (c.req.method === 'POST' && c.req.path.endsWith('/repair')) return next();
    const id = c.req.param("sessionId");
    
    
    
    if (id && !SESSION_COLLECTION_SEGMENTS.has(id)) {
      {
        
        if (!isRuntimeSessionId(id) || projectionBackoff.blocked(id))
          return runtimeError(c, new AgentNotFoundError(id));
        try {
          const historyRead = (c.req.method === 'GET' || c.req.method === 'POST' && c.req.path.endsWith('/checkpoints')) && /\/(summary|history-window|history-timeline|checkpoints)$|\/messages\/[^/]+\/content$/.test(c.req.path);
          // Queue commands need the archive/delete fence, not a transcript snapshot.
          const queueCommand = /\/input-queue(?:\/|$)/.test(c.req.path);
          const projected = projectSessionState(
            (historyRead || queueCommand ? await runtimeSessionControl.sessionSummaryAuthoritative(id) :
              (await runtimeSessionControl.uiSnapshotAuthoritative(id)).session) as never,
          );
          if (
            projected.sessionMetadata?.archivedAt ||
            projected.sessionMetadata?.deletedAt
          )
            return runtimeError(c, new AgentNotFoundError(id));
        } catch (error) {
          
          if (
            error instanceof RuntimeSidecarError &&
            error.code === "PROJECTION_MISSING"
          ) {
            
            return runtimeError(c, await missingSessionProjection(id));
          }
          if (
            error instanceof RuntimeSidecarError &&
            (error.code === "PROJECTION_MIGRATION_REQUIRED" ||
              error.code === "PROJECTION_TOO_LARGE")
          )
            return runtimeError(
              c,
              new AgentProjectionUnavailableError(id, error.code),
            );
          return runtimeError(c, error);
        }
      }
    }
    await next();
  });
}

agentRuntimeRoutes.route("/", inputRoutes);
agentRuntimeRoutes.route("/", mediaRoutes);
agentRuntimeRoutes.route("/", adminRoutes);
agentRuntimeRoutes.route("/", gitRoutes);
agentRuntimeRoutes.route("/", environmentRoutes);
agentRuntimeRoutes.route("/", permissionsRoutes);
agentRuntimeRoutes.route("/", artifactsRoutes);
agentRuntimeRoutes.route("/", sessionsRoutes);
agentRuntimeRoutes.route("/", archivesRoutes);
agentRuntimeRoutes.route("/", historyRoutes);
agentRuntimeRoutes.route("/", turnRoutes);
agentRuntimeRoutes.route("/", streamRoutes);
agentRuntimeRoutes.route("/", superRoutes);


export const gatewayToolExecuteRoutes = createToolExecuteRoutes({
});
