import { expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  queued: {
    id: "inq_1",
    enqueuedAt: "2026-11-17T00:00:00.000Z",
    message: "queued hello",
  },
  submit: vi.fn(),
  fork: vi.fn(),
}));

vi.mock("../session-engine-submit.js", () => ({
  findSessionEngineRunByRequestId: async () => undefined,
  submitSessionEngineRun: (...args: unknown[]) => state.submit(...args),
}));
vi.mock("../sidecar/runtime-facade.js", () => ({
  runtimeFacade: {
    ensureUiProjection: async () => {},
    uiSnapshotAuthoritative: async () => ({
      session: { sessionMetadata: {} },
      run: null,
    }),
    historyHeadAuthoritative: async () => ({ revision: 3 }),
    admitExecution: (...args: unknown[]) => state.fork(...args),
  },
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => ({
      id: "s_1",
      projectId: "p_1",
      status: "completed",
      parentSessionId: null,
      sessionMetadata: {},
    }),
    tryGetSession: () => undefined,
    listRuns: () => [],
    hydrateSessionSummary: async () => {},
    hydrateExecutionSession: async () => {},
    acceptRunProjection: () => {},
    updateSession: () => {},
  },
}));
vi.mock("../profile-service.js", () => ({
  profileService: { getForSession: () => ({ executionHost: "local" }) },
}));
vi.mock("../backends/backend-binding.js", () => ({
  resolveSessionBackend: () => ({ id: "native", workspaceBindingRevision: 0 }),
  resolveBackendModel: () => "fixture-model",
  validateBackendTurnInput: () => {},
}));
vi.mock("../tools/workspace.js", () => ({
  assertWorkspaceDirectory: () => {},
  resolveSessionWorkDir: () => "/tmp/workspace",
  bindSessionWorkDir: () => "/tmp/workspace",
}));
vi.mock("../media-assets.js", () => ({
  bindValidatedAssetsAuthoritative: async () => {},
  validateAssets: () => [],
}));
vi.mock("../turn-references.js", () => ({ prepareTurnReferences: () => undefined }));
vi.mock("../session-recovery.js", () => ({ ensureSessionRecovered: async () => {} }));
vi.mock("../interaction-service.js", () => ({
  interactionService: { pending: () => undefined },
}));

import { acceptRuntimeRunAuthoritative } from "../run-admission.js";

function submitted() {
  return state.submit.mock.calls[0]?.[0] as {
    run: { id: string; metadata: { runtime: { queueItem?: unknown } } };
    runtime: { queueItem?: unknown };
  };
}

it("admits a queued input through the engine with the row it releases", async () => {
  state.submit.mockResolvedValueOnce({
    run: { id: "run_q", sessionId: "s_1", status: "queued", metadata: {} },
    reused: false,
  });

  await acceptRuntimeRunAuthoritative(
    "s_1",
    { message: "queued hello" },
    "input-queue:inq_1",
    "turn",
    state.queued,
    "agent",
    undefined,
    { engine: true },
  );

  const input = submitted();
  expect(input.runtime.queueItem).toBe(state.queued);
  expect(input.run.metadata.runtime.queueItem).toBe(state.queued);
  expect(state.fork).not.toHaveBeenCalled();
});
