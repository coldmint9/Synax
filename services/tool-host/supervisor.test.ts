









import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  ToolHostSupervisor,
  probeToolHostHealth,
} from "./supervisor.js";

const CHILD_SCRIPT = `
const http = require("node:http");
const { unlinkSync } = require("node:fs");
const socket = process.env.SYNAX_TOOL_HOST_SOCKET;
const token = process.env.SYNAX_TOOL_HOST_TOKEN;
try { unlinkSync(socket); } catch {}
const server = http.createServer((request, response) => {
  if (request.headers.authorization !== "Bearer " + token) {
    response.writeHead(401, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: false }));
    return;
  }
  const body = JSON.stringify({ ok: true, pid: process.pid });
  response.writeHead(200, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(body),
  });
  response.end(body);
});
server.listen(socket);
process.stdout.write("child ready\\n");
const stop = () => {
  server.close(() => {
    try { unlinkSync(socket); } catch {}
    process.exit(0);
  });
};
process.on("SIGTERM", stop);
`;

const live: ToolHostSupervisor[] = [];

afterEach(async () => {
  await Promise.all(live.splice(0).map((supervisor) => supervisor.stop()));
});

function fixture(): {
  directory: string;
  child: string;
  socketPath: string;
} {
  const directory = mkdtempSync(path.join(tmpdir(), "synax-tool-host-supervisor-"));
  const child = path.join(directory, "child.cjs");
  writeFileSync(child, CHILD_SCRIPT);
  return { directory, child, socketPath: path.join(directory, "host.sock") };
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 10_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error("condition was not met before the timeout");
}

describe("tool host supervisor", () => {
  it("starts the child, probes it and stops it cleanly", async () => {
    const { directory, child, socketPath } = fixture();
    const supervisor = new ToolHostSupervisor({
      entry: child,
      socketPath,
      token: "supervisor-token",
      startTimeoutMs: 10_000,
    });
    live.push(supervisor);
    try {
      await supervisor.start();
      expect(supervisor.status).toBe("ready");
      await probeToolHostHealth(supervisor.socketPath, supervisor.token);
      const pid = supervisor.process?.pid;
      expect(pid).toBeGreaterThan(0);

      await supervisor.stop();
      expect(supervisor.status).toBe("stopped");
      
      const alive = spawnSync(process.execPath, ["-e", `process.kill(${pid}, 0)`]);
      expect(alive.status).not.toBe(0);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("restarts a killed host with the same endpoint and token", async () => {
    const { directory, child, socketPath } = fixture();
    const supervisor = new ToolHostSupervisor({
      entry: child,
      socketPath,
      token: "supervisor-token",
      startTimeoutMs: 10_000,
      restartDelaysMs: [50, 100],
    });
    live.push(supervisor);
    try {
      await supervisor.start();
      const firstPid = supervisor.process?.pid;

      supervisor.process?.kill("SIGKILL");
      await waitFor(
        () =>
          supervisor.status === "ready" &&
          supervisor.process?.pid !== undefined &&
          supervisor.process.pid !== firstPid,
      );
      
      expect(supervisor.process?.pid).not.toBe(firstPid);
      await probeToolHostHealth(supervisor.socketPath, supervisor.token);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("reports a missing entry instead of starting nothing", async () => {
    const { directory, socketPath } = fixture();
    try {
      expect(
        () =>
          new ToolHostSupervisor({
            entry: path.join(directory, "missing.cjs"),
            socketPath,
            token: "token",
          }),
      ).toThrow(/entry not found/);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
