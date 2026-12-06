import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentRun, AgentRuntimeMessage } from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { usePendingSubmissionStore } from "../state/pendingSubmissionStore";
import { SessionTranscript } from "../SessionTranscript";

const { scrollToBottom, conversationProps } = vi.hoisted(() => ({
  scrollToBottom: vi.fn(),
  conversationProps: { current: null as any },
}));

vi.mock("../useTranscriptScroll", () => ({
  useTranscriptScroll: vi.fn(() => ({ scrollToBottom })),
}));
vi.mock("../../../adapters/transport/sessionLiveClient", () => ({
  ensureSessionLiveSubscription: vi.fn(),
  releaseSessionLiveSubscription: vi.fn(),
}));
vi.mock("../SessionNavigationPanel", () => ({
  SessionNavigationPanel: () => null,
}));
vi.mock("../AgentConversationView", () => ({
  AgentConversationView: (props: any) => {
    conversationProps.current = props;
    return (
      <>
        {props.messages.map((message: any) => (
          <p key={message.id}>{message.content}</p>
        ))}
        {props.liveTurn}
      </>
    );
  },
}));

const run: AgentRun = {
  id: "run-1",
  sessionId: "s1",
  status: "queued",
  startedAt: "",
  completedAt: null,
  triggerMessageId: null,
  currentStep: 0,
  stopReason: null,
  model: null,
  metadata: {},
};

function beginPending(requestId: string) {
  const message: AgentRuntimeMessage = {
    id: `pending-${requestId}`,
    sessionId: "s1",
    runId: null,
    stepId: null,
    role: "user",
    content: `Message ${requestId}`,
    metadata: {},
    createdAt: "",
  };
  act(() => {
    usePendingSubmissionStore
      .getState()
      .begin("s1", { requestId, message });
  });
}

beforeEach(() => {
  scrollToBottom.mockClear();
  conversationProps.current = null;
  usePendingSubmissionStore.setState({ items: {} });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "s1",
    detailLoading: false,
    refreshSessions: vi.fn(async () => {}),
    refreshDetail: vi.fn(async () => {}),
  });
});

it("scrolls to the bottom when a message is sent", () => {
  render(<SessionTranscript />);
  expect(scrollToBottom).not.toHaveBeenCalled();
  beginPending("req-1");
  expect(scrollToBottom).toHaveBeenCalledWith(true);
});

it("scrolls to the bottom on the AI's first response only", () => {
  render(<SessionTranscript />);
  beginPending("req-1");
  scrollToBottom.mockClear();
  act(() => useAgentSessionStore.setState({ streamingStepId: "step-1" }));
  expect(scrollToBottom).toHaveBeenCalledTimes(1);
  expect(scrollToBottom).toHaveBeenCalledWith(true);
  act(() => useAgentSessionStore.setState({ streamingStepId: "step-2" }));
  expect(scrollToBottom).toHaveBeenCalledTimes(1);
  act(() => useAgentSessionStore.setState({ streamingStepId: null }));
  act(() => useAgentSessionStore.setState({ streamingStepId: "step-3" }));
  expect(scrollToBottom).toHaveBeenCalledTimes(2);
});

it("follows the finished run only for a reader still at the live edge", async () => {
  const { container } = render(<SessionTranscript />);
  await waitFor(() => expect(container.querySelector('.session-chat-scroll')).toHaveAttribute('data-preparing', 'false'));
  act(() =>
    useAgentSessionStore.setState({ runs: [{ ...run, status: "running" }] }),
  );
  expect(scrollToBottom).not.toHaveBeenCalled();
  act(() =>
    useAgentSessionStore.setState({ runs: [{ ...run, status: "completed" }] }),
  );
  
  expect(scrollToBottom).toHaveBeenCalledWith(false);
});

it("does not scroll on mount into a session whose run already finished", () => {
  useAgentSessionStore.setState({
    runs: [{ ...run, status: "completed" }],
  });
  render(<SessionTranscript />);
  expect(scrollToBottom).not.toHaveBeenCalled();
});

it("keeps the cached live projection visible while persisted history refreshes", () => {
  useAgentSessionStore.setState({
    detailRefreshing: true,
    streamingStepId: "step-live",
    messages: [{ id: "cached", sessionId: "s1", runId: "run-1", stepId: null, role: "assistant", content: "Cached answer", metadata: {}, createdAt: "" }],
  });

  render(<SessionTranscript />);

  expect(conversationProps.current).toMatchObject({
    excludeStepId: "step-live",
    unifiedLive: true,
  });
  expect(screen.getByText("Cached answer")).toBeVisible();
});

it("does not mistake replayed stream and terminal records for new scroll triggers on a switch", async () => {
  const { container } = render(<SessionTranscript />);
  await waitFor(() => expect(container.querySelector('.session-chat-scroll')).toHaveAttribute('data-preparing', 'false'));
  act(() => useAgentSessionStore.setState({
    selectedSessionId: 's2', detailRefreshing: true,
    runs: [{ ...run, sessionId: 's2', status: 'running' }],
  }));
  act(() => useAgentSessionStore.setState({ streamingStepId: 'replayed' }));
  act(() => useAgentSessionStore.setState({
    detailRefreshing: false,
    runs: [{ ...run, sessionId: 's2', status: 'completed' }],
  }));
  await waitFor(() => expect(container.querySelector('.session-chat-scroll')).toHaveAttribute('data-preparing', 'false'));
  expect(scrollToBottom).not.toHaveBeenCalled();
});

it("loads the complete rail in the background without hiding a readable transcript", async () => {
  const page = {
    messages: [] as AgentRuntimeMessage[], runs: [], steps: [], toolCalls: [], events: [], permissions: [],
    cachedAt: Date.now(), sessionStats: null, sessionTodos: [], sessionInvocationUsage: null,
    historyWindow: { revision: 1, epoch: 1, generation: 1, olderCursor: "older", hasEarlier: true,
      latest: true, detailsTruncated: false },
  };
  const loadTimelineIndex = vi.fn(async () => {});
  useAgentSessionStore.setState({ sessionDetailCache: { s1: page }, loadTimelineIndex });
  const height = vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(100);
  const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(300);
  try {
    const view = render(<SessionTranscript />);
    await waitFor(() => expect(loadTimelineIndex).toHaveBeenCalledTimes(1));
    expect(view.container.querySelector(".session-chat-scroll")).toHaveAttribute("data-preparing", "false");
    act(() => useAgentSessionStore.setState({ sessionDetailCache: { s1: { ...page, timelineIndexLoaded: true } } }));
    await waitFor(() => expect(view.container.querySelector(".session-chat-scroll")).toHaveAttribute("data-preparing", "false"));
    act(() => useAgentSessionStore.setState({ selectedSessionId: "s2" }));
    act(() => useAgentSessionStore.setState({ selectedSessionId: "s1" }));
    await waitFor(() => expect(view.container.querySelector(".session-chat-scroll")).toHaveAttribute("data-preparing", "false"));
    expect(loadTimelineIndex).toHaveBeenCalledTimes(1);
  } finally {
    height.mockRestore();
    scrollHeight.mockRestore();
  }
});
