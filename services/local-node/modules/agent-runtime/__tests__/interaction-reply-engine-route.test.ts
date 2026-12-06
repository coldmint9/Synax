import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentInteraction } from "../control-contracts.js";
import type { AgentRun, AgentSession } from "../contracts.js";

const mocks = vi.hoisted(() => ({
  session: null as AgentSession | null,
  runs: [] as AgentRun[],
  run: undefined as AgentRun | undefined,
  replyAuthoritative: vi.fn(),
  consumeForRestart: vi.fn(),
  ready: vi.fn(),
  submitAsync: vi.fn(async (..._args: unknown[]) => ({ run: { id: "run-new" }, reused: false })),
  resume: vi.fn(),
  liveEngineRun: vi.fn(() => false),
  isEngineRun: vi.fn(() => false),
}));

vi.mock("../interaction-service.js", () => ({
  interactionService: {
    replyAuthoritative: mocks.replyAuthoritative,
    consumeForRestart: mocks.consumeForRestart,
    ready: mocks.ready,
  },
}));
vi.mock("../run-coordinator.js", () => ({
  runCoordinator: { submitAsync: mocks.submitAsync, resume: mocks.resume },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    hydrateSession: vi.fn(),
    getSession: () => mocks.session,
    tryGetSession: () => mocks.session,
    listRuns: () => mocks.runs,
    tryGetRun: () => mocks.run,
  },
}));
vi.mock("../session-engine-lifecycle.js", () => ({
  hasLiveSessionEngineRun: mocks.liveEngineRun,
  isSessionEngineRun: mocks.isEngineRun,
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: { stopSessionAuthoritative: vi.fn() },
}));

const { replyAndContinueInteraction } = await import("../interaction-reply.js");

function session(id: string, overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id,
    projectId: "project-1",
    activeRunId: null,
    status: "interrupted",
    sessionMetadata: {},
    ...overrides,
  } as AgentSession;
}

function interaction(overrides: Record<string, unknown> = {}): AgentInteraction {
  return {
    id: "i1",
    sessionId: "s1",
    runId: "run-old",
    status: "answered",
    request: { title: "Confirm goal acceptance", questions: [] },
    response: { revision: 1, action: "submit", answers: { acceptance_0: "true" } },
    restartRequestId: "interaction-restart:i1",
    ...overrides,
  } as unknown as AgentInteraction;
}

beforeEach(() => {
  mocks.submitAsync.mockClear();
  mocks.resume.mockClear();
  mocks.liveEngineRun.mockClear();
  mocks.liveEngineRun.mockReturnValue(false);
  mocks.isEngineRun.mockClear();
  mocks.isEngineRun.mockReturnValue(false);
  mocks.runs = [];
  mocks.run = undefined;
  mocks.ready.mockReturnValue(null);
  mocks.session = session("s1");
  mocks.replyAuthoritative.mockResolvedValue(interaction());
  mocks.consumeForRestart.mockResolvedValue(interaction());
});

describe("interaction continuation routing", () => {
  it("submits a continuation turn for a answered form to the engine", async () => {
    
    mocks.session = session("s1", { activeRunId: null });
    mocks.liveEngineRun.mockReturnValue(false);
    mocks.isEngineRun.mockReturnValue(true);
    mocks.run = { id: "run-old", sessionId: "s1", metadata: { sessionEngine: "rust" } } as unknown as AgentRun;

    await replyAndContinueInteraction("s1", "i1", { revision: 1, action: "submit", answers: {} });

    expect(mocks.submitAsync).toHaveBeenCalledExactlyOnceWith(
      "s1",
      { message: expect.stringContaining("Confirm goal acceptance"), messageSource: "user" },
      "interaction-restart:i1",
      "turn",
      { origin: "user" },
    );
  });

  it("never forks a Node driver for a live engine run", async () => {
    mocks.session = session("s1", { activeRunId: "run-live", status: "running" });
    mocks.replyAuthoritative.mockResolvedValue(interaction({ runId: "run-live", restartRequestId: undefined }));
    mocks.ready.mockReturnValue({ id: "i1" });
    mocks.liveEngineRun.mockReturnValue(true);

    await replyAndContinueInteraction("s1", "i1", { revision: 1, action: "submit", answers: {} });

    expect(mocks.resume).not.toHaveBeenCalled();
    expect(mocks.submitAsync).not.toHaveBeenCalled();
  });

  it("still resumes a live fork run", async () => {
    mocks.session = session("s1", { activeRunId: "run-live", status: "waiting_input" });
    mocks.replyAuthoritative.mockResolvedValue(interaction({ runId: "run-live", restartRequestId: undefined }));
    mocks.ready.mockReturnValue({ id: "i1" });

    await replyAndContinueInteraction("s1", "i1", { revision: 1, action: "submit", answers: {} });

    expect(mocks.resume).toHaveBeenCalledExactlyOnceWith("s1");
  });
});
