import { afterEach, expect, it, vi } from "vitest";
import { RunCoordinator, runCoordinator } from "../run-coordinator.js";
import {
  forgetSessionEngineRun,
  onSessionEngineSettled,
  stopSessionEngineWatch,
  trackSessionEngineRun,
  type SessionEngineSettle,
} from "../session-engine-lifecycle.js";

const state = vi.hoisted(() => ({
  sessions: new Map<string, Record<string, unknown>>(),
  runs: new Map<string, Array<Record<string, unknown>>>(),
  queued: {
    id: "inq_1",
    enqueuedAt: "2026-11-17T00:00:00.000Z",
    message: "queued hello",
  },
  admit: vi.fn(),
  snapshot: vi.fn(async () => ({
    items: [state.queued],
    forceInjectItemId: null,
    revision: 1,
    delivery: null,
  })),
  goal: vi.fn((..._args: unknown[]): unknown => null),
}));

vi.mock("../../../infrastructure/runtime/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../run-admission.js", () => ({
  acceptRuntimeRun: vi.fn(),
  acceptRuntimeRunAuthoritative: (...args: unknown[]) => state.admit(...args),
}));
vi.mock("../input-queue-runtime.js", () => ({
  inputQueueRuntime: {
    snapshot: () => state.snapshot(),
    markForceInject: async () => [],
    clearForceInject: async () => {},
  },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    transaction: <T>(action: () => T): T => action(),
    getSession: (id: string) => {
      const session = state.sessions.get(id);
      if (!session) throw new Error(`Unknown session ${id}`);
      return session;
    },
    tryGetSession: (id: string) => state.sessions.get(id),
    listRuns: (id: string) => state.runs.get(id) ?? [],
    getRun: (id: string) => ({ id, status: "completed", metadata: {} }),
  },
}));
vi.mock("../goal-runtime.js", () => ({
  goalContinuationInput: (...args: unknown[]) => state.goal(...args),
  recordGoalRound: vi.fn(),
}));
vi.mock("../interaction-service.js", () => ({
  interactionService: { pending: () => undefined },
}));
vi.mock("../session-mode.js", () => ({
  applyPendingSessionMode: async () => undefined,
}));


const coordinator = runCoordinator;

function session(id: string, overrides: Record<string, unknown> = {}) {
  state.sessions.set(id, {
    id,
    status: "completed",
    activeRunId: null,
    sessionMetadata: {},
    ...overrides,
  });
  state.runs.set(id, [{ id: "run_prev", status: "completed", metadata: {} }]);
}


function ownersOf(): Map<string, unknown> {
  return (coordinator as unknown as { owners: Map<string, unknown> }).owners;
}

function settle(sessionId: string, status: SessionEngineSettle["status"]): void {
  trackSessionEngineRun(sessionId, "run_engine");
  forgetSessionEngineRun(sessionId, "run_engine", status);
}

async function tick(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 25));
}

afterEach(() => {
  ownersOf().clear();
  for (const id of state.sessions.keys()) forgetSessionEngineRun(id);
  state.sessions.clear();
  state.runs.clear();
  state.admit.mockReset();
  state.snapshot.mockClear();
  state.goal.mockReset();
  state.goal.mockReturnValue(null);
  stopSessionEngineWatch();
});

it("starts the queued input when the engine's run settles", async () => {
  session("s_settle");
  state.admit.mockResolvedValueOnce({ run: { id: "run_next" }, reused: false });

  settle("s_settle", "completed");

  await vi.waitFor(() => expect(state.admit).toHaveBeenCalledTimes(1));
  const args = state.admit.mock.calls[0] as unknown[];
  expect(args[0]).toBe("s_settle");
  
  expect(args[7]).toEqual({ reconcileFencedSession: expect.any(Function) });
});

