import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  head: vi.fn(),
  recover: vi.fn(),
  checkpoint: vi.fn(),
  tail: vi.fn(),
  measure: vi.fn(),
}));

vi.mock("../checkpoint-service.js", () => ({
  readCheckpointHead: mocks.head,
  recoverCheckpointHead: mocks.recover,
  runSessionCheckpoint: mocks.checkpoint,
}));
vi.mock("../history-tail.js", () => ({ readHistoryTail: mocks.tail }));
vi.mock("../context-measure.js", () => ({
  measureContextPrompt: mocks.measure,
  measureWireBytes: () => ({ total: 0, media: 0, text: 0, attachments: 0 }),
}));
vi.mock("../side-chat-inherited-context.js", () => ({
  readInheritedPrimaryPrefix: async () => null,
}));
vi.mock("../session-store.js", () => ({
  agentRuntimeStore: { tryGetSession: () => null },
}));

import { prepareCheckpointContext } from "../checkpoint-projection.js";

const user = (text: string) => ({ role: "user", content: [{ type: "text", text }] });
const assistant = (text: string) => ({ role: "assistant", content: [{ type: "text", text }] });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.head.mockResolvedValue({
    revision: 20, generation: 3, latestStepId: "step-2", throughRevision: 19,
    checkpoint: null, active: null,
  });
  mocks.recover.mockResolvedValue({
    revision: 20, generation: 3, latestStepId: "step-2", throughRevision: 19,
    checkpoint: null, active: null,
  });
  mocks.measure.mockImplementation(async ({ prompt }: { prompt: unknown[] }) => {
    if (prompt.length === 0) return 100;
    if (prompt.length >= 3) return 1400;
    return 700;
  });
});

describe("degraded context projection", () => {
  it("reports a budget failure for manual compaction instead of dropping history", async () => {
    mocks.tail.mockResolvedValue({ prompt: [], tokens: 0, overflow: true });
    await expect(prepareCheckpointContext({
      sessionId: "manual-overflow", projectId: "p", systemPrompt: "Instructions", tools: [],
      budget: { contextLimit: 1200, outputReserve: 200 }, force: true,
      resolve: async message => [message],
    })).rejects.toThrow("original history retained");
    expect(mocks.tail).not.toHaveBeenCalledWith(expect.objectContaining({ fromEnd: true }));
  });

  it("keeps the session runnable when compaction cannot produce a checkpoint", async () => {
    
    mocks.tail.mockImplementation(async (call: { fromEnd?: boolean }) =>
      call.fromEnd
        ? { prompt: [user("old"), assistant("old reply"), user("latest")], tokens: 800, overflow: false, truncated: true }
        : { prompt: [], tokens: 0, overflow: true });

    const projection = await prepareCheckpointContext({
      sessionId: "degraded", projectId: "p",
      systemPrompt: "Stable instructions", tools: [],
      budget: { contextLimit: 1200, outputReserve: 200 },
      resolve: async message => [message],
    });

    expect(projection.degraded).toBe(true);
    expect(projection.compacted).toBe(false);
    expect(projection.tokens).toBeLessThanOrEqual(1000);
    expect(projection.prompt).toEqual([user("latest")]);
    
    expect(mocks.tail).toHaveBeenCalledWith(expect.objectContaining({ fromEnd: true }));
    expect(mocks.checkpoint).not.toHaveBeenCalled();
  });
});
