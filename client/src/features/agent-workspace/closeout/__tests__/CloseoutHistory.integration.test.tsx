import { render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { expect, it } from "vitest";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../../../adapters/transport/agentRuntime";
import type { CloseoutReport } from "../../../../../../packages/contracts/closeout";
import { useShellStore } from "../../../../shared/state/shellStore";
import { SessionStaticTimeline } from "../../SessionStaticTimeline";
import { EMPTY_STREAMING_BUFFERS } from "../../streamingLiveBlocks";
import { useAgentSessionStore as store } from "../../state/agentSessionStore";

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "synax",
  status: "running",
  title: "History",
  prompt: "Do the work",
  contextSnapshotId: null,
  thinkingMode: "standard",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:30Z",
  completedAt: null,
  resultSummary: null,
  blockedReason: null,
  skillIds: [],
  activeRunId: "run-2",
  pendingResumeToken: null,
  model: "test-model",
  sessionMetadata: {
    closeouts: {
      "run-1": {
        runId: "run-1",
        recap: "第一轮已完成，接下来可以继续补齐收尾。",
        ask: "先继续下一项吗？",
        steps: [
          {
            id: "s1",
            kind: "continue",
            label: "继续",
            title: "继续下一项",
            primary: true,
          },
          {
            id: "s2",
            kind: "new_session",
            label: "新会话",
            title: "在新会话中继续",
          },
        ],
        createdAt: "2026-01-01T00:00:09Z",
        decision: {
          stepId: "s1",
          kind: "continue",
          label: "继续",
          title: "继续下一项",
          at: "2026-01-01T00:00:10Z",
        },
      } satisfies CloseoutReport,
    },
  },
} as unknown as AgentSession;

const runs = [
  {
    id: "run-1",
    sessionId: "session",
    status: "completed",
    startedAt: "2026-01-01T00:00:00Z",
    completedAt: "2026-01-01T00:00:09Z",
    triggerMessageId: null,
    currentStep: 1,
    stopReason: null,
    model: "test-model",
    metadata: {},
  },
  {
    id: "run-2",
    sessionId: "session",
    status: "running",
    startedAt: "2026-01-01T00:00:20Z",
    completedAt: null,
    triggerMessageId: null,
    currentStep: 2,
    stopReason: null,
    model: "test-model",
    metadata: {},
  },
] as AgentRun[];

const steps = [
  {
    id: "step-1",
    sessionId: "session",
    runId: "run-1",
    index: 1,
    status: "completed",
    startedAt: "2026-01-01T00:00:01Z",
    completedAt: "2026-01-01T00:00:09Z",
    finishReason: "stop",
    model: "test-model",
    metadata: {},
  },
  {
    id: "step-2",
    sessionId: "session",
    runId: "run-2",
    index: 2,
    status: "running",
    startedAt: "2026-01-01T00:00:21Z",
    completedAt: null,
    finishReason: null,
    model: "test-model",
    metadata: {},
  },
] as AgentRunStep[];

const messages = [
  {
    id: "reply-1",
    sessionId: "session",
    runId: "run-1",
    stepId: "step-1",
    role: "assistant",
    content: "第一轮完成了。",
    metadata: {},
    createdAt: "2026-01-01T00:00:09Z",
  },
  {
    id: "reply-2",
    sessionId: "session",
    runId: "run-2",
    stepId: "step-2",
    role: "assistant",
    content: "继续处理中…",
    metadata: {},
    createdAt: "2026-01-01T00:00:22Z",
  },
] as AgentRuntimeMessage[];

it("keeps the decided closeout card after a new run starts", () => {
  useShellStore.setState((s) => ({
    preferences: { ...s.preferences, locale: "zh", sessionFoldWorkRuns: true },
  }));
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    sessions: [session],
    runs,
    steps,
    messages,
    toolCalls: [],
  });

  render(
    <MemoryRouter>
      <SessionStaticTimeline
        session={session}
        runs={runs}
        steps={steps}
        messages={messages}
        toolCalls={[]}
        isRunning
      />
    </MemoryRouter>,
  );

  expect(
    screen.getByText("第一轮已完成，接下来可以继续补齐收尾。"),
  ).toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "继续下一项" }),
  ).toHaveAttribute("aria-pressed", "true");
});

const reportCall: ToolCallRecord = {
  id: "closeout-call",
  sessionId: session.id,
  runId: "run-1",
  stepId: "report-step",
  toolId: "closeout.report",
  category: "task",
  mutability: "task",
  inputSummary: '{"actionTitle":"收尾并给出后续选择"}',
  outputSummary: "Closeout · 2 next steps",
  status: "completed",
  startedAt: "2026-01-01T00:00:06Z",
  endedAt: "2026-01-01T00:00:07Z",
  error: null,
};

