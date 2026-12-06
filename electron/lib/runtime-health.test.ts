import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { probeRuntimeHealth } from "./runtime-health.js";

const servers: Server[] = [];

async function listen(handler: Parameters<typeof createServer>[1]): Promise<number> {
  const server = createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return (server.address() as AddressInfo).port;
}

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections();
    server.close(() => resolve());
  })));
});

describe("probeRuntimeHealth", () => {
  it("reports a listening API as healthy", async () => {
    const port = await listen((request, response) => {
      expect(request.url).toBe("/api/health");
      response.writeHead(200, { "Content-Type": "application/json" });
      response.end(JSON.stringify({ ok: true }));
    });

    await expect(probeRuntimeHealth(port)).resolves.toBe(true);
  });

  it("does not treat an error status as healthy", async () => {
    const port = await listen((_request, response) => {
      response.writeHead(503);
      response.end();
    });

    await expect(probeRuntimeHealth(port)).resolves.toBe(false);
  });

  it("reports a refused port as unhealthy instead of throwing", async () => {
    const port = await listen((_request, response) => response.end());
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
    await expect(probeRuntimeHealth(port, { timeoutMs: 500 })).resolves.toBe(false);
  });

  it("gives up on an unresponsive API instead of holding the probe", async () => {
    const port = await listen(() => {
      
    });

    await expect(probeRuntimeHealth(port, { timeoutMs: 100 })).resolves.toBe(false);
  });

  it("rejects an invalid port without touching the network", async () => {
    await expect(probeRuntimeHealth(0)).resolves.toBe(false);
    await expect(probeRuntimeHealth(70_000)).resolves.toBe(false);
  });
});
