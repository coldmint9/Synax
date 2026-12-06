import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RunCoordinator } from "../run-coordinator.js";

const state = vi.hoisted(() => ({
  queued: {
    id: "inq_1",
    enqueuedAt: "2026-11-17T00:00:00.000Z",
    message: "queued hello",
    messageSource: undefined as "system_injection" | undefined,
  },
  applyPendingMode: vi.fn(),
  admit: vi.fn(),
  hydrateSession: vi.fn(),
  runs: [] as Array<{ id: string; status: string; metadata: unknown }>,
}));


function settledRun() {
  return { id: "run_previous", status: "completed", metadata: { runtime: {} } };
}

vi.mock("../run-admission.js", () => ({
  acceptRuntimeRun: vi.fn(),
  acceptRuntimeRunAuthoritative: (...args: unknown[]) => state.admit(...args),
}));
vi.mock("../input-queue-runtime.js", () => ({
  inputQueueRuntime: {
    snapshot: async () => ({
      items: [state.queued],
      forceInjectItemId: null,
      revision: 1,
      delivery: null,
    }),
    markForceInject: async () => [],
    clearForceInject: async () => {},
  },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    transaction: <T>(action: () => T): T => action(),
    getSession: () => ({
      id: "s_1",
      status: "completed",
      activeRunId: null,
      sessionMetadata: {},
    }),
    listRuns: () => state.runs,
    hydrateSession: (...args: unknown[]) => state.hydrateSession(...args),
  },
}));
vi.mock("../goal-continuation.js", () => ({ goalContinuationInput: () => null }));
vi.mock("../interaction-service.js", () => ({
  interactionService: { pending: () => undefined },
}));
vi.mock("../session-mode.js", () => ({
  applyPendingSessionMode: state.applyPendingMode,
}));

beforeEach(() => {
  state.runs = [settledRun()];
  state.queued.messageSource = undefined;
  state.applyPendingMode.mockClear();
  state.hydrateSession.mockReset();
  state.hydrateSession.mockResolvedValue(undefined);
});

afterEach(() => {
  state.admit.mockReset();
});

function admittedRun() {
  return {
    run: {
      id: "run_q",
      sessionId: "s_1",
      status: "queued",
      metadata: { runtime: { input: { message: "queued hello" } } },
    },
    reused: false,
  };
}

it("releases a queued input through the engine without launching a worker", async () => {
  state.admit.mockResolvedValueOnce(admittedRun());
  const coordinator = new RunCoordinator();

  await expect(coordinator.dispatchQueuedInput("s_1")).resolves.toBe(true);

  const args = state.admit.mock.calls[0] as unknown[];
  expect(args[0]).toBe("s_1");
  
  
  expect(args[4]).toBe(state.queued);
  expect(state.applyPendingMode).toHaveBeenCalledWith("s_1");
  
  
  expect(args[5]).toBe("user");
  expect(args[7]).toEqual({ reconcileFencedSession: expect.any(Function) });
  expect(
    (coordinator as unknown as { owners: Map<string, unknown> }).owners.size,
  ).toBe(0);
});

it("keeps the pending user mode through a background wake-up", async () => {
  state.queued.messageSource = "system_injection";
  state.admit.mockResolvedValueOnce(admittedRun());
  const coordinator = new RunCoordinator();

  await expect(coordinator.dispatchQueuedInput("s_1")).resolves.toBe(true);

  expect(state.applyPendingMode).not.toHaveBeenCalled();
  expect((state.admit.mock.calls[0] as unknown[])[5]).toBe("agent");
  expect(state.admit).toHaveBeenCalledTimes(1);
});

it("reloads an evicted working set before judging a settled parent idle", async () => {
  
  
  state.runs = [];
  state.hydrateSession.mockImplementation(async () => {
    state.runs = [settledRun()];
  });
  state.admit.mockResolvedValueOnce(admittedRun());
  const coordinator = new RunCoordinator();

  await expect(coordinator.dispatchQueuedInput("s_1")).resolves.toBe(true);

  expect(state.hydrateSession).toHaveBeenCalledWith("s_1", true);
  expect(state.admit).toHaveBeenCalledTimes(1);
});

it("still releases the queue when the reload finds no run row", async () => {
  
  
  state.runs = [];
  state.admit.mockResolvedValueOnce(admittedRun());
  const coordinator = new RunCoordinator();

  await expect(coordinator.dispatchQueuedInput("s_1")).resolves.toBe(true);

  expect(state.hydrateSession).toHaveBeenCalledWith("s_1", true);
  expect(state.admit).toHaveBeenCalledTimes(1);
});
