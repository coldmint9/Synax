import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentSessionStore as store } from "../agentSessionStore";






const start = (stepId: string) => {
  store.getState().applyLiveEvent({
    type: "step_started",
    stepId,
    stepIndex: 1,
    step: {
      id: stepId,
      runId: "run",
      index: 1,
      status: "running",
      model: "gpt",
      startedAt: "2026-01-01T00:00:00Z",
      completedAt: null,
      durationMs: null,
    } as never,
  });
};
const delta = (text: string) =>
  store.getState().applyLiveEvent({ type: "message_delta", stepId: "step", delta: text });


const frame = () => {
  const state = store.getState();
  return {
    streamingStepId: state.streamingStepId,
    liveBlocks: state.streamingLive.blocks.length + (state.streamingLive.pendingText ? 1 : 0),
    snapshotIds: state.streamingCompletedSteps.map((step) => step.stepId),
  };
};

beforeEach(() => {
  vi.useFakeTimers();
  store.setState({ ...store.getInitialState(), selectedSessionId: "s" });
  start("step");
});

afterEach(() => {
  store.getState().applyLiveEvent({
    type: "runtime_state",
    sessionId: "s",
    patch: {},
    reset: true,
    refresh: false,
  });
  store.setState(store.getInitialState());
  vi.useRealTimers();
});

it("restarts the live buffer when the run stream replays the step from its first record", () => {
  delta("我按模块把修复拆给 4 个 opus 子代理");
  vi.advanceTimersByTime(100);
  store.getState().applyLiveEvent({
    type: "step_started",
    stepId: "step",
    stepIndex: 1,
    fromStart: true,
  });
  delta("我按模块把修复拆给 4 个 opus 子代理");
  vi.advanceTimersByTime(100);

  const live = store.getState().streamingLive;
  const text = live.blocks
    .filter((block) => block.type === "text")
    .map((block) => (block as { content: string }).content)
    .join("") + live.pendingText;
  expect(text).toBe("我按模块把修复拆给 4 个 opus 子代理");
  expect(frame().snapshotIds).toEqual([]);
});

it("keeps the running turn visible when the same step is announced again", () => {
  delta("Partial answer");
  vi.advanceTimersByTime(100);
  expect(frame().liveBlocks).toBe(1);

  
  start("step");

  const during = frame();
  
  expect(during).toMatchObject({
    streamingStepId: "step",
    liveBlocks: 1,
    snapshotIds: [],
  });
});
