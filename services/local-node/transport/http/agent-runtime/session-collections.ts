import { Hono } from "hono";
import * as z from "zod/v4";
import { dismissSessionAutoResume, sessionAutoResumeSnapshot } from "../../../modules/agent-runtime/auto-resume/index.js";
import { projectSessionState, projectSessionSummary } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import { sessionSearchService } from "../../../modules/agent-runtime/session-query/search-service.js";
import { archiveInactiveSessionsRoute, listInactiveArchiveCandidatesRoute } from "./archives.js";
import { runtimeError, validationError } from "./shared.js";

const routes = new Hono();











routes.get("/sessions/search", async (c) => {
  const parsed = z
    .object({
      projectId: z.string().min(1).max(128),
      q: z.string().trim().min(1).max(256),
      limit: z.coerce.number().int().min(1).max(100).default(50),
      offset: z.coerce.number().int().min(0).default(0),
    })
    .safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    const { projectId, q, limit, offset } = parsed.data;
    
    const result = await sessionSearchService.search({
      projectId,
      query: q,
      limit,
      offset,
    });
    return c.json({
      items: result.items.map((item) => ({
        session: projectSessionSummary(item.session),
        snippet: item.snippet,
        kind: item.kind,
        messageId: item.messageId,
        role: item.role,
        createdAt: item.createdAt,
        matchCount: item.matchCount,
      })),
      hasMore: result.hasMore,
      terms: result.terms,
      indexing: result.indexing,
    });
  } catch (error) {
    return runtimeError(c, error);
  }
});



routes.get("/sessions/badges", async (c) => {
  const projectIds = (c.req.query("projectIds") ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean)
    .slice(0, 50);
  if (projectIds.length === 0) return c.json({ items: [] });
  try {
    {
      const selected = new Set(projectIds);
      return c.json({
        items: (await runtimeSessionControl.listSessionBadges())
          .map((item) => projectSessionState(item))
          .filter(
            (session) =>
              selected.has(session.projectId) &&
              !session.parentSessionId &&
              !session.sessionMetadata?.archivedAt &&
              !session.sessionMetadata?.deletedAt && !session.sessionMetadata?.forkPreparing,
          )
          .map((session) => ({
            id: session.id,
            projectId: session.projectId,
            status: session.status,
            updatedAt: session.updatedAt,
          })),
      });
    }
  } catch (error) {
    return runtimeError(c, error);
  }
});






routes.get("/sessions/auto-resume", (c) => {
  c.header("Cache-Control", "no-store");
  return c.json(sessionAutoResumeSnapshot());
});


routes.delete("/sessions/auto-resume/:sessionId", (c) => {
  dismissSessionAutoResume(c.req.param("sessionId"));
  return c.json({ ok: true });
});

routes.get(
  "/sessions/archive-candidates",
  listInactiveArchiveCandidatesRoute,
);
routes.post(
  "/sessions/archive-inactive",
  archiveInactiveSessionsRoute,
);
routes.post(
  "/sessions/clear-inactive",
  archiveInactiveSessionsRoute,
);

export const sessionCollectionsRoutes = routes;
