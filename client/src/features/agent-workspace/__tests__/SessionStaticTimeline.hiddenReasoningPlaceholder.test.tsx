import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { EMPTY_STREAMING_BUFFERS } from "../streamingLiveBlocks";
import { useShellStore } from "../../../shared/state/shellStore";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "running",
  title: "Live session",
  prompt: "Draw the boat",
  contextSnapshotId: null,
  thinkingMode: "standard",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  resultSummary: null,
  blockedReason: null,
  skillIds: [],
  activeRunId: "run",
  pendingResumeToken: null,
  model: "test-model",
} as AgentSession;

const run = {
  id: "run",
  sessionId: "session",
  status: "running",
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  triggerMessageId: null,
  currentStep: 2,
  stopReason: null,
  model: "test-model",
  metadata: {},
} as AgentRun;

const liveStep = {
  id: "step-live",
  sessionId: "session",
  runId: "run",
  index: 2,
  status: "running",
  startedAt: "2026-01-01T00:00:10Z",
  completedAt: null,
  finishReason: null,
  model: "test-model",
  metadata: {},
} as unknown as AgentRunStep;

const toolCall = {
  id: "t1",
  sessionId: "session",
  runId: "run",
  stepId: "step-live",
  toolId: "file.read",
  category: "read",
  mutability: "read",
  inputSummary: "README.md",
  outputSummary: "ok",
  status: "running",
  startedAt: "2026-01-01T00:00:10Z",
  endedAt: null,
  error: null,
} as ToolCallRecord;

const previousStep = {
  ...liveStep,
  id: "step-prev",
  index: 1,
  status: "completed",
  startedAt: "2026-01-01T00:00:05Z",
  completedAt: "2026-01-01T00:00:09Z",
} as unknown as AgentRunStep;

const previousReply = {
  id: "message-prev",
  sessionId: "session",
  runId: "run",
  stepId: previousStep.id,
  role: "assistant",
  content: "上一轮的回答",
  metadata: {},
  createdAt: "2026-01-01T00:00:09Z",
} as AgentRuntimeMessage;

const DELTA_FLUSH_MS = 80;
const advance = (totalMs: number) => {
  for (let elapsed = 0; elapsed < totalMs; elapsed += 40)
    act(() => vi.advanceTimersByTime(Math.min(40, totalMs - elapsed)));
};

function renderLive(showThinking: boolean, isRunning = true) {
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, sessionShowThinking: showThinking } }));
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    sessions: [session],
    runs: [run],
    steps: [liveStep],
    streamingStepId: liveStep.id,
    streamingLive: EMPTY_STREAMING_BUFFERS,
  });
  const view = render(
    <SessionStaticTimeline
      unifiedLive
      session={session}
      runs={[run]}
      steps={liveStep.status === "running" ? [liveStep] : [{ ...liveStep, status: "completed" }]}
      messages={[]}
      toolCalls={[]}
      excludeStepId={liveStep.id}
      isRunning={isRunning}
    />,
  );
  const apply = (
    delta:
      | { type: "thought_delta" | "message_delta"; delta: string }
      | { type: "tool_call"; toolCall?: ToolCallRecord },
  ) =>
    act(() => store.getState().applyLiveEvent(
      delta.type === "tool_call"
        ? { type: "tool_call", stepId: liveStep.id, toolCall: delta.toolCall ?? toolCall }
        : { ...delta, stepId: liveStep.id },
    ));
  return {
    view,
    apply,
    indicator: () => view.container.querySelectorAll('[data-testid="thinking-indicator"]'),
    line: () => view.container.querySelectorAll('[data-testid="live-thinking-line"]'),
  };
}

afterEach(() => {
  act(() => store.setState(store.getInitialState()));
  vi.useRealTimers();
});

it.each([false, true])("keeps the thought out of the lane (thinking shown: %s)", (showThinking) => {
  vi.useFakeTimers();
  const { apply, indicator, line, view } = renderLive(showThinking);
  apply({ type: "thought_delta", delta: "先确认结构。" });
  advance(DELTA_FLUSH_MS);
  
  expect(line()).toHaveLength(0);
  expect(indicator()).toHaveLength(showThinking ? 0 : 1);
  if (!showThinking) {
    expect(indicator()[0]).toHaveTextContent("正在思考");
    expect(view.container).not.toHaveTextContent("先确认结构");
  }

  apply({ type: "message_delta", delta: "我先说一句正文。" });
  advance(DELTA_FLUSH_MS);
  expect(view.container).toHaveTextContent("我先说一句正文。");
  expect(indicator()).toHaveLength(0);
});

it("holds one status while the thought keeps arriving", () => {
  vi.useFakeTimers();
  const { apply, indicator } = renderLive(false);
  apply({ type: "thought_delta", delta: "先确认结构。" });
  advance(DELTA_FLUSH_MS);
  expect(indicator()).toHaveLength(1);
  apply({ type: "thought_delta", delta: "继续推演画面。" });
  advance(400);
  expect(indicator()).toHaveLength(1);
  expect(indicator()[0]).toHaveTextContent("正在思考");
});

