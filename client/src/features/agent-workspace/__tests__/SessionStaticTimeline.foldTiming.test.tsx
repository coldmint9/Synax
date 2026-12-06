import { act, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { EMPTY_STREAMING_BUFFERS } from "../streamingLiveBlocks";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";

vi.mock("../TimelineEntryView", () => ({
  TimelineEntryView: ({ entry }: { entry: ConversationTimelineEntry }) => (
    <section data-testid={entry.id} />
  ),
}));

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "running",
  title: "Live session",
  prompt: "Fix the bug",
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

const runningRun = {
  id: "run",
  sessionId: "session",
  status: "running",
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  triggerMessageId: "m-user",
  currentStep: 2,
  stopReason: null,
  model: "test-model",
  metadata: {},
} as AgentRun;

const settledRun = {
  ...runningRun,
  status: "completed",
  completedAt: "2026-01-01T00:00:30Z",
  stopReason: "completed",
} as AgentRun;

const stepOne = {
  id: "step-1",
  sessionId: "session",
  runId: "run",
  index: 1,
  status: "completed",
  startedAt: "2026-01-01T00:00:01Z",
  completedAt: "2026-01-01T00:00:05Z",
  finishReason: "tool-calls",
  model: "test-model",
  metadata: {},
} as unknown as AgentRunStep;

const stepAnswer = {
  id: "step-live",
  sessionId: "session",
  runId: "run",
  index: 2,
  status: "running",
  startedAt: "2026-01-01T00:00:06Z",
  completedAt: null,
  finishReason: null,
  model: "test-model",
  metadata: {},
} as unknown as AgentRunStep;

const stepAnswerSettled = {
  ...stepAnswer,
  status: "completed",
  completedAt: "2026-01-01T00:00:30Z",
} as unknown as AgentRunStep;

const userMessage = {
  id: "m-user",
  sessionId: "session",
  runId: null,
  stepId: null,
  role: "user",
  content: "跑这几个改动文件的测试。",
  metadata: {},
  createdAt: "2026-01-01T00:00:00Z",
} as AgentRuntimeMessage;

const processMessage = {
  id: "m-process",
  sessionId: "session",
  runId: "run",
  stepId: "step-1",
  role: "assistant",
  content: "先读配置，再跑一遍测试。",
  metadata: { type: "thinking" },
  createdAt: "2026-01-01T00:00:01Z",
} as AgentRuntimeMessage;

const answerMessage = {
  id: "m-answer",
  sessionId: "session",
  runId: "run",
  stepId: "step-live",
  role: "assistant",
  content: "测试已通过：tsc 与 vitest 都是绿的。",
  metadata: {},
  createdAt: "2026-01-01T00:00:07Z",
} as AgentRuntimeMessage;

const readCall = {
  id: "call-1",
  sessionId: "session",
  runId: "run",
  stepId: "step-1",
  toolId: "file.read",
  category: "read",
  mutability: "read",
  inputSummary: "vite.config.ts",
  outputSummary: "ok",
  status: "completed",
  startedAt: "2026-01-01T00:00:02Z",
  endedAt: "2026-01-01T00:00:03Z",
  error: null,
} as ToolCallRecord;

const testCall = {
  ...readCall,
  id: "call-2",
  toolId: "bash",
  category: "shell",
  stepId: "step-live",
  inputSummary: "npx vitest run",
  startedAt: "2026-01-01T00:00:08Z",
  endedAt: "2026-01-01T00:00:20Z",
};

afterEach(() => {
  act(() => store.setState(store.getInitialState()));
});

const workLogs = (container: HTMLElement) =>
  container.querySelectorAll('[data-testid^="work-log-"]');

const stepRows = (container: HTMLElement, stepId: string) =>
  container.querySelectorAll(`[data-testid^="${stepId}"]`);

it("keeps a running round expanded and folds it once the run is settled", () => {
  act(() => {
    store.setState({
      ...store.getInitialState(),
      selectedSessionId: session.id,
      sessions: [session],
      runs: [runningRun],
      steps: [stepOne],
      messages: [userMessage, processMessage],
      toolCalls: [readCall],
      streamingStepId: stepAnswer.id,
      streamingLive: EMPTY_STREAMING_BUFFERS,
    });
  });
  const props = {
    unifiedLive: true,
    session,
    runs: [runningRun],
    steps: [stepOne],
    messages: [userMessage, processMessage],
    toolCalls: [readCall],
    excludeStepId: stepAnswer.id,
    isRunning: true,
  };
  const { container, rerender } = render(<SessionStaticTimeline {...props} />);

  
  expect(stepRows(container, "step-1").length).toBeGreaterThan(0);

  const apply = store.getState().applyLiveEvent;
  
  act(() => apply({ type: "message_delta", stepId: stepAnswer.id, delta: "我先跑测试。" }));
  expect(workLogs(container)).toHaveLength(0);

  
  act(() =>
    apply({
      type: "tool_call",
      stepId: stepAnswer.id,
      toolCall: { ...testCall, status: "running", endedAt: null },
    }),
  );
  expect(workLogs(container)).toHaveLength(0);
  expect(stepRows(container, "step-1").length).toBeGreaterThan(0);

  act(() => apply({ type: "message_delta", stepId: stepAnswer.id, delta: "测试已通过。" }));
  expect(workLogs(container)).toHaveLength(0);
  expect(stepRows(container, "step-live").length).toBeGreaterThan(0);

  
  rerender(
    <SessionStaticTimeline
      {...props}
      session={{ ...session, status: "completed", activeRunId: null }}
      runs={[settledRun]}
      steps={[stepOne, stepAnswerSettled]}
      messages={[userMessage, processMessage, answerMessage]}
      toolCalls={[readCall, { ...testCall, status: "completed" }]}
      excludeStepId={null}
      isRunning={false}
    />,
  );
  expect(workLogs(container)).toHaveLength(1);
  
  expect(stepRows(container, "step-live").length).toBeGreaterThan(0);
  expect(container.querySelector('[data-testid="step-live-answer"]')).toBeNull();
});
