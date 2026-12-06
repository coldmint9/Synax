import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentSessionStore as store } from "../agentSessionStore";






const step = (id: string, index: number) => ({
  id,
  runId: "run",
  sessionId: "s",
  index,
  status: "running",
  model: "gpt",
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  durationMs: null,
}) as never;

const started = (stepId: string, index: number, fromStart = false) =>
  store.getState().applyLiveEvent({
    type: "step_started",
    stepId,
    stepIndex: index,
    step: step(stepId, index),
    ...(fromStart ? { fromStart: true } : {}),
  });
const delta = (stepId: string, text: string) =>
  store.getState().applyLiveEvent({ type: "message_delta", stepId, delta: text });

const liveText = () => {
  const live = store.getState().streamingLive;
  return (
    live.blocks
      .filter((block) => block.type === "text")
      .map((block) => (block as { content: string }).content)
      .join("") + live.pendingText
  );
};

beforeEach(() => {
  vi.useFakeTimers();
  store.setState({ ...store.getInitialState(), selectedSessionId: "s" });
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

it("does not keep a parked copy of a step whose text the replay is writing again", () => {
  started("step-latest", 2);
  delta("step-latest", "我先把共享背景的设计文档写到文件里。");
  vi.advanceTimersByTime(100);

  
  started("step-earlier", 1, true);
  started("step-latest", 2, true);
  delta("step-latest", "我先把共享背景的设计文档写到文件里。");
  vi.advanceTimersByTime(100);

  const state = store.getState();
  expect(state.streamingStepId).toBe("step-latest");
  expect(liveText()).toBe("我先把共享背景的设计文档写到文件里。");
  expect(state.streamingCompletedSteps.map((item) => item.stepId)).not.toContain("step-latest");
});
