import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { TimelineEntryView } from "../TimelineEntryView";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { EMPTY_STREAMING_BUFFERS } from "../streamingLiveBlocks";
import { useShellStore } from "../../../shared/state/shellStore";
import type {
  AgentRun,
  AgentRunStep,
  AgentSession,
  ToolCallRecord,
} from "../../../adapters/transport/agentRuntime";

vi.mock("../SubagentControls", () => ({ SubagentControls: () => null }));

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "running",
  title: "Delegating session",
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

const decompChild = {
  id: "child-1",
  projectId: "project",
  parentSessionId: "session",
  childSessionIds: [],
  nodeId: null,
  profileId: "subagent",
  status: "running",
  title: "",
  prompt: "筛查前端组件的改动面",
  contextSnapshotId: null,
  thinkingMode: "standard",
  createdAt: "2026-01-01T00:00:12Z",
  updatedAt: "2026-01-01T00:00:12Z",
  completedAt: null,
  resultSummary: null,
  blockedReason: null,
  skillIds: [],
  activeRunId: null,
  pendingResumeToken: null,
  model: "test-model",
  sessionMetadata: { subagentName: "前哨", roleName: "审查员" },
} as unknown as AgentSession;

function delegateCall(
  status: ToolCallRecord["status"],
  overrides: Partial<ToolCallRecord> = {},
): ToolCallRecord {
  return {
    id: "call-delegate",
    sessionId: "session",
    runId: "run",
    stepId: liveStep.id,
    toolId: "subagent.delegate",
    category: "task",
    mutability: "task",
    inputSummary: "筛查前端组件的改动面",
    outputSummary: status === "completed" ? "子代理已完成筛查" : null,
    status,
    startedAt: "2026-01-01T00:00:11Z",
    endedAt: status === "completed" ? "2026-01-01T00:00:30Z" : null,
    error: null,
    ...overrides,
  } as ToolCallRecord;
}

const props = {
  unifiedLive: true,
  session,
  runs: [run],
  steps: [liveStep],
  messages: [],
  toolCalls: [],
  excludeStepId: liveStep.id,
  isRunning: true,
};

afterEach(() => {
  cleanup();
  act(() => store.setState(store.getInitialState()));
});

function renderLive(childSessions?: AgentSession[]) {
  act(() => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "zh" },
    }));
    store.setState({
      ...store.getInitialState(),
      selectedSessionId: session.id,
      sessions: [session],
      runs: [run],
      steps: [liveStep],
      streamingStepId: liveStep.id,
      streamingLive: EMPTY_STREAMING_BUFFERS,
    });
  });
  act(() =>
    store.getState().applyLiveEvent({
      type: "tool_call",
      stepId: liveStep.id,
      toolCall: delegateCall("running"),
    }),
  );
  return render(<SessionStaticTimeline {...props} childSessions={childSessions} />);
}

it("renders an interactive card for a delegation running in the live step", () => {
  const { container } = renderLive([decompChild]);
  const card = container.querySelector(".subagent-task-card");
  expect(card).not.toBeNull();
  expect(card).toHaveTextContent("筛查前端组件的改动面");
  
  expect(card).toHaveTextContent("前哨");
  expect(
    card?.querySelector('[aria-expanded="false"]'),
  ).not.toBeNull();
});

it("renders the card the moment the delegation starts, before its child is read", () => {
  const { container } = renderLive();
  const card = container.querySelector(".subagent-task-card");
  expect(card).not.toBeNull();
  expect(card).toHaveAttribute("data-pending", "true");
  
  expect(card).toHaveTextContent("筛查前端组件的改动面");
  
  expect(card?.querySelector(".subagent-task-toggle")).toBeNull();
});

it("keeps a background delegation card after its start call settles before the child is read", () => {
  act(() => {
    store.setState({
      ...store.getInitialState(),
      selectedSessionId: session.id,
      sessions: [session],
      runs: [run],
      steps: [liveStep],
      streamingStepId: liveStep.id,
      streamingLive: EMPTY_STREAMING_BUFFERS,
    });
  });
  act(() =>
    store.getState().applyLiveEvent({
      type: "tool_call",
      stepId: liveStep.id,
      toolCall: delegateCall("completed", {
        id: "call-lifecycle",
        toolId: "subagent.lifecycle",
        inputRef: { action: "start", prompt: "调查 super mode 服务" },
        outputRef: { childSessionId: "child-not-read" },
      }),
    }),
  );

  const { container } = render(
    <SessionStaticTimeline {...props} childSessions={undefined} />,
  );
  const card = container.querySelector(".subagent-task-card");
  expect(card).not.toBeNull();
  expect(card).toHaveAttribute("data-pending", "true");
  expect(card).toHaveTextContent("调查 super mode 服务");
  
  const rows = container.querySelectorAll(
    ".session-flow-content > .session-flow-entry",
  );
  expect(rows[rows.length - 1]?.querySelector(".subagent-task-card")).toBe(card);
});

it("renders a delegation row as a visible card outside the work log", () => {
  const entry = {
    id: "delegations:step",
    kind: "delegations",
    createdAt: "2026-01-01T00:00:12Z",
    label: "",
    blocks: [{ type: "sub_session", session: decompChild }],
  } as ConversationTimelineEntry;
  const { container } = render(<TimelineEntryView entry={entry} />);
  const card = container.querySelector(".subagent-task-card");
  expect(card).not.toBeNull();
  expect(card).toHaveTextContent("前哨");
});

it("hands the provisional card over to the child card without duplicating it", () => {
  const { container, rerender } = renderLive();
  expect(container.querySelectorAll(".subagent-task-card")).toHaveLength(1);

  rerender(<SessionStaticTimeline {...props} childSessions={[decompChild]} />);

  const cards = container.querySelectorAll(".subagent-task-card");
  expect(cards).toHaveLength(1);
  expect(cards[0]).not.toHaveAttribute("data-pending");
  expect(cards[0]).toHaveTextContent("前哨");
  expect(cards[0]?.querySelector(".subagent-task-toggle")).not.toBeNull();
});

it("keeps one card when the same child is present in history and the live step", () => {
  const historyStep = {
    ...liveStep,
    id: "step-history",
    index: 1,
    status: "completed",
    startedAt: "2026-01-01T00:00:01Z",
    completedAt: "2026-01-01T00:00:30Z",
  } as AgentRunStep;
  const historyCall = delegateCall("completed", {
    id: "call-history",
    stepId: historyStep.id,
    outputRef: { childSessionId: decompChild.id },
    startedAt: "2026-01-01T00:00:02Z",
    endedAt: "2026-01-01T00:00:20Z",
  });
  const liveCall = delegateCall("running", {
    outputRef: { childSessionId: decompChild.id },
  });

  act(() => {
    store.setState({
      ...store.getInitialState(),
      selectedSessionId: session.id,
      sessions: [session],
      runs: [run],
      steps: [historyStep, liveStep],
      streamingStepId: liveStep.id,
      streamingLive: EMPTY_STREAMING_BUFFERS,
    });
    store.getState().applyLiveEvent({
      type: "tool_call",
      stepId: liveStep.id,
      toolCall: liveCall,
    });
  });

  const { container } = render(
    <SessionStaticTimeline
      {...props}
      steps={[historyStep, liveStep]}
      toolCalls={[historyCall]}
      childSessions={[decompChild]}
    />,
  );

  const cards = container.querySelectorAll(".subagent-task-card");
  expect(cards).toHaveLength(1);
  expect(cards[0]).not.toHaveAttribute("data-pending");
  expect(cards[0]).toHaveTextContent("前哨");
});
