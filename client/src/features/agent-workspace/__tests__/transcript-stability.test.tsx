import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { ConversationActivityGroup } from "../ConversationActivityGroup";
import { TranscriptSessionProvider } from "../SessionTranscriptContext";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { EMPTY_STREAMING_BUFFERS } from "../streamingLiveBlocks";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";
import type { ToolCallView, TurnContentBlock } from "../buildInterleavedTurns";
import type {
  AgentRun,
  AgentRuntimeMessage,
  AgentSession,
  AgentRunStep,
} from "../../../adapters/transport/agentRuntime";













vi.mock("../TimelineEntryView", () => ({
  TimelineEntryView: ({ entry }: { entry: ConversationTimelineEntry }) => (
    <section
      data-row-id={entry.id}
      data-row-kind={entry.kind}
      data-stream-step-id={entry.kind === "agent" ? entry.turn.stepId : undefined}
      data-row-text={entry.kind === "agent" ? JSON.stringify(entry.turn.blocks) : undefined}
    />
  ),
}));

const SESSION_ID = "stability";

const history = {
  id: "history",
  sessionId: SESSION_ID,
  role: "user",
  content: "History",
  createdAt: "2026-01-01T00:00:00Z",
} as AgentRuntimeMessage;

const run = {
  id: "run",
  sessionId: SESSION_ID,
  status: "running",
  startedAt: "2026-01-01T00:00:00Z",
  completedAt: null,
  triggerMessageId: "history",
  currentStep: 1,
  stopReason: null,
  model: "test-model",
  metadata: {},
} as AgentRun;

function session(status: AgentSession["status"]): AgentSession {
  return {
    id: SESSION_ID,
    projectId: "project",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "planner",
    status,
    title: "Stability",
    prompt: "History",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: status === "running" ? "run" : null,
    pendingResumeToken: null,
    model: "test-model",
  } as AgentSession;
}



const baseProps = {
  unifiedLive: true,
  runs: [run],
  steps: [] as AgentRunStep[],
  messages: [history],
  toolCalls: [],
};

function cache(epoch = 1, revision = 1) {
  return {
    [SESSION_ID]: {
      runs: [],
      steps: [],
      messages: [history],
      toolCalls: [],
      events: [],
      permissions: [],
      sessionStats: null,
      sessionTodos: [],
      sessionInvocationUsage: null,
      cachedAt: 0,
      historyWindow: {
        revision,
        epoch,
        hasEarlier: false,
        latest: true,
        detailsTruncated: false,
      },
    },
  };
}


function entryIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-session-entry]")].map(
    (node) => node.getAttribute("data-session-entry") ?? "",
  );
}


function stepIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll("[data-stream-step-id]")].map(
    (node) => node.getAttribute("data-stream-step-id") ?? "",
  );
}

function stepRowNode(container: HTMLElement, stepId: string): Element | null {
  return container.querySelector(`[data-stream-step-id="${stepId}"]`);
}

beforeEach(() => {
  store.setState(store.getInitialState());
  store.setState({ sessionDetailCache: cache() });
});

afterEach(() => {
  act(() => store.setState(store.getInitialState()));
});


