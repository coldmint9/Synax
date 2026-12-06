import { describe, expect, it } from "vitest";
import { applyConversationEvent } from "../conversationProjection";
import type { ConversationState } from "../conversationController";
import { materializeLiveBlocks } from "../../streamingLiveBlocks";

const session = {
  id: "s",
  status: "running",
  activeRunId: "r1",
  createdAt: "2026-01-01T00:00:00Z",
} as never;
const run = { id: "r1", sessionId: "s", status: "running" };
const step = {
  id: "step1",
  runId: "r1",
  sessionId: "s",
  index: 1,
  status: "running",
  startedAt: "2026-01-01T00:00:01Z",
  completedAt: null,
  metadata: {},
};
const call = {
  id: "tc_1",
  sessionId: "s",
  runId: "r1",
  stepId: "step1",
  toolId: "bash",
  category: "shell",
  mutability: "write",
  status: "running",
  inputSummary: '{"command":"pnpm test"}',
  outputSummary: null,
  startedAt: "2026-01-01T00:00:02Z",
  endedAt: null,
  error: null,
} as never;

function state(): ConversationState {
  return {
    sessionId: "s",
    session,
    history: {
      messages: [],
      runs: [],
      steps: [step as never],
      toolCalls: [call],
      events: [],
      permissions: [],
      sessionStats: null,
      sessionTodos: [],
      sessionInvocationUsage: null,
      cachedAt: 0,
    },
    interactions: [],
    interactionLoading: false,
    interactionError: null,
    interactionSending: false,
    loading: false,
    loadingEarlier: false,
    error: null,
    streamingStepId: "step1",
    streamingLive: {
      blocks: [],
      pendingThinking: "",
      pendingText: "",
      pendingToolCalls: [call],
    },
    streamingCompletedSteps: [],
    streamingRetry: null,
  };
}

function snapshot(liveChunks: unknown[]): never {
  return {
    type: "runtime_snapshot",
    session,
    run,
    cursor: 10,
    liveChunks,
    completedStepIds: [],
    queuedInputs: [],
    queueRevision: 0,
  } as never;
}

describe("conversation snapshot projection", () => {
  it("keeps the step that is painting when the snapshot carries no step records", () => {
    const next = applyConversationEvent(state(), snapshot([]));

    expect(next.streamingStepId).toBe("step1");
    expect(materializeLiveBlocks(next.streamingLive)).toHaveLength(1);
    expect(next.streamingCompletedSteps).toHaveLength(0);
  });

  it("hands the lane to the step the snapshot names", () => {
    const next = applyConversationEvent(
      state(),
      snapshot([{ type: "step_started", step: { ...step, id: "step2" } }]),
    );

    expect(next.streamingStepId).toBe("step2");
    expect(next.streamingLive.pendingToolCalls).toHaveLength(0);
  });

  it("keeps a tool record that arrives before its step is painted", () => {
    const next = applyConversationEvent(
      state(),
      snapshot([{ type: "tool_call", stepId: "step2", toolCall: { ...call, id: "tc_2" } }]),
    );

    expect(next.history.toolCalls.map((item) => item.id)).toContain("tc_2");
  });
});
