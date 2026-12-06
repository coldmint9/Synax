import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const startBackgroundTerminal = vi.hoisted(() =>
  vi.fn(async () => ({ processId: "term_bg", pid: 4242 })),
);
const stopSessionBackgroundProcess = vi.hoisted(() => vi.fn(async () => {}));
vi.mock("../../../infrastructure/terminals/terminal-service.js", () => ({
  startBackgroundTerminal,
}));
vi.mock("../session-background-processes.js", () => ({
  stopSessionBackgroundProcess,
}));
vi.mock("../input-queue-runtime.js", () => ({
  inputQueueRuntime: { enqueue: vi.fn(async () => []) },
}));
vi.mock("../run-coordinator.js", () => ({
  runCoordinator: { dispatchQueuedInput: vi.fn(async () => true) },
}));

import {
  GATEWAY_BACKGROUND_START_PATH,
  GATEWAY_BACKGROUND_STOP_PATH,
  createToolExecuteRoutes,
  setToolHostControlToken,
} from "../tool-execute-route.js";

const TOKEN = "tool-host-token-0123456789";

function post(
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

beforeEach(() => {
  setToolHostControlToken(TOKEN);
  startBackgroundTerminal.mockClear();
  stopSessionBackgroundProcess.mockClear();
});

afterEach(() => {
  setToolHostControlToken(undefined);
});

describe("gateway background routes", () => {
  it("refuses a caller without the tool host bearer", async () => {
    const response = await post(
      GATEWAY_BACKGROUND_START_PATH,
      { sessionId: "s1", command: "npm run dev" },
      null,
    );
    expect(response.status).toBe(401);
    expect(startBackgroundTerminal).not.toHaveBeenCalled();
  });

  it("rejects a malformed start request", async () => {
    const response = await post(GATEWAY_BACKGROUND_START_PATH, { sessionId: "s1" });
    expect(response.status).toBe(400);
    expect(startBackgroundTerminal).not.toHaveBeenCalled();
  });

  it("starts the service in this process and returns its terminal", async () => {
    const response = await post(GATEWAY_BACKGROUND_START_PATH, {
      sessionId: "s1",
      command: "npm run dev",
      cwd: "/work/app",
    });

    expect(response.status).toBe(201);
    expect(await response.json()).toEqual({ terminalId: "term_bg", pid: 4242 });
    expect(startBackgroundTerminal).toHaveBeenCalledTimes(1);
    expect(startBackgroundTerminal).toHaveBeenCalledWith("s1", "npm run dev", {
      cwd: "/work/app",
    });
  });

  it("reports why the service could not start", async () => {
    startBackgroundTerminal.mockRejectedValueOnce(new Error("Session not found."));
    const response = await post(GATEWAY_BACKGROUND_START_PATH, {
      sessionId: "s1",
      command: "npm run dev",
    });
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "Session not found." });
  });

  it("stops the named terminal", async () => {
    const response = await post(GATEWAY_BACKGROUND_STOP_PATH, {
      sessionId: "s1",
      terminalId: "term_bg",
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true });
    expect(stopSessionBackgroundProcess).toHaveBeenCalledWith("s1", "term_bg");
  });

  it("reports a stop it could not confirm", async () => {
    stopSessionBackgroundProcess.mockRejectedValueOnce(new Error("Service not found."));
    const response = await post(GATEWAY_BACKGROUND_STOP_PATH, {
      sessionId: "s1",
      terminalId: "term_bg",
    });
    expect(response.status).toBe(404);
    expect(await response.json()).toEqual({ error: "Service not found." });
  });
});
