






import { Hono } from "hono";
import { logger } from "../../infrastructure/runtime/logger.js";
import {
  v2MigrationService,
  type MigrationSnapshot,
  type V2MigrationService,
} from "../../infrastructure/runtime/v2-migration/index.js";

export function createDataMigrationRoutes(
  service: V2MigrationService = v2MigrationService(),
): Hono {
  const routes = new Hono();

  routes.get("/", async (c) => {
    try {
      return c.json({ migration: await service.status() });
    } catch (error) {
      logger.warn({ error }, "v2 migration status failed");
      return c.json({ error: "v2 migration status unavailable" }, 500);
    }
  });

  routes.post("/start", async (c) => {
    try {
      const migration: MigrationSnapshot = await service.start();
      return c.json({ migration });
    } catch (error) {
      logger.warn({ error }, "v2 migration could not start");
      return c.json({ error: "v2 migration could not start" }, 500);
    }
  });

  return routes;
}

export const dataMigrationRoutes = createDataMigrationRoutes();
