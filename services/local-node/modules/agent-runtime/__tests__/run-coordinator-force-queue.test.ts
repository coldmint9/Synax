import { beforeEach, expect, it, vi } from "vitest";
import { RunCoordinator } from "../run-coordinator.js";

const state = vi.hoisted(() => {
  const queued = {
    id: "inq_1",
    enqueuedAt: "2026-11-17T00:00:00.000Z",
    message: "queued hello",
  };
  return {
    queued,
    forced: null as string | null,
    live: true,
    session: {
      id: "s_1",
      status: "running",
      activeRunId: "run_live" as string | null,
      parentSessionId: null,
      sessionMetadata: {} as Record<string, unknown>,
    },
    runs: [
      {
        id: "run_live",
        sessionId: "s_1",
        status: "running",
        startedAt: "2026-11-17T00:00:00.000Z",
        metadata: { sessionEngine: "rust", engineLoopId: "loop_live" },
      },
    ],
    admit: vi.fn(),
    stopEngine: vi.fn(),
    hydrate: vi.fn(),
    cancelInteractions: vi.fn(),
  };
});

vi.mock("../run-admission.js", () => ({
  acceptRuntimeRun: vi.fn(),
  acceptRuntimeRunAuthoritative: (...args: unknown[]) => state.admit(...args),
}));
vi.mock("../input-queue-runtime.js", () => ({
  inputQueueRuntime: {
    snapshot: async () => ({
      items: [state.queued],
      forceInjectItemId: state.forced,
      revision: 1,
      delivery: null,
    }),
    markForceInject: async () => {
      state.forced = state.queued.id;
      return [state.queued];
    },
    clearForceInject: async () => {},
  },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    transaction: <T>(action: () => T): T => action(),
    getSession: () => state.session,
    tryGetSession: () => state.session,
    listRuns: () => state.runs,
    updateSessionMetadata: (_id: string, patch: Record<string, unknown>) => {
      state.session = {
        ...state.session,
        sessionMetadata: { ...state.session.sessionMetadata, ...patch },
      };
      return state.session;
    },
    hydrateSessionSummary: state.hydrate,
  },
}));
vi.mock("../session-engine-lifecycle.js", () => ({
  hasLiveSessionEngineRun: () => state.live,
  onSessionEngineSettled: () => () => {},
  isActiveRunStatus: (status: string) =>
    ["queued", "running", "waiting_permission", "waiting_input"].includes(
      status,
    ),
  isSessionEngineRun: () => true,
  liveSessionEngineSessions: () => [],
  stopSessionEngineRuns: (...args: unknown[]) => state.stopEngine(...args),
  waitForSessionEngineRun: async () => {},
}));
vi.mock("../goal-continuation.js", () => ({
  goalContinuationInput: () => null,
}));
vi.mock("../interaction-service.js", () => ({
  interactionService: {
    pending: () => undefined,
    cancel: (...args: unknown[]) => state.cancelInteractions(...args),
  },
}));
vi.mock("../session-mode.js", () => ({
  applyPendingSessionMode: async () => undefined,
}));


function settleStop(): void {
  state.live = false;
  state.session = {
    ...state.session,
    status: "interrupted",
    activeRunId: null,
  };
  state.runs = state.runs.map((run) => ({ ...run, status: "interrupted" }));
}

beforeEach(() => {
  state.forced = null;
  state.live = true;
  state.session = {
    id: "s_1",
    status: "running",
    activeRunId: "run_live",
    parentSessionId: null,
    sessionMetadata: {},
  };
  state.runs = [
    {
      id: "run_live",
      sessionId: "s_1",
      status: "running",
      startedAt: "2026-11-17T00:00:00.000Z",
      metadata: { sessionEngine: "rust", engineLoopId: "loop_live" },
    },
  ];
  state.admit.mockReset();
  state.stopEngine.mockReset();
  state.hydrate.mockReset();
  state.cancelInteractions.mockReset();
});

it("starts the forced input right after the stop it asked for", async () => {
  state.admit.mockResolvedValueOnce({
    run: { id: "run_forced", sessionId: "s_1", status: "running" },
    reused: false,
  });
  state.stopEngine.mockImplementation(async () => {
    settleStop();
    return ["run_live"];
  });
  const coordinator = new RunCoordinator();

  await expect(
    coordinator.forceQueuedInput("s_1", "inq_1"),
  ).resolves.toBe(true);

  expect(state.stopEngine).toHaveBeenCalledTimes(1);
  expect(state.forced).toBe("inq_1");
  
  expect(state.cancelInteractions).toHaveBeenCalledWith("s_1");
  expect(state.admit).toHaveBeenCalledTimes(1);
  const args = state.admit.mock.calls[0] as unknown[];
  expect(args[0]).toBe("s_1");
  expect(args[2]).toBe("input-queue:inq_1");
  
  expect(args[4]).toBe(state.queued);
});

it("re-reads a mirror that still names a run this process no longer tracks", async () => {
  state.live = false;
  state.session = {
    ...state.session,
    status: "interrupted",
    activeRunId: "run_gone",
  };
  state.runs = [{ ...state.runs[0], status: "interrupted" }];
  state.hydrate.mockImplementation(async () => {
    state.session = { ...state.session, activeRunId: null };
  });
  state.admit.mockResolvedValueOnce({
    run: { id: "run_forced", sessionId: "s_1", status: "running" },
    reused: false,
  });
  const coordinator = new RunCoordinator();

  await expect(coordinator.dispatchQueuedInput("s_1", true)).resolves.toBe(
    true,
  );

  expect(state.hydrate).toHaveBeenCalledWith("s_1", true);
  expect(state.admit).toHaveBeenCalledTimes(1);
});
