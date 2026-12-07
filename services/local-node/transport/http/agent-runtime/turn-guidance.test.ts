import { afterEach, expect, it, vi } from "vitest";
import { inputQueueRuntime } from "../../../modules/agent-runtime/input-queue-runtime.js";
import { runCoordinator } from "../../../modules/agent-runtime/run-coordinator.js";
import { runtimeSessionControl } from "../../../modules/agent-runtime/sidecar/runtime-session-control.js";
import * as media from "../../../modules/agent-runtime/media-capabilities.js";
import { turnRoutes } from "./turn.js";

afterEach(() => vi.restoreAllMocks());
const requestId = crypto.randomUUID();
function send(body: Record<string, unknown>) {
  return turnRoutes.request("/sessions/s1/input-queue", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ message: "Read the index first", requestId, ...body }),
  });
}

it("addresses the active run without enqueueing or stopping it", async () => {
  const deliver = vi.spyOn(runtimeSessionControl, "deliverRunInput").mockResolvedValue(true);
  const queue = vi.spyOn(inputQueueRuntime, "enqueueState");
  const force = vi.spyOn(runCoordinator, "forceQueuedInput");
  const response = await send({ steerRunId: "r1" });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ guided: true });
  expect(deliver).toHaveBeenCalledWith(expect.objectContaining({
    sessionId: "s1", runId: "r1", requestId, wakeOnFinish: true,
    userInput: expect.objectContaining({ message: "Read the index first", messageSource: "user" }),
  }));
  expect(queue).not.toHaveBeenCalled();
  expect(force).not.toHaveBeenCalled();
});

it.each([true, false])("acknowledges durable queue admission without waiting for dispatch (run ended: %s)", async ended => {
  const deliver = vi.spyOn(runtimeSessionControl, "deliverRunInput").mockResolvedValue(false);
  vi.spyOn(media, "validateInputMedia").mockResolvedValue();
  const queue = vi.spyOn(inputQueueRuntime, "enqueueState").mockResolvedValue({
    items: [], revision: 4, forceInjectItemId: null,
  });
  let finish!: () => void;
  vi.spyOn(runCoordinator, "dispatchQueuedInput").mockImplementation(() => new Promise(resolve => {
    finish = () => resolve(true);
  }));
  const response = await send(ended ? { steerRunId: "ended" } : {});
  const result = await response.json();
  expect(result).toMatchObject({ projectionRevision: 4 });
  expect(response.status).toBe(200);
  expect(queue).toHaveBeenCalledOnce();
  expect(deliver).toHaveBeenCalledTimes(ended ? 1 : 0);
  finish();
});
