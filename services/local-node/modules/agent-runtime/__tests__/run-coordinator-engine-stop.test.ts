import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AgentRun } from "../contracts.js";
import { RunCoordinator, runCoordinator } from "../run-coordinator.js";
import { agentSessionRuntime } from "../session-runtime.js";
import { agentRuntimeStore as store } from "../session-store.js";
import { runtimeFacade } from "../sidecar/runtime-facade.js";
import {
  forgetSessionEngineRun,
  stopSessionEngineWatch,
} from "../session-engine-lifecycle.js";
import {
  executorInput,
  plannerSessionInput,
  resetAgentRuntimeFixtures,
} from "./agent-runtime-fixtures.js";





const engineStop = vi.hoisted(() => ({
  stop: vi.fn(async (..._args: unknown[]) => [] as string[]),
}));

vi.mock("../session-engine-lifecycle.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../session-engine-lifecycle.js")>();
  return { ...actual, stopSessionEngineRuns: engineStop.stop };
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}


function mirrorEngineRun(sessionId: string, id = "r_engine"): AgentRun {
  const run = {
    id,
    sessionId,
    status: "running",
    startedAt: new Date().toISOString(),
    completedAt: null,
    triggerMessageId: null,
    currentStep: 0,
    stopReason: null,
    model: null,
    metadata: { sessionEngine: "rust" },
  } as AgentRun;
  return store.appendRun(run);
}

function runtimeControl(sessionId: string): unknown {
  return store.getSession(sessionId).sessionMetadata?.runtimeControl ?? null;
}

beforeEach(async () => {
  await resetAgentRuntimeFixtures();
  engineStop.stop.mockReset();
  engineStop.stop.mockResolvedValue([]);
});

afterEach(() => {
  forgetSessionEngineRun("s_not_loaded");
  stopSessionEngineWatch();
  vi.restoreAllMocks();
});

it("publishes the stop fence before cancelling the loop and clears it when the loop is gone", async () => {
  const session = agentSessionRuntime.create(plannerSessionInput);
  await store.flush();
  mirrorEngineRun(session.id);
  const gate = deferred();
  engineStop.stop.mockImplementationOnce(async () => {
    
    expect(runtimeControl(session.id)).toMatchObject({
      state: "stopping",
      runId: "r_engine",
    });
    await gate.promise;
    return ["r_engine"];
  });
  const coordinator = new RunCoordinator();
  const finalize = vi.fn();

  const stopping = coordinator.interrupt(session.id, "User stopped run.", finalize);
  await vi.waitFor(() => expect(engineStop.stop).toHaveBeenCalledTimes(1));
  expect(runtimeControl(session.id)).toMatchObject({ state: "stopping" });
  expect(finalize).not.toHaveBeenCalled();

  gate.resolve();
  await stopping;
  expect(runtimeControl(session.id)).toBeNull();
  expect(finalize).toHaveBeenCalledTimes(1);
});

it("stops an engine loop for a session this process never loaded", async () => {
  engineStop.stop.mockResolvedValue(["r_engine"]);
  const coordinator = new RunCoordinator();
  const finalize = vi.fn();

  await expect(
    coordinator.interrupt("s_not_loaded", "User stopped run.", finalize),
  ).resolves.toBeUndefined();
  expect(engineStop.stop).toHaveBeenCalledTimes(1);
  expect(finalize).toHaveBeenCalledTimes(1);
});

it("serializes admissions that race an engine stop", async () => {
  const session = agentSessionRuntime.create(executorInput);
  await store.flush();
  mirrorEngineRun(session.id);
  const gate = deferred();
  engineStop.stop.mockImplementationOnce(async () => {
    await gate.promise;
    return ["r_engine"];
  });
  
  
  const admit = vi.spyOn(runtimeFacade, "sessionSubmit");

  const stopping = runCoordinator.interrupt(session.id, "User stopped run.");
  await vi.waitFor(() => expect(runtimeControl(session.id)).toMatchObject({ state: "stopping" }));

  const first = runCoordinator.submitAsync(session.id, { message: "First" }, "race-first");
  const second = runCoordinator.submitAsync(session.id, { message: "Second" }, "race-second");
  await new Promise((resolve) => setTimeout(resolve, 300));
  
  expect(admit).not.toHaveBeenCalled();

  gate.resolve();
  await stopping;
  const settled = await Promise.allSettled([first, second]);
  expect(settled.filter((result) => result.status === "fulfilled")).toHaveLength(1);
  expect(settled.filter((result) => result.status === "rejected")).toHaveLength(1);
  expect(admit).toHaveBeenCalled();

  const accepted = settled.find((result) => result.status === "fulfilled");
  if (accepted?.status === "fulfilled") {
    const run = store.getRun(accepted.value.run.id);
    await runtimeFacade.finishExecution(session.id, {
      ...run,
      status: "interrupted",
      completedAt: new Date().toISOString(),
    });
  }
}, 15_000);
