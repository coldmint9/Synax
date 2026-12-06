import { act, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { useShellStore } from "../../../shared/state/shellStore";
import { groupActivityEntries } from "../groupActivityEntries";
import { EMPTY_STREAMING_BUFFERS } from "../streamingLiveBlocks";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";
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

const toolCall = (stepId: string) =>
  ({
    id: "t1",
    sessionId: "session",
    runId: "run",
    stepId,
    toolId: "file.read",
    category: "read",
    mutability: "read",
    inputSummary: JSON.stringify({ path: "WorkbenchHeader.tsx", actionTitle: "Show WorkbenchHeader component" }),
    outputSummary: "ok",
    status: "running",
    startedAt: "2026-01-01T00:00:10Z",
    endedAt: null,
    error: null,
  }) as ToolCallRecord;


const orphanReply = {
  id: "msg-reply",
  sessionId: "session",
  runId: "run-old",
  stepId: "step-old",
  role: "assistant",
  content: "我先定位顶部工具栏的样式实现。",
  createdAt: "2026-01-01T00:00:09Z",
  metadata: {},
} as unknown as AgentRuntimeMessage;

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

const agentEntry = (
  id: string,
  blocks: ConversationTimelineEntry extends { kind: "agent"; turn: { blocks: infer B } } ? B : never,
  finalReply?: boolean,
) =>
  ({
    kind: "agent",
    id,
    createdAt: `2026-01-01T00:00:0${id.length}Z`,
    label: "",
    ...(finalReply === undefined ? {} : { finalReply }),
    turn: {
      stepId: id,
      startedAt: "2026-01-01T00:00:09Z",
      index: 0,
      status: "completed",
      duration: null,
      completedAt: "2026-01-01T00:00:09Z",
      blocks,
    },
  }) as Extract<ConversationTimelineEntry, { kind: "agent" }>;

afterEach(() => {
  act(() => store.setState(store.getInitialState()));
});

it("never rewrites the final-reply flag of the entries it was given", () => {
  const reply = agentEntry("reply-msg", [{ type: "text", content: "reply" }], true);
  const record = agentEntry("step-2", [{ type: "tool_call", call: { id: "t", toolId: "file.read", inputSummary: "", outputSummary: "", status: "running", category: "read", duration: null, mutability: "read" } }]);

  const grouped = groupActivityEntries([reply, record]);

  expect(reply.finalReply).toBe(true);
  expect(
    grouped.some(
      (entry) => entry.kind === "agent" && entry.id.startsWith("reply-msg") && entry.finalReply,
    ),
  ).toBe(false);
});

it("drops the reply toolbar box once a record row follows the reply", () => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, sessionFoldWorkRuns: false, sessionShowThinking: false },
  }));
  store.setState({
    ...store.getInitialState(),
    selectedSessionId: session.id,
    sessions: [session],
    runs: [],
    steps: [],
    messages: [orphanReply],
    toolCalls: [],
    streamingStepId: null,
    streamingLive: EMPTY_STREAMING_BUFFERS,
  });

  const props = {
    unifiedLive: true,
    session,
    runs: [run],
    steps: [liveStep],
    messages: [orphanReply],
    toolCalls: [toolCall(liveStep.id)],
    excludeStepId: liveStep.id,
    isRunning: true,
  };
  const { container, rerender } = render(
    <SessionStaticTimeline
      unifiedLive
      session={session}
      runs={[]}
      steps={[]}
      messages={[orphanReply]}
      toolCalls={[]}
      isRunning
    />,
  );
  const replyRow = () =>
    container.querySelector<HTMLElement>(
      '[data-session-entry^="reply-msg-reply"]',
    ) ?? undefined;

  
  expect(replyRow()?.querySelectorAll(".message-action-toolbar")).toHaveLength(1);

  act(() =>
    store.setState({
      streamingStepId: liveStep.id,
      streamingLive: {
        blocks: [],
        pendingThinking: "",
        pendingText: "",
        pendingToolCalls: [toolCall(liveStep.id)],
      },
    }),
  );
  rerender(<SessionStaticTimeline {...props} />);

  
  
  expect(container.querySelector(".session-process-trigger")).not.toBeNull();
  expect(replyRow()?.querySelectorAll(".message-action-toolbar")).toHaveLength(0);
});
