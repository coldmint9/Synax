import { beforeEach, expect, it, vi } from "vitest";
import { agentRuntimeApi, type QueuedInput } from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { usePendingSubmissionStore } from "../state/pendingSubmissionStore";

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    forceQueuedInput: vi.fn(),
    listInputQueue: vi.fn(async () => ({ items: [] })),
  },
}));

const item: QueuedInput = {
  id: "q1",
  message: "Do this instead",
  model: null,
  enqueuedAt: "2026-01-01T00:00:00Z",
};

beforeEach(() => {
  vi.mocked(agentRuntimeApi.forceQueuedInput).mockReset();
  vi.mocked(agentRuntimeApi.listInputQueue).mockReset();
  vi.mocked(agentRuntimeApi.listInputQueue).mockResolvedValue({ items: [] });
  usePendingSubmissionStore.setState({ items: {} });
  useAgentSessionStore.setState({
    inputQueues: { s1: [item] },
    
    loadInputQueue: vi.fn(async (sessionId: string) => {
      const { items } = await agentRuntimeApi.listInputQueue(sessionId);
      useAgentSessionStore.setState((state) => ({
        inputQueues: { ...state.inputQueues, [sessionId]: items },
      }));
    }),
  });
});

it("paints the forced message as a bubble before the host answers", async () => {
  let release!: () => void;
  vi.mocked(agentRuntimeApi.forceQueuedInput).mockReturnValue(
    new Promise((resolve) => {
      release = () => resolve({ items: [], forceInjectItemId: "q1" });
    }),
  );
  const request = useAgentSessionStore.getState().forceQueuedInput("s1", "q1");
  
  expect(usePendingSubmissionStore.getState().items.s1).toMatchObject({
    requestId: "input-queue:q1",
    message: { role: "user", content: "Do this instead" },
  });
  release();
  await request;
  expect(usePendingSubmissionStore.getState().items.s1?.requestId).toBe("input-queue:q1");
});

it("withdraws the bubble when the forced input is still queued", async () => {
  vi.mocked(agentRuntimeApi.forceQueuedInput).mockResolvedValue({
    items: [item],
    forceInjectItemId: "q1",
  });
  vi.mocked(agentRuntimeApi.listInputQueue).mockResolvedValue({ items: [item] });

  await useAgentSessionStore.getState().forceQueuedInput("s1", "q1");

  
  expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();
  expect(useAgentSessionStore.getState().inputQueues.s1).toEqual([item]);
});

it("withdraws the bubble when the host refuses the force", async () => {
  vi.mocked(agentRuntimeApi.forceQueuedInput).mockRejectedValue(new Error("busy"));
  await expect(
    useAgentSessionStore.getState().forceQueuedInput("s1", "q1"),
  ).rejects.toThrow("busy");
  expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();
});
