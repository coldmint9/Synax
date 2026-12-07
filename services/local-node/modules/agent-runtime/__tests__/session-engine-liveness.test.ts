import { afterEach, beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  snapshot: vi.fn(),
  history: vi.fn(),
  stop: vi.fn(),
  acceptRunProjection: vi.fn(),
  hydrate: vi.fn(),
  tryGetSession: vi.fn(() => true),
  emit: vi.fn(),
}));

vi.mock("../../../infrastructure/runtime/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: {
    uiSnapshotAuthoritative: state.snapshot,
    listRunHistory: state.history,
    sessionEngineAvailable: async () => true,
    sessionStop: state.stop,
  },
}));
vi.mock("../session-hooks.js", () => ({ sessionHooks: { emit: state.emit } }));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    tryGetSession: state.tryGetSession,
    listRuns: () => [],
    acceptRunProjection: state.acceptRunProjection,
    hydrateSessionSummary: state.hydrate,
  },
}));

import {
  forgetSessionEngineRun,
  hasLiveSessionEngineRun,
  liveSessionEngineSessions,
  onSessionEngineSettled,
  stopSessionEngineRuns,
  stopSessionEngineWatch,
  trackSessionEngineRun,
  waitForSessionEngineRun,
} from "../session-engine-lifecycle.js";

function run(id: string, status: string) {
  return {
    id,
    sessionId: "s_1",
    status,
    metadata: { sessionEngine: "rust", engineLoopId: `loop_${id}` },
  };
}


async function sweep(): Promise<void> {
  await vi.advanceTimersByTimeAsync(2_000);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  stopSessionEngineWatch();
  vi.useRealTimers();
  vi.clearAllMocks();
});

it("tracks engine runs synchronously and forgets them on demand", () => {
  trackSessionEngineRun("s_1", "r_1");

  expect(hasLiveSessionEngineRun("s_1")).toBe(true);
  expect(liveSessionEngineSessions()).toEqual(["s_1"]);

  forgetSessionEngineRun("s_1", "r_1");
  expect(hasLiveSessionEngineRun("s_1")).toBe(false);
  expect(liveSessionEngineSessions()).toEqual([]);
});

it("wakes a waiter when the engine run settles", async () => {
  trackSessionEngineRun("s_1", "r_1");
  let settled = false;
  const waiting = waitForSessionEngineRun("s_1").then(() => {
    settled = true;
  });

  await Promise.resolve();
  expect(settled).toBe(false);

  forgetSessionEngineRun("s_1", "r_1");
  await waiting;
  expect(settled).toBe(true);
});

it("returns immediately when nothing is live", async () => {
  await expect(waitForSessionEngineRun("s_1")).resolves.toBeUndefined();
});

it("announces the settle once the session's last tracked run is released", () => {
  forgetSessionEngineRun("s_1");
  const settled: unknown[] = [];
  const unsubscribe = onSessionEngineSettled((settle) => settled.push(settle));

  trackSessionEngineRun("s_1", "r_1");
  trackSessionEngineRun("s_1", "r_2");
  forgetSessionEngineRun("s_1", "r_1", "completed");
  expect(settled).toEqual([]);

  forgetSessionEngineRun("s_1", "r_2", "interrupted");
  expect(settled).toEqual([{ sessionId: "s_1", status: "interrupted" }]);
  unsubscribe();
});

it("keeps a bookkeeping reset quiet", () => {
  const settled: unknown[] = [];
  const unsubscribe = onSessionEngineSettled((settle) => settled.push(settle));

  trackSessionEngineRun("s_1", "r_1");
  forgetSessionEngineRun("s_1");

  expect(settled).toEqual([]);
  unsubscribe();
});

it("releases local liveness once the engine writes a terminal run", async () => {
  state.snapshot.mockResolvedValue({
    session: { id: "s_1" },
    run: run("r_1", "completed"),
  });

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  expect(hasLiveSessionEngineRun("s_1")).toBe(false);
  
  expect(state.acceptRunProjection).toHaveBeenCalledWith(
    expect.objectContaining({ id: "r_1", status: "completed" }),
  );
  
  expect(state.emit).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "run:completed",
      sessionId: "s_1",
      runId: "r_1",
      status: "completed",
    }),
  );
});

it("keeps tracking a run the projection still reports as running", async () => {
  state.snapshot.mockResolvedValue({
    session: { id: "s_1" },
    run: run("r_1", "running"),
  });

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  expect(hasLiveSessionEngineRun("s_1")).toBe(true);
  expect(state.acceptRunProjection).not.toHaveBeenCalled();
  expect(state.emit).not.toHaveBeenCalled();
});

