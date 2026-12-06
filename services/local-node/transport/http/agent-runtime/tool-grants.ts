import { Hono } from "hono";
import { businessStore } from "../../../infrastructure/persistence/business-store.js";
import { listProjectToolGrants, revokeProjectToolGrant } from "../../../modules/agent-runtime/project-tool-grants.js";
import { runtimeRoute } from "./shared.js";

const routes = new Hono();

runtimeRoute(routes, "GET", "/projects/:projectId/tool-grants", async (c) => {
  await businessStore.refresh(["tool-grants"]);
  return c.json({ items: listProjectToolGrants(c.req.param("projectId")) });
});
runtimeRoute(routes, "DELETE", "/projects/:projectId/tool-grants/:toolId", (c) => {
  const removed = revokeProjectToolGrant(
    c.req.param("projectId"),
    c.req.param("toolId"),
  );
  return removed
    ? c.json({ revoked: true })
    : c.json({ error: "Tool grant not found." }, 404);
});

export const toolGrantsRoutes = routes;
