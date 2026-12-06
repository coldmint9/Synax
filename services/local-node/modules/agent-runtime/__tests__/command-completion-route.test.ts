import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const deliverRunInput = vi.hoisted(() => vi.fn(async (_input: {
  sessionId: string; runId: string; requestId: string; message: string;
}) => true));
const dispatchQueuedInput = vi.hoisted(() => vi.fn());
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: { deliverRunInput },
}));
vi.mock("../run-coordinator.js", () => ({
  runCoordinator: { dispatchQueuedInput },
}));

import {
  GATEWAY_COMMAND_COMPLETED_PATH,
  createToolExecuteRoutes,
  setToolHostControlToken,
} from "../tool-execute-route.js";

const TOKEN = "tool-host-token-0123456789";

function post(body: unknown, authorization: string | null = `Bearer ${TOKEN}`) {
  return createToolExecuteRoutes().request(GATEWAY_COMMAND_COMPLETED_PATH, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(authorization ? { authorization } : {}),
    },
    body: JSON.stringify(body),
  });
}

const completion = (taskId: string) => ({
  sessionId: "session-1",
  runId: "run-1",
  commandTaskId: taskId,
  command: "npx vitest run",
  status: "completed",
  exitCode: 0,
  elapsedMs: 65_000,
  outputTail: "Tests 12 passed",
});

beforeEach(() => {
  setToolHostControlToken(TOKEN);
  deliverRunInput.mockClear();
  dispatchQueuedInput.mockClear();
});

afterEach(() => {
  setToolHostControlToken(undefined);
});

describe("POST /gateway/command-completed", () => {
  it("refuses a caller without the tool host bearer", async () => {
    const response = await post(completion("cmd_auth"), null);
    expect(response.status).toBe(401);
    expect(deliverRunInput).not.toHaveBeenCalled();
  });

  it("rejects a malformed completion", async () => {
    const response = await post({ sessionId: "session-1" });
    expect(response.status).toBe(400);
    expect(deliverRunInput).not.toHaveBeenCalled();
  });

  it("sends completion only to the originating run", async () => {
    const response = await post(completion("cmd_queue"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, accepted: true });
    const input = deliverRunInput.mock.calls[0][0];
    expect(input).toMatchObject({ sessionId: "session-1", runId: "run-1", requestId: "command-completion:cmd_queue" });
    expect(input.message).toContain("Tests 12 passed");
    expect(input.message).toContain("do not rerun");
    expect(dispatchQueuedInput).not.toHaveBeenCalled();
  });

  it("uses the same receipt identity on a retried post", async () => {
    expect((await post(completion("cmd_once"))).status).toBe(200);
    expect((await post(completion("cmd_once"))).status).toBe(200);
    expect(deliverRunInput.mock.calls[0]).toEqual(deliverRunInput.mock.calls[1]);
  });

  it("does not wake a session after the originating run has finished", async () => {
    deliverRunInput.mockResolvedValueOnce(false);
    const response = await post(completion("cmd_late"));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, accepted: false });
    expect(dispatchQueuedInput).not.toHaveBeenCalled();
  });

  it("reports a delivery failure instead of swallowing it", async () => {
    deliverRunInput.mockRejectedValueOnce(new Error("session is gone"));
    const response = await post(completion("cmd_failed"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false });
  });
});
