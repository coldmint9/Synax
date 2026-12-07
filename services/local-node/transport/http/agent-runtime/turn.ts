import { Hono } from "hono";
import * as z from "zod/v4";
import { assertLlmProviderConfigured } from "../../../infrastructure/llm-runtime/provider-check.js";
import { resolveSessionBackend, validateBackendTurnInput } from "../../../modules/agent-runtime/backends/backend-binding.js";
import { agentSessionRuntime, enqueueInputRequestSchema, streamTurnRequestSchema } from "../../../modules/agent-runtime/index.js";
import { guideActiveRun } from "../../../modules/agent-runtime/run-guidance.js";
import { inputQueueRuntime } from "../../../modules/agent-runtime/input-queue-runtime.js";
import { validateInputMedia } from "../../../modules/agent-runtime/media-capabilities.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { assertSessionEngineTurn } from "../../../modules/agent-runtime/session-engine-route.js";
import { settleRejectedFirstTurn } from "../../../modules/agent-runtime/session-lifecycle-service.js";
import { readJson, runtimeError, validationError, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();

const submitRunSchema = streamTurnRequestSchema.extend({
  requestId: z.string().trim().min(1).max(128),
  mode: z.enum(["turn", "continue"]).default("turn"),
});
function requireSessionBackendConfig(sessionId: string): void {
  const session = agentSessionRuntime.get(sessionId);
  validateBackendTurnInput(resolveSessionBackend(sessionId).id);
  assertLlmProviderConfigured(session.projectId);
}


routes.post("/sessions/:sessionId/runs", async (c) => {
  const body = await readJson(c);
  if (!body.ok) return c.json({ error: body.error }, 400);
  const parsed = submitRunSchema.safeParse(body.data);
  if (!parsed.success) return validationError(c, parsed.error);
  const sessionId = c.req.param("sessionId");
  try {
    requireSessionBackendConfig(sessionId);
    const { requestId, mode, ...input } = parsed.data;
    await validateInputMedia(sessionId, input);
    await assertSessionEngineTurn(sessionId, input, { mode });
    return c.json(
      await runCoordinator.submitAsync(sessionId, input, requestId, mode, {
        origin: "user",
      }),
      202,
    );
  } catch (error) {
    await settleRejectedFirstTurn(sessionId, error);
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/input-queue", async (c) => {
  const queue = await inputQueueRuntime.snapshot(c.req.param("sessionId"));
  return c.json({
    items: queue.items,
    forceInjectItemId: queue.forceInjectItemId,
    projectionRevision: queue.revision,
  });
});
const composerInputSchema = enqueueInputRequestSchema.extend({
  requestId: z.uuid().optional(),
  steerRunId: z.string().min(1).max(256).optional(),
});
runtimeBodyRoute(routes, "POST", "/sessions/:sessionId/input-queue", composerInputSchema, async (c, data) => {
  const sessionId = c.req.param("sessionId");
  const { requestId, steerRunId, ...input } = data;
  if (steerRunId && requestId && await guideActiveRun(sessionId, steerRunId, requestId, input)) {
    return c.json({ guided: true });
  }
  await validateInputMedia(sessionId, input);
  const queue = await inputQueueRuntime.enqueueState(sessionId, input, requestId);
  void runCoordinator.dispatchChangedQueue(sessionId);
  return c.json({
    items: queue.items,
    forceInjectItemId: queue.forceInjectItemId,
    projectionRevision: queue.revision,
  });
});
routes.patch(
  "/sessions/:sessionId/input-queue/:itemId/order",
  async (c) => {
    const body = await readJson(c);
    if (!body.ok) return c.json({ error: body.error }, 400);
    const payload = (body.data ?? {}) as {
      direction?: unknown;
      toIndex?: unknown;
    };
    if (payload.direction === undefined && payload.toIndex === undefined)
      return c.json({ error: "Provide direction (up/down) or toIndex." }, 400);
    if (payload.direction !== undefined && payload.toIndex !== undefined)
      return c.json(
        { error: "Provide either direction or toIndex, not both." },
        400,
      );
    if (
      payload.direction !== undefined &&
      payload.direction !== "up" &&
      payload.direction !== "down"
    )
      return c.json({ error: "Direction must be up or down." }, 400);
    if (
      payload.toIndex !== undefined &&
      (typeof payload.toIndex !== "number" ||
        !Number.isInteger(payload.toIndex))
    )
      return c.json({ error: "toIndex must be an integer." }, 400);
    try {
      return c.json({
        items: await inputQueueRuntime.move(
          c.req.param("sessionId"),
          c.req.param("itemId"),
          payload.direction !== undefined
            ? { direction: payload.direction }
            : { toIndex: payload.toIndex as number },
        ),
      });
    } catch (error) {
      return runtimeError(c, error);
    }
  },
);
runtimeRoute(routes, "DELETE", "/sessions/:sessionId/input-queue/:itemId", async (c) => {
  return c.json({
    items: await inputQueueRuntime.remove(
      c.req.param("sessionId"),
      c.req.param("itemId"),
    ),
  });
});
runtimeRoute(routes, "POST", "/sessions/:sessionId/input-queue/:itemId/force", async (c) => {
  const sessionId = c.req.param("sessionId");
  await runCoordinator.forceQueuedInput(sessionId, c.req.param("itemId"));
  const queue = await inputQueueRuntime.snapshot(sessionId);
  return c.json({
    items: queue.items,
    forceInjectItemId: queue.forceInjectItemId,
    projectionRevision: queue.revision,
  });
});

export const turnRoutes = routes;