it("leaves the queue to a Node owner of the same session", async () => {
  session("s_owner");
  ownersOf().set("s_owner", { runId: "run_node", stopping: false });
  const dispatch = vi.spyOn(coordinator, "dispatchQueuedInput");

  settle("s_owner", "completed");
  await tick();

  expect(dispatch).not.toHaveBeenCalled();
  expect(state.admit).not.toHaveBeenCalled();
  dispatch.mockRestore();
});

it("admits a queued user message ahead of a pending goal continuation", async () => {
  session("s_goal");
  state.goal.mockReturnValue({ message: "continue the goal" });
  state.admit.mockResolvedValueOnce({ run: { id: "run_queued" }, reused: false });

  settle("s_goal", "completed");

  await vi.waitFor(() => expect(state.admit).toHaveBeenCalledTimes(1));
  expect(state.admit.mock.calls[0][2]).toBe("input-queue:inq_1");
  expect(state.goal).not.toHaveBeenCalled();
});

it("submits the pending goal continuation when the queue is empty", async () => {
  session("s_goal");
  state.snapshot.mockResolvedValueOnce({ items: [], forceInjectItemId: null, revision: 1, delivery: null });
  state.goal.mockReturnValue({ message: "continue the goal" });
  state.admit.mockResolvedValueOnce({ run: { id: "run_goal" }, reused: false });

  settle("s_goal", "completed");

  await vi.waitFor(() => expect(state.admit).toHaveBeenCalledTimes(1));
  expect(state.admit.mock.calls[0][2]).toBe("goal-continuation:run_prev");
  expect(state.admit.mock.calls[0][3]).toBe("continue");
  expect(state.admit.mock.calls[0][7]).toEqual({ reconcileFencedSession: expect.any(Function) });
});

it("blocks both the queue and a goal continuation while a stop fence is published", async () => {
  session("s_fenced", {
    sessionMetadata: { runtimeControl: { state: "stopping", runId: "run_engine" } },
  });

  settle("s_fenced", "completed");
  await tick();

  expect(state.snapshot).not.toHaveBeenCalled();
  expect(state.admit).not.toHaveBeenCalled();

  session("s_fenced_goal", {
    sessionMetadata: { runtimeControl: { state: "stopping", runId: "run_engine" } },
  });
  state.goal.mockReturnValue({ message: "continue the goal" });

  settle("s_fenced_goal", "completed");
  await tick();

  expect(state.admit).not.toHaveBeenCalled();
  expect(state.snapshot).not.toHaveBeenCalled();
});

it("does not continue a turn the user interrupted", async () => {
  session("s_stopped");
  state.goal.mockReturnValue({ message: "continue the goal" });

  settle("s_stopped", "interrupted");
  await tick();

  expect(state.admit).not.toHaveBeenCalled();
});

it("announces one settle for two engine runs of the same session", async () => {
  session("s_twice");
  state.admit.mockResolvedValueOnce({ run: { id: "run_next" }, reused: false });
  const settled: unknown[] = [];
  const unsubscribe = onSessionEngineSettled((event) => settled.push(event));

  trackSessionEngineRun("s_twice", "run_1");
  trackSessionEngineRun("s_twice", "run_2");
  forgetSessionEngineRun("s_twice", "run_1", "completed");
  expect(settled).toEqual([]);
  forgetSessionEngineRun("s_twice", "run_2", "completed");
  unsubscribe();

  expect(settled).toEqual([{ sessionId: "s_twice", status: "completed" }]);
  await vi.waitFor(() => expect(state.admit).toHaveBeenCalledTimes(1));
});

it("registers the settle listener on a constructed instance as well", () => {
  const instance = new RunCoordinator();
  const handled = vi.spyOn(
    instance as unknown as { onEngineSettled(settle: unknown): void },
    "onEngineSettled",
  );

  trackSessionEngineRun("s_instance", "run_instance");
  forgetSessionEngineRun("s_instance", "run_instance", "completed");

  expect(handled).toHaveBeenCalledTimes(1);
  handled.mockRestore();
});
