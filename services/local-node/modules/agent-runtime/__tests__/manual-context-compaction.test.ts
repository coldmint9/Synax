import { beforeEach, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  session: {
    id: "s_1",
    projectId: "p_1",
    prompt: "do work",
    status: "completed",
    sessionMetadata: {},
    reasoningEffort: undefined as string | undefined,
    thinkingMode: undefined as string | undefined,
  },
  runs: [] as Array<{ status: string }>,
  hydrated: 0,
  flushed: 0,
  prepared: 0,
  control: vi.fn(),
  emit: vi.fn(),
  notice: vi.fn(),
  select: vi.fn(),
  prepare: vi.fn(),
}));

vi.mock("../session-store.js", () => ({
  agentRuntimeStore: {
    getSession: () => state.session,
    listRuns: () => state.runs,
    hydrateExecutionSession: async () => {
      state.hydrated += 1;
    },
    flushSession: async () => {
      state.flushed += 1;
    },
  },
}));
vi.mock("../backends/backend-binding.js", () => ({
  resolveSessionBackend: () => ({ id: "native" }),
}));
vi.mock("../backends/compaction-model.js", () => ({
  resolveCompactionModelRef: (_sessionId: string, requested?: string) =>
    requested ?? "provider/model",
}));
vi.mock("../native-step-context.js", () => ({
  buildNativeStepContext: async () => ({
    systemPrompt: "system",
    runtimeSections: [],
    tools: [],
  }),
}));
vi.mock("../checkpoint-projection.js", () => ({
  prepareCheckpointContext: state.prepare,
}));
vi.mock("../checkpoint-service.js", () => ({
  publishCheckpointState: state.emit,
  persistCheckpointNotice: state.notice,
}));
vi.mock("../runtime-recovery.js", () => ({ currentRuntimeHostId: () => "fixture-host" }));
vi.mock("../sidecar/runtime-session-control.js", () => ({
  runtimeSessionControl: { controlCommand: state.control },
}));
vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => ({
  resolveGatewaySelection: state.select,
}));
vi.mock("../../../infrastructure/llm-runtime/resolver.js", () => ({
  modelIdFromRef: () => "model_1",
}));
vi.mock("../../../infrastructure/llm-runtime/model-output-limits.js", () => ({
  resolveOutputReserve: () => 8192,
}));
vi.mock("../../../infrastructure/llm-runtime/thinking-mode-strategy.js", () => ({
  mapThinkingModeToReasoningEffort: () => "medium",
}));

import { startManualContextCompaction } from "../manual-context-compaction.js";

beforeEach(() => {
  vi.resetAllMocks();
  state.runs = [];
  state.hydrated = 0;
  state.flushed = 0;
  state.prepared = 0;
  state.select.mockResolvedValue({
    apiFormat: "openai", providerId: "provider_1", modelId: "model_1",
    model: "provider/model", modelDef: { contextLimit: 200_000 },
  });
  state.prepare.mockImplementation(async ({ manual }) => {
    state.prepared += 1;
    const common = { id: `context:${manual.runId}`, startedAt: manual.startedAt, requestId: null };
    manual.onState({ ...common, status: "running", progress: 40 });
    manual.onState({ ...common, status: "completed", compacted: true, compressedTokens: 200 });
    return { compacted: true, originalTokens: 1000, tokens: 200, prompt: [{ role: "user" }] };
  });
});

it("accepts the request and compacts in the background", async () => {
  expect(startManualContextCompaction("s_1", "provider/model")).toEqual({
    accepted: true,
    status: "compacting",
  });
  expect(state.emit).toHaveBeenCalledWith("s_1", expect.objectContaining({ status: "running" }));
  expect(state.hydrated).toBe(0);
  await vi.waitFor(() => expect(state.emit).toHaveBeenLastCalledWith("s_1", expect.objectContaining({
    status: "completed", compacted: true, compressedTokens: 200,
  })));
  expect(state.hydrated).toBe(1);
  expect(state.flushed).toBe(1);
  const ownerId = state.emit.mock.calls[0][1].id;
  expect(state.control.mock.calls.map(([entry]) => entry.operation)).toEqual(["compaction_lock", "compaction_unlock"]);
  expect(state.control.mock.calls.every(([entry]) => entry.payload.ownerId === ownerId)).toBe(true);
  expect(state.control.mock.calls[1][0].payload.estimate).toMatchObject({
    modelRef: "provider/model", total: 200, limit: 200_000,
  });
  expect(state.emit.mock.calls.at(-1)?.[1].estimate).toEqual(state.control.mock.calls[1][0].payload.estimate);
  expect(state.control.mock.invocationCallOrder[0]).toBeLessThan(state.prepare.mock.invocationCallOrder[0]);
  expect(state.control.mock.invocationCallOrder[1]).toBeLessThan(state.emit.mock.invocationCallOrder.at(-1)!);
});

it("shares one background compaction per session", async () => {
  startManualContextCompaction("s_1");
  startManualContextCompaction("s_1");
  await vi.waitFor(() => expect(state.emit.mock.calls.at(-1)?.[1].status).toBe("completed"));
  expect(state.prepared).toBe(1);
  expect(state.hydrated).toBe(1);
});

it("persists a failure that happens before history compaction begins", async () => {
  state.select.mockRejectedValueOnce(new Error("Summary model unavailable"));
  startManualContextCompaction("s_1");
  await vi.waitFor(() => expect(state.emit).toHaveBeenLastCalledWith("s_1", expect.objectContaining({
    id: state.emit.mock.calls[0][1].id, status: "failed", error: "Summary model unavailable",
  })));
  expect(state.notice).toHaveBeenCalledWith("s_1", state.emit.mock.calls.at(-1)![1]);
  expect(state.control.mock.calls.at(-1)![0].operation).toBe("compaction_unlock");
  expect(state.prepare).not.toHaveBeenCalled();
});

it("settles a request with no compressible history", async () => {
  state.prepare.mockResolvedValueOnce({ compacted: false, originalTokens: 10, tokens: 10, prompt: [] });
  startManualContextCompaction("s_1");
  await vi.waitFor(() => expect(state.emit).toHaveBeenLastCalledWith("s_1", expect.objectContaining({
    id: state.emit.mock.calls[0][1].id, status: "completed", compacted: false,
  })));
  expect(state.notice).toHaveBeenCalledWith("s_1", state.emit.mock.calls.at(-1)![1]);
});

it("refuses while the session still has an active run", () => {
  state.runs = [{ status: "running" }];
  expect(() => startManualContextCompaction("s_1")).toThrow(
    /Wait for the current run/,
  );
});