it("keeps a parked run live while it waits for an answer", async () => {
  state.snapshot.mockResolvedValue({
    session: { id: "s_1" },
    run: run("r_1", "waiting_permission"),
  });

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  expect(hasLiveSessionEngineRun("s_1")).toBe(true);
});

it("finds the terminal state in run history when the projection moved on", async () => {
  state.snapshot.mockResolvedValue({ session: { id: "s_1" }, run: null });
  state.history.mockResolvedValue([run("r_1", "interrupted")]);

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  expect(hasLiveSessionEngineRun("s_1")).toBe(false);
  expect(state.acceptRunProjection).toHaveBeenCalledWith(
    expect.objectContaining({ id: "r_1", status: "interrupted" }),
  );
});

it("tolerates a projection that has not seen the submit yet", async () => {
  state.snapshot.mockResolvedValue({ session: { id: "s_1" }, run: null });
  state.history.mockResolvedValue([]);

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  
  expect(hasLiveSessionEngineRun("s_1")).toBe(true);
});

it("drops liveness for a deleted session immediately", async () => {
  state.snapshot.mockRejectedValue(
    Object.assign(new Error("missing"), { code: "PROJECTION_MISSING" }),
  );

  trackSessionEngineRun("s_1", "r_1");
  await sweep();

  expect(hasLiveSessionEngineRun("s_1")).toBe(false);
});

it("writes a confirmed stop into the mirror before releasing liveness", async () => {
  state.snapshot
    .mockResolvedValueOnce({
      session: { id: "s_1", status: "running", activeRunId: "r_1" },
      run: run("r_1", "running"),
    })
    .mockResolvedValueOnce({
      session: { id: "s_1", status: "interrupted", activeRunId: null },
      run: run("r_1", "interrupted"),
    });
  state.stop.mockResolvedValue({ ok: true });
  trackSessionEngineRun("s_1", "r_1");

  await expect(
    stopSessionEngineRuns({ sessionIds: ["s_1"], reason: "test stop" }),
  ).resolves.toEqual(["r_1"]);

  expect(state.stop).toHaveBeenCalledWith(
    expect.objectContaining({ sessionId: "s_1", loopId: "loop_r_1" }),
  );
  
  
  expect(state.acceptRunProjection).toHaveBeenCalledWith(
    expect.objectContaining({ id: "r_1", status: "interrupted" }),
  );
  expect(state.hydrate).toHaveBeenCalledWith("s_1", true);
  expect(hasLiveSessionEngineRun("s_1")).toBe(false);
  
  expect(state.emit).not.toHaveBeenCalled();
});

it("stops only captured loop identities when a newer run has already started", async () => {
  const captured = {
    ...run("r_old", "running"), status: "running" as const,
    startedAt: "2026-12-07T00:00:00Z", completedAt: null, triggerMessageId: null,
    currentStep: 0, stopReason: null, model: null,
  };
  state.snapshot.mockResolvedValue({
    session: { id: "s_1", status: "running", activeRunId: "r_new" },
    run: run("r_new", "running"),
  });
  state.history.mockResolvedValue([]);
  state.stop.mockResolvedValue({ ok: true });
  trackSessionEngineRun("s_1", "r_new");
  await expect(stopSessionEngineRuns({ sessionIds: ["s_1"], reason: "stop old run", capturedRuns: [captured] }))
    .resolves.toEqual(["r_old"]);
  expect(state.stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loopId: "loop_r_old" }));
  expect(hasLiveSessionEngineRun("s_1")).toBe(true);
  expect(state.acceptRunProjection).not.toHaveBeenCalled();
});

it("keeps newer queued loop identities outside a run-scoped stop", async () => {
  const captured = (id: string, status: "running" | "queued") => ({
    ...run(id, status), status, startedAt: "2026-12-07T00:00:00Z", completedAt: null,
    triggerMessageId: null, currentStep: 0, stopReason: null, model: null,
  });
  state.snapshot.mockResolvedValue({ session: { id: "s_1", status: "interrupted" }, run: run("r_old", "interrupted") });
  state.stop.mockResolvedValue({ ok: true });
  await expect(stopSessionEngineRuns({ sessionIds: ["s_1"], reason: "stop old run",
    expected: { sessionId: "s_1", runId: "r_old" },
    capturedRuns: [captured("r_old", "running"), captured("r_new", "queued")],
  })).resolves.toEqual(["r_old"]);
  expect(state.stop).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ loopId: "loop_r_old" }));
});