describe.skip("transcript rows follow output, not session status", () => {
  it("keeps the streaming row when the run is interrupted before history lands", () => {
    act(() =>
      store.setState({
        streamingStepId: "step-live",
        streamingLive: {
          ...EMPTY_STREAMING_BUFFERS,
          pendingText: "Answer in flight",
        },
      }),
    );
    const { container, rerender } = render(
      <SessionStaticTimeline
        {...baseProps}
        session={session("running")}
        isRunning
        excludeStepId="step-live"
      />,
    );
    const before = stepIds(container);
    expect(before).toContain("step-live");
    const liveRow = stepRowNode(container, "step-live");

    
    act(() =>
      store.setState({
        streamingStepId: null,
        streamingLive: EMPTY_STREAMING_BUFFERS,
      }),
    );
    rerender(
      <SessionStaticTimeline
        {...baseProps}
        session={session("interrupted")}
        isRunning={false}
        excludeStepId={null}
      />,
    );

    expect(stepIds(container)).toEqual(before);
    
    expect(liveRow).not.toBeNull();
    expect(stepRowNode(container, "step-live")).not.toBeNull();
    expect(
      stepRowNode(container, "step-live")?.getAttribute("data-row-text"),
    ).toContain("Answer in flight");
  });

  it("keeps the streaming row when the run is paused", () => {
    act(() =>
      store.setState({
        streamingStepId: "step-paused",
        streamingLive: {
          ...EMPTY_STREAMING_BUFFERS,
          pendingThinking: "Still reasoning",
        },
      }),
    );
    const { container, rerender } = render(
      <SessionStaticTimeline
        {...baseProps}
        session={session("running")}
        isRunning
        excludeStepId="step-paused"
      />,
    );
    const before = stepIds(container);
    expect(before).toContain("step-paused");
    const liveRow = stepRowNode(container, "step-paused");

    act(() =>
      store.setState({
        streamingStepId: null,
        streamingLive: EMPTY_STREAMING_BUFFERS,
      }),
    );
    rerender(
      <SessionStaticTimeline
        {...baseProps}
        session={session("interrupted")}
        isRunning={false}
        excludeStepId={null}
      />,
    );

    expect(stepIds(container)).toEqual(before);
    expect(liveRow).not.toBeNull();
    expect(stepRowNode(container, "step-paused")).not.toBeNull();
    expect(
      stepRowNode(container, "step-paused")?.getAttribute("data-row-text"),
    ).toContain("Still reasoning");
  });

  it("keeps the finished output when a queued input takes over the stream", () => {
    act(() =>
      store.setState({
        streamingStepId: "step-first",
        streamingLive: {
          ...EMPTY_STREAMING_BUFFERS,
          pendingText: "First answer",
        },
      }),
    );
    const { container, rerender } = render(
      <SessionStaticTimeline
        {...baseProps}
        session={session("running")}
        isRunning
        excludeStepId="step-first"
      />,
    );
    const before = stepIds(container);
    expect(before).toContain("step-first");
    const firstRow = stepRowNode(container, "step-first");

    
    act(() =>
      store.setState({
        streamingStepId: "step-second",
        streamingLive: {
          ...EMPTY_STREAMING_BUFFERS,
          pendingText: "Second answer",
        },
      }),
    );
    rerender(
      <SessionStaticTimeline
        {...baseProps}
        session={session("running")}
        isRunning
        excludeStepId="step-second"
      />,
    );

    expect(stepIds(container)).toContain("step-first");
    expect(firstRow).not.toBeNull();
    expect(
      stepRowNode(container, "step-first")?.getAttribute("data-row-text"),
    ).toContain("First answer");
  });
});

function toolCall(id: string): ToolCallView {
  return {
    id,
    toolId: "bash",
    inputSummary: "pnpm test",
    outputSummary: "",
    status: "running",
    category: "shell",
    duration: null,
    mutability: "read",
  };
}

describe("activity disclosure geometry", () => {
  it("keeps the reader's choice when a history refresh bumps the epoch", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: toolCall("tc_epoch") },
    ];
    
    const rememberKey = `epoch-${Date.now()}`;
    const { container } = render(
      <TranscriptSessionProvider sessionId={SESSION_ID}>
        <ConversationActivityGroup
          blocks={blocks}
          working
          streaming
          rememberKey={rememberKey}
        />
      </TranscriptSessionProvider>,
    );
    const trigger = () =>
      container.querySelector<HTMLElement>(".session-process-trigger")!;
    expect(trigger()).toHaveAttribute("aria-expanded", "false");

    fireEvent.click(trigger());
    expect(trigger()).toHaveAttribute("aria-expanded", "true");

    act(() => store.setState({ sessionDetailCache: cache(2, 2) }));

    expect(trigger()).toHaveAttribute("aria-expanded", "true");
  });
});
