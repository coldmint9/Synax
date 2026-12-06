import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ensureSynaxAgentRegistered } from "../synax/index.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore } from "../session-store.js";
import {
  GATEWAY_ASYNC_COMMAND_RECONCILE_PATH,
  GATEWAY_ASYNC_COMMAND_SETTLE_PATH,
  GATEWAY_ASYNC_COMMAND_START_PATH,
  createToolExecuteRoutes,
  setToolHostControlToken,
} from "../tool-execute-route.js";
import { agentRuntimeRoutes } from "../../../transport/http/agent-runtime/index.js";
import { setActiveToolHost } from "../../../infrastructure/runtime/tool-host-handle.js";
import { resetAgentRuntimeFixtures } from "./agent-runtime-fixtures.js";

const TOKEN = "tool-host-token-0123456789";

function gateway(
  path: string,
  body: unknown,
  authorization: string | null = `Bearer ${TOKEN}`,
) {
  return createToolExecuteRoutes().request(path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}


async function processRows(sessionId: string) {
  const response = await agentRuntimeRoutes.request(`/sessions/${sessionId}/processes`);
  expect(response.status).toBe(200);
  const body = (await response.json()) as { items: Array<Record<string, unknown>> };
  return body.items;
}

function session() {
  const created = agentSessionRuntime.create({
    projectId: "project-alpha",
    profileId: "synax",
    prompt: "Run a long command in the background.",
  });
  agentRuntimeStore.updateSession(created.id, { status: "completed" });
  return created;
}








async function fakeToolHost(mode: "settled" | "unknown" = "settled") {
  const socketPath = path.join(
    fs.mkdtempSync(path.join(os.tmpdir(), "synax-tool-host-")),
    "host.sock",
  );
  const calls: Array<Record<string, unknown>> = [];
  const server = http.createServer((request, response) => {
    let text = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      text += chunk;
    });
    request.on("end", () => {
      const body = JSON.parse(text) as Record<string, unknown> & {
        input?: { commandTaskId?: string };
      };
      calls.push(body);
      if (mode === "unknown") {
        
        response.writeHead(404, { "content-type": "application/json" });
        response.end(
          JSON.stringify({
            ok: false,
            error: {
              code: "SESSION_NOT_FOUND",
              message: "session is not ensured",
            },
          }),
        );
        return;
      }
      response.writeHead(200, { "content-type": "application/x-ndjson" });
      response.end(
        `${JSON.stringify({
          type: "result",
          requestId: body.requestId,
          result: {
            result: {
              commandTaskId: body.input?.commandTaskId,
              state: "settled",
              error: "aborted",
            },
            isError: false,
          },
        })}\n`,
      );
    });
  });
  await new Promise<void>((resolve) => server.listen(socketPath, resolve));
  setActiveToolHost({ socketPath, token: TOKEN });
  return {
    calls,
    close: async () => {
      setActiveToolHost(null);
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  ensureSynaxAgentRegistered();
  setToolHostControlToken(TOKEN);
});

afterEach(() => {
  setToolHostControlToken(undefined);
  setActiveToolHost(null);
});

