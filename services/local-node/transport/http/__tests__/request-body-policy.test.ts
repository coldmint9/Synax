import { Hono } from "hono";
import { expect, it } from "vitest";
import { apiBodyLimit, usesRouteBodyLimit } from "../request-body-policy.js";

function app(maxSize: number) {
  const server = new Hono();
  server.use("/api/*", apiBodyLimit(maxSize));
  server.post("/api/echo", async (c) => c.json({ bytes: (await c.req.text()).length }));
  server.post("/api/agent-runtime/assets", async (c) => c.json({ bytes: (await c.req.text()).length }));
  return server;
}
const post = (server: Hono, route: string, size: number) =>
  server.request(route, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Content-Length": String(size) },
    body: "x".repeat(size),
  });

it("rejects oversized API bodies with 413 and accepts bodies within the cap", async () => {
  const server = app(1024);
  expect((await post(server, "/api/echo", 1024)).status).toBe(200);
  const rejected = await post(server, "/api/echo", 1025);
  expect(rejected.status).toBe(413);
  expect(await rejected.json()).toMatchObject({ code: "PAYLOAD_TOO_LARGE" });
});

it("leaves routes with their own larger limit to that limit", async () => {
  expect(usesRouteBodyLimit("/api/agent-runtime/assets")).toBe(true);
  expect(usesRouteBodyLimit("/api/agent-runtime/assets/")).toBe(true);
  expect(usesRouteBodyLimit("/api/agent-runtime/assets/asset_1")).toBe(false);
  expect(usesRouteBodyLimit("/api/agent-runtime/sessions")).toBe(false);
  expect((await post(app(1024), "/api/agent-runtime/assets", 4096)).status).toBe(200);
});