const reportStep: AgentRunStep = {
  ...steps[0],
  id: "report-step",
  index: 2,
  startedAt: "2026-01-01T00:00:05Z",
  completedAt: "2026-01-01T00:00:07Z",
};

const recapStep: AgentRunStep = {
  ...steps[0],
  id: "recap-step",
  index: 3,
  startedAt: "2026-01-01T00:00:08Z",
};

const repeatedRecap: AgentRuntimeMessage = {
  ...messages[0],
  id: "legacy-recap",
  stepId: recapStep.id,
  content: "第一轮已经完成，可以开始下一项。",
};

it.each([
  { foldWorkRuns: true, priorReply: true },
  { foldWorkRuns: false, priorReply: false },
])("renders the closeout once without its tool or recap ($foldWorkRuns, $priorReply)", ({
  foldWorkRuns,
  priorReply,
}) => {
  const report = session.sessionMetadata?.closeouts as Record<string, CloseoutReport>;
  const settledSession: AgentSession = {
    ...session,
    status: "completed",
    activeRunId: null,
    sessionMetadata: { closeout: { ...report["run-1"], decision: undefined } },
  };
  useShellStore.setState((s) => ({
    preferences: {
      ...s.preferences, locale: "zh", sessionShowThinking: true, sessionFoldWorkRuns: foldWorkRuns,
    },
  }));

  const { container } = render(
    <MemoryRouter>
      <SessionStaticTimeline
        session={settledSession}
        runs={[runs[0]]}
        steps={[steps[0], reportStep, recapStep]}
        messages={[
          ...(priorReply ? [messages[0]] : []),
          {
            ...messages[0],
            id: "report-thought",
            stepId: reportStep.id,
            content: "整理收尾摘要。",
            metadata: { type: "thinking" },
          },
          repeatedRecap,
        ]}
        toolCalls={[reportCall]}
      />
    </MemoryRouter>,
  );

  if (priorReply) expect(screen.getByText(messages[0].content)).toBeInTheDocument();
  expect(screen.getByText(report["run-1"].recap)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "继续下一项" })).toBeEnabled();
  expect(screen.queryByText(repeatedRecap.content)).toBeNull();
  expect(container.querySelector("[data-activity-toggle]")).toBeNull();
  expect(container.querySelectorAll('[role="toolbar"]')).toHaveLength(priorReply ? 1 : 0);
});

it("keeps a streaming and parked closeout out of the transcript", () => {
  const runningSession: AgentSession = { ...session, activeRunId: "run-1" };
  const runningRun: AgentRun = { ...runs[0], status: "running", completedAt: null };
  const toolCalls = [{ ...reportCall, status: "running" as const }];
  const props = {
    session: runningSession,
    runs: [runningRun],
    steps: [reportStep, recapStep],
    messages: [],
    unifiedLive: true,
    isRunning: true,
  };
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    streamingStepId: reportStep.id,
    streamingLive: {
      ...EMPTY_STREAMING_BUFFERS,
      pendingThinking: "整理收尾摘要。",
      pendingToolCalls: toolCalls,
    },
  });
  const view = (excludeStepId: string, calls: ToolCallRecord[]) => (
    <MemoryRouter>
      <SessionStaticTimeline {...props} excludeStepId={excludeStepId} toolCalls={calls} />
    </MemoryRouter>
  );
  const { container, rerender } = render(view(reportStep.id, toolCalls));
  expect(container.querySelector("[data-activity-toggle]")).toBeNull();

  store.setState({
    streamingStepId: recapStep.id,
    streamingLive: { ...EMPTY_STREAMING_BUFFERS, pendingText: repeatedRecap.content },
    streamingCompletedSteps: [{
      stepId: reportStep.id,
      stepIndex: reportStep.index,
      runId: reportStep.runId,
      rendered: true,
      blocks: [{ type: "tool_call", call: { ...reportCall, duration: null, outputSummary: "" } }],
    }],
  });
  rerender(view(recapStep.id, [reportCall]));
  expect(screen.queryByText(repeatedRecap.content)).toBeNull();
  expect(container.querySelector("[data-activity-toggle]")).toBeNull();
  expect(screen.queryByRole("button", { name: "继续下一项" })).toBeNull();
});

it("keeps the final reply when the closeout failed to save", () => {
  render(
    <MemoryRouter>
      <SessionStaticTimeline
        session={{ ...session, sessionMetadata: {}, status: "completed" }}
        runs={[runs[0]]}
        steps={[reportStep, recapStep]}
        messages={[repeatedRecap]}
        toolCalls={[{ ...reportCall, status: "failed" }]}
      />
    </MemoryRouter>,
  );
  expect(screen.getByText(repeatedRecap.content)).toBeInTheDocument();
  expect(screen.queryByText("收尾并给出后续选择")).toBeNull();
});