it.each([false, true])(
  "keeps the status as the only stand-in for a thought behind the first reply token (thinking shown: %s)",
  (showThinking) => {
    vi.useFakeTimers();
    const { apply, indicator, line } = renderLive(showThinking);
    apply({ type: "thought_delta", delta: "先确认结构。" });
    advance(DELTA_FLUSH_MS);
    apply({ type: "message_delta", delta: "我先说一句正文。" });
    advance(DELTA_FLUSH_MS);
    expect(line()).toHaveLength(0);

    
    apply({ type: "thought_delta", delta: "再核对入口。" });
    advance(400);
    expect(line()).toHaveLength(0);
    expect(indicator()).toHaveLength(showThinking ? 0 : 1);
  },
);

it("keeps the status only when the step already shows reply text from its snapshot", () => {
  vi.useFakeTimers();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, sessionShowThinking: false } }));
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    sessions: [session],
    runs: [run],
    steps: [liveStep],
    streamingStepId: liveStep.id,
    streamingLive: EMPTY_STREAMING_BUFFERS,
    
    streamingCompletedSteps: [
      {
        stepId: liveStep.id,
        stepIndex: liveStep.index,
        blocks: [{ type: "text", content: "我先说一句正文。" }],
      },
    ],
  });
  const { container } = render(
    <SessionStaticTimeline
      unifiedLive
      session={session}
      runs={[run]}
      steps={[liveStep]}
      messages={[]}
      toolCalls={[]}
      excludeStepId={liveStep.id}
      isRunning
    />,
  );
  act(() => store.getState().applyLiveEvent({
    type: "thought_delta",
    stepId: liveStep.id,
    delta: "再核对入口。",
  }));
  advance(400);
  expect(container.querySelectorAll('[data-testid="live-thinking-line"]')).toHaveLength(0);
  expect(container.querySelectorAll('[data-testid="thinking-indicator"]')).toHaveLength(1);
});

it.each([false, true])("hands the lane to a long tool chain (thinking shown: %s)", (showThinking) => {
  vi.useFakeTimers();
  const { apply, indicator, line } = renderLive(showThinking);
  for (const id of ["t1", "t2", "t3"])
    apply({ type: "tool_call", toolCall: { ...toolCall, id } });
  apply({ type: "thought_delta", delta: "再想一下。" });
  advance(DELTA_FLUSH_MS);
  expect(line()).toHaveLength(0);
  
  expect(indicator()).toHaveLength(0);
});

it("keeps the thinking status on the live step instead of repeating it above", () => {
  vi.useFakeTimers();
  useShellStore.setState((s) => ({ preferences: { ...s.preferences, sessionShowThinking: false } }));
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    sessions: [session],
    runs: [run],
    steps: [previousStep, liveStep],
    streamingStepId: liveStep.id,
    streamingLive: EMPTY_STREAMING_BUFFERS,
  });
  const { container } = render(
    <SessionStaticTimeline
      unifiedLive
      session={session}
      runs={[run]}
      steps={[previousStep, liveStep]}
      messages={[previousReply]}
      toolCalls={[]}
      excludeStepId={liveStep.id}
      isRunning
    />,
  );
  act(() => store.getState().applyLiveEvent({
    type: "thought_delta",
    stepId: liveStep.id,
    delta: "先确认结构。",
  }));
  advance(DELTA_FLUSH_MS);

  
  const statuses = container.querySelectorAll('[data-testid="thinking-indicator"]');
  expect(statuses).toHaveLength(1);
  expect(statuses[0].closest("[data-stream-step-id]")).toHaveAttribute(
    "data-stream-step-id",
    liveStep.id,
  );
});

it("says nothing while a live step has not produced any output yet", () => {
  vi.useFakeTimers();
  const { indicator, line } = renderLive(false);
  expect(line()).toHaveLength(0);
  expect(indicator()).toHaveLength(0);
});

it("leaves nothing behind once the thought settles", () => {
  vi.useFakeTimers();
  const visible = renderLive(true);
  visible.apply({ type: "thought_delta", delta: "先确认结构。" });
  visible.apply({ type: "message_delta", delta: "我先说一句正文。" });
  advance(DELTA_FLUSH_MS);
  expect(visible.line()).toHaveLength(0);
  expect(visible.indicator()).toHaveLength(0);
  expect(visible.view.container.querySelector(".session-process-trigger")).not.toBeNull();
  visible.view.unmount();

  const settled = renderLive(false, false);
  settled.apply({ type: "thought_delta", delta: "先确认结构。" });
  settled.apply({ type: "message_delta", delta: "我先说一句正文。" });
  advance(DELTA_FLUSH_MS);
  expect(settled.line()).toHaveLength(0);
  expect(settled.indicator()).toHaveLength(0);
});