describe("async command tasks in the session process list", () => {
  it("refuses an announcement without the tool host bearer", async () => {
    const response = await gateway(
      GATEWAY_ASYNC_COMMAND_START_PATH,
      { sessionId: "session-1", commandTaskId: "cmd_auth", command: "sleep 30" },
      null,
    );
    expect(response.status).toBe(401);
  });

  it("shows a running async command as a background task row", async () => {
    const created = session();
    const started = await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_running",
      command: "sleep 30",
    });
    expect(started.status).toBe(201);

    const row = (await processRows(created.id)).find((item) => item.id === "cmd_running");
    expect(row).toMatchObject({
      command: "sleep 30",
      taskTitle: "sleep 30",
      kind: "command",
      state: "running",
      exitCode: null,
      endedAt: null,
    });
    expect(typeof row?.startedAt).toBe("string");
  });

  it("keeps the row after the command settles, with its exit code and end time", async () => {
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_done",
      command: "sleep 30",
    });
    const settled = await gateway(GATEWAY_ASYNC_COMMAND_SETTLE_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_done",
      exitCode: 0,
    });
    expect(settled.status).toBe(200);

    const row = (await processRows(created.id)).find((item) => item.id === "cmd_done");
    expect(row).toMatchObject({ state: "closed", exitCode: 0 });
    expect(typeof row?.endedAt).toBe("string");
  });

  it("answers the background-task index with the session that runs one", async () => {
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_index",
      command: "sleep 30",
    });

    
    
    const index = await agentRuntimeRoutes.request("/sessions/background-tasks");
    expect(index.status).toBe(200);
    expect((await index.json()).sessionIds).toContain(created.id);
  });

  it("refuses to stop when no tool host answers", async () => {
    setActiveToolHost(null);
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_no_host",
      command: "sleep 30",
    });

    const stopped = await agentRuntimeRoutes.request(
      `/sessions/${created.id}/processes/cmd_no_host/stop`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(409);
    expect(JSON.stringify(await stopped.json())).toContain("TOOL_HOST_UNAVAILABLE");
    expect((await processRows(created.id)).find((item) => item.id === "cmd_no_host")?.state).toBe(
      "running",
    );
  });

  it("stops a running async command by asking the tool host that owns it", async () => {
    const host = await fakeToolHost();
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_cancel",
      command: "sleep 300",
      runId: "run-1",
    });

    const stopped = await agentRuntimeRoutes.request(
      `/sessions/${created.id}/processes/cmd_cancel/stop`,
      { method: "POST" },
    );
    expect(stopped.status).toBe(200);
    expect(host.calls).toHaveLength(1);
    expect(host.calls[0]).toMatchObject({
      tool: "command.manage",
      sessionId: created.id,
      runId: "run-1",
      input: { commandTaskId: "cmd_cancel", action: "cancel" },
    });
    const row = (await processRows(created.id)).find((item) => item.id === "cmd_cancel");
    expect(row).toMatchObject({ state: "closed" });
    expect(typeof row?.endedAt).toBe("string");
    await host.close();
  });

  it("drops a settled async command's record on delete", async () => {
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_owned",
      command: "sleep 30",
    });
    await gateway(GATEWAY_ASYNC_COMMAND_SETTLE_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_owned",
      exitCode: 0,
    });
    const deleted = await agentRuntimeRoutes.request(
      `/sessions/${created.id}/processes/cmd_owned`,
      { method: "DELETE" },
    );
    expect(deleted.status).toBe(200);
    expect((await processRows(created.id)).some((item) => item.id === "cmd_owned")).toBe(false);
  });

  it("closes a row the current tool host does not know, on the next read", async () => {
    const host = await fakeToolHost("unknown");
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_restarted",
      command: "sleep 300",
      runId: "run-1",
    });

    
    const row = (await processRows(created.id)).find((item) => item.id === "cmd_restarted");
    expect(host.calls[0]).toMatchObject({ input: { action: "status", commandTaskId: "cmd_restarted" } });
    expect(row).toMatchObject({ state: "closed", exitCode: null });
    expect(typeof row?.endedAt).toBe("string");

    
    const index = await agentRuntimeRoutes.request("/sessions/background-tasks");
    expect((await index.json()).sessionIds).not.toContain(created.id);
    await host.close();
  });

  it("closes rows a restarted tool host no longer owns", async () => {
    const created = session();
    await gateway(GATEWAY_ASYNC_COMMAND_START_PATH, {
      sessionId: created.id,
      commandTaskId: "cmd_orphan",
      command: "sleep 300",
    });
    expect((await processRows(created.id)).find((item) => item.id === "cmd_orphan")?.state).toBe(
      "running",
    );

    const reconciled = await gateway(GATEWAY_ASYNC_COMMAND_RECONCILE_PATH, {});
    expect(reconciled.status).toBe(200);

    const row = (await processRows(created.id)).find((item) => item.id === "cmd_orphan");
    expect(row).toMatchObject({ state: "closed", exitCode: null });
    expect(typeof row?.endedAt).toBe("string");
    const index = await agentRuntimeRoutes.request("/sessions/background-tasks");
    expect((await index.json()).sessionIds).not.toContain(created.id);
  });
});
