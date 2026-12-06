import { Hono } from "hono";
import * as z from "zod/v4";
import { BACKENDS } from "../../../modules/agent-runtime/backends/backend-contracts.js";
import type { ToolCallRecord } from "../../../modules/agent-runtime/contracts.js";
import { agentContextBuilder, agentSessionRuntime, buildContextRequestSchema, profileService, resolveSessionCapabilities, resolveSessionInvocationUsageFromRecords } from "../../../modules/agent-runtime/index.js";
import { RUNTIME_PROTOCOL_SCHEMA, RUNTIME_PROTOCOL_VERSION } from "../../../modules/agent-runtime/runtime-protocol.js";
import { resolveSessionConfiguredContextLimit } from "../../../modules/agent-runtime/session-context-limit.js";
import { projectSessionState } from "../../../modules/agent-runtime/session-projection.js";
import { runtimeHistory } from "../../../modules/agent-runtime/sidecar/runtime-history.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import {
  globalAnalytics,
  projectAnalytics,
  refreshSessionContextLimit,
} from "../../../modules/agent-runtime/analytics-service.js";
import { listTurnReferenceOptions } from "../../../modules/agent-runtime/turn-references.js";
import { runtimeError, validationError, runtimeRoute, runtimeBodyRoute } from "./shared.js";

const routes = new Hono();

routes.get("/protocol", (c) =>
  c.json({
    protocol: RUNTIME_PROTOCOL_VERSION,
    schema: RUNTIME_PROTOCOL_SCHEMA,
    transports: ["http-json", "sse", "jsonl-rpc"],
    operations: [
      "assets.upload",
      "assets.get",
      "assets.delete",
      "sessions.inputCapabilities",
      "backends.list",
      "projects.list",
      "sessions.list",
      "sessions.get",
      "sessions.create",
      "runs.submit",
      "runs.watch",
      "permissions.reply",
      "interactions.reply",
      "sessions.cancel",
    ],
  }),
);




runtimeRoute(routes, "GET", "/storage-upgrade", async (c) => {
  return c.json({ upgrade: await runtimeSessionControl.storageUpgradeStatus() });
});
routes.get("/backends", (c) =>
  c.json({ protocol: RUNTIME_PROTOCOL_VERSION, items: BACKENDS }),
);
routes.get("/projects/:projectId/references", async (c) => {
  const parsed = z
    .object({
      kind: z.enum(["skill", "mcp", "file", "subagent"]),
      q: z.string().max(256).default(""),
      sessionId: z.string().optional(),
    })
    .safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!parsed.success) return validationError(c, parsed.error);
  try {
    return c.json({
      items: await listTurnReferenceOptions(
        c.req.param("projectId"),
        parsed.data.kind,
        parsed.data.q,
        parsed.data.sessionId,
      ),
    });
  } catch (error) {
    return runtimeError(c, error);
  }
});
routes.get("/profiles", (c) =>
  c.json({ items: profileService.list() }),
);
runtimeBodyRoute(routes, "POST", "/contexts/:projectId", buildContextRequestSchema, async (c, data) => {
  return c.json(
    agentContextBuilder.build(c.req.param("projectId"), data),
    201,
  );
});







routes.get("/analytics", async (c) => {
  const projectId = (c.req.query("projectId") ?? "").trim();
  if (projectId.length > 128)
    return c.json({ error: "projectId must be at most 128 characters." }, 400);
  try {
    return c.json(
      projectId
        ? await projectAnalytics(projectId)
        : await globalAnalytics(),
    );
  } catch (error) {
    return runtimeError(c, error);
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/stats", async (c) => {
  const sessionId = c.req.param("sessionId");
  {
    const session = projectSessionState(
      (await runtimeSessionControl.uiSnapshotAuthoritative(sessionId))
        .session as never,
    );
    const configuredContextLimit =
      await resolveSessionConfiguredContextLimit(session);


    if (
      typeof configuredContextLimit === "number" &&
      configuredContextLimit > 0 &&
      session.sessionMetadata?.contextLimit !== configuredContextLimit
    )
      await refreshSessionContextLimit(session);
    return c.json(
      await runtimeHistory.sessionStatsAuthoritative(
        sessionId,
        configuredContextLimit,
      ),
    );
  }
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/capabilities", (c) => {
  const sessionId = c.req.param("sessionId");
  agentSessionRuntime.get(sessionId);
  return c.json(resolveSessionCapabilities(sessionId));
});
runtimeRoute(routes, "GET", "/sessions/:sessionId/invocation-usage", async (c) => {
  {
    const sessionId = c.req.param("sessionId");
    const [snapshot, calls] = await Promise.all([
      runtimeSessionControl.uiSnapshotAuthoritative(sessionId),
      runtimeHistory.listHistoryObjects(sessionId, "list_tool_calls"),
    ]);
    return c.json(
      resolveSessionInvocationUsageFromRecords(
        snapshot.session.projectId,
        calls as ToolCallRecord[],
      ),
    );
  }
});

export const adminRoutes = routes;
