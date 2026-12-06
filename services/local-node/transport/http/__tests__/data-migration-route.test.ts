import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { afterEach, beforeEach, expect, it } from "vitest";
import { V2MigrationService } from "../../../infrastructure/runtime/v2-migration/service.js";
import { createDataMigrationRoutes } from "../data-migration.js";

let base: string;
let v2: string;
let v3: string;

beforeEach(async () => {
  base = await mkdtemp(path.join(os.tmpdir(), "synax-migration-route-"));
  v2 = path.join(base, "v2");
  v3 = path.join(base, "v3");
  await mkdir(path.join(v2, "config"), { recursive: true });
  await mkdir(v3, { recursive: true });
});

afterEach(async () => {
  await rm(base, { recursive: true, force: true });
});

function createRoutes() {
  const service = new V2MigrationService({
    dataRoot: v3,
    v2Root: v2,
    version: "0.16.8",
    persistIntervalMs: 0,
  });
  return { service, routes: createDataMigrationRoutes(service) };
}

it("reports a pending migration before anything is copied", async () => {
  await writeFile(path.join(v2, "config", "global-config.json"), "{}", "utf8");
  const { routes } = createRoutes();
  const response = await routes.request("http://localhost/");
  expect(response.status).toBe(200);
  const body = (await response.json()) as { migration: { state: string; from: string } };
  expect(body.migration.state).toBe("pending");
  expect(body.migration.from).toBe(v2);
});

it("starts the migration and reports completion from the same endpoint", async () => {
  await writeFile(path.join(v2, "config", "global-config.json"), "{}", "utf8");
  const { service, routes } = createRoutes();

  const started = await routes.request("http://localhost/start", { method: "POST" });
  expect(started.status).toBe(200);
  expect(((await started.json()) as { migration: { state: string } }).migration.state).toBe(
    "running",
  );

  await service.waitForIdle();
  const finished = (await (await routes.request("http://localhost/")).json()) as {
    migration: { state: string; stage: string };
  };
  expect(finished.migration.state).toBe("done");
  expect(finished.migration.stage).toBe("done");
});

it("answers not-needed when the v2 root holds nothing to migrate", async () => {
  const { routes } = createRoutes();
  const body = (await (await routes.request("http://localhost/")).json()) as {
    migration: { state: string };
  };
  expect(body.migration.state).toBe("not-needed");
});

it("serves the status at the URL the renderer asks for", async () => {
  await writeFile(path.join(v2, "config", "global-config.json"), "{}", "utf8");
  const { service, routes } = createRoutes();
  const app = new Hono();
  app.route("/api/data-migration", routes);

  
  const status = await app.request("/api/data-migration");
  expect(status.status).toBe(200);
  expect(((await status.json()) as { migration: { state: string } }).migration.state).toBe(
    "pending",
  );
  expect((await app.request("/api/data-migration/start", { method: "POST" })).status).toBe(200);
  await service.waitForIdle();
});
