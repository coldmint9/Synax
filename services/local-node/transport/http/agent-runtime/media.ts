import { Hono } from "hono";
import { createConversationGitRoutes } from "../conversation-git.js";
import { createRemotePrRoutes } from "../remote-pr.js";
import { getGlobalConfigForRuntime } from "../../../infrastructure/runtime/config/config-store.js";
import { agentSessionRuntime } from "../../../modules/agent-runtime/index.js";
import { discoverOpenRouterModels, findMediaModel, mediaModels } from "../../../modules/media/catalog.js";
import { cancelJob, createMediaJob, getMediaJob, listMediaJobs } from "../../../modules/media/jobs.js";
import { mediaJobInputSchema } from "../../../modules/media/schema.js";
import { validationError, runtimeRoute } from "./shared.js";

const routes = new Hono();

runtimeRoute(routes, "GET", "/media/models/discover", async (c) => {
  const providerId = c.req.query("providerId") ?? "custom-api:openrouter";
  const config = getGlobalConfigForRuntime();
  const connection = config.providerConnections[providerId];
  if (!connection?.apiKey)
    return c.json({ error: "Provider API key is not configured." }, 422);
  if (providerId !== "custom-api:openrouter") return c.json({ models: [] });
  const baseUrl = connection.baseUrl ?? "https://openrouter.ai/api/v1";
  return c.json({
    models: await discoverOpenRouterModels(baseUrl, connection.apiKey),
  });
});
runtimeRoute(routes, "GET", "/media/models", (c) => {
  return c.json({ models: mediaModels(getGlobalConfigForRuntime()) });
});
routes.route('/sessions/:sessionId/git-tasks', createConversationGitRoutes());
routes.route('/sessions/:sessionId/git-pr', createRemotePrRoutes());

runtimeRoute(routes, "POST", "/sessions/:sessionId/media-jobs", async (c) => {
  const session = agentSessionRuntime.get(c.req.param("sessionId"));
  const body = await c.req.json();
  const parsed = mediaJobInputSchema.safeParse(body);
  if (!parsed.success) return validationError(c, parsed.error);
  findMediaModel(
    getGlobalConfigForRuntime(),
    parsed.data.providerId,
    parsed.data.modelId,
  );
  const job = await createMediaJob(session.id, session.projectId, parsed.data);
  return c.json({ job }, 202);
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/media-jobs", (c) => {
  agentSessionRuntime.get(c.req.param("sessionId"));
  return c.json({ jobs: listMediaJobs(c.req.param("sessionId")) });
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/media-jobs/:jobId", (c) => {
  agentSessionRuntime.get(c.req.param("sessionId"));
  const job = getMediaJob(c.req.param("jobId"));
  if (!job || job.sessionId !== c.req.param("sessionId"))
    return c.json({ error: "Media job not found." }, 404);
  return c.json({ job });
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/media-jobs/:jobId/cancel", async (c) => {
  agentSessionRuntime.get(c.req.param("sessionId"));
  const job = getMediaJob(c.req.param("jobId"));
  if (!job || job.sessionId !== c.req.param("sessionId"))
    return c.json({ error: "Media job not found." }, 404);
  return c.json({ job: await cancelJob(job.id) });
});

export const mediaRoutes = routes;
