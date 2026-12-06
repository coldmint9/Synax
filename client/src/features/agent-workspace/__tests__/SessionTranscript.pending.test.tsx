import { act, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentRun,
  type AgentSession,
} from "../../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../state/agentSessionStore";
import { usePendingSubmissionStore } from "../state/pendingSubmissionStore";
import { SessionTranscript } from "../SessionTranscript";
import { RuntimeStreamProjector } from "../../../adapters/transport/runtimeStream";

vi.mock("../../../adapters/transport/sessionLiveClient", () => ({
  ensureSessionLiveSubscription: vi.fn(),
  releaseSessionLiveSubscription: vi.fn(),
}));
vi.mock("../SessionNavigationPanel", () => ({
  SessionNavigationPanel: () => null,
}));
vi.mock("../useTranscriptScroll", () => ({
  useTranscriptScroll: vi.fn(() => ({ scrollToBottom: vi.fn() })),
}));
vi.mock("../AgentConversationView", () => ({
  AgentConversationView: ({ messages, liveTurn }: any) => (
    <>
      {messages.map((message: any) => (
        <p key={message.id}>{message.content}</p>
      ))}
      {liveTurn}
    </>
  ),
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
beforeEach(() => {
  vi.restoreAllMocks();
  usePendingSubmissionStore.setState({ items: {} });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "s1",
    detailLoading: true,
    refreshSessions: vi.fn(async () => {}),
    refreshDetail: vi.fn(async () => {}),
  });
});

it("renders a sent message and the ASCII thinking indicator before the request completes, without waiting for history", async () => {
  let finish!: (result: { run: AgentRun; reused: boolean }) => void;
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { container } = render(<SessionTranscript />);
  let sending!: Promise<void>;
  act(() => {
    sending = useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Immediate message" });
  });
  expect(screen.getByText("Immediate message")).toBeVisible();
  expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();
  await act(async () => {
    finish({ run, reused: false });
    await sending;
  });
  expect(screen.getByText("Immediate message")).toBeVisible();
  expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);

  const session = { id: "s1", status: "waiting_input", activeRunId: run.id } as AgentSession;
  act(() => useAgentSessionStore.setState({ sessions: [session] }));
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
  expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);

  act(() => useAgentSessionStore.setState({ sessions: [{ ...session, status: "running" }] }));
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();
});

it("keeps the same wait row from a follow-up send through confirmation and stream start", () => {
  const session = { id: "s1", status: "completed", activeRunId: null } as AgentSession;
  useAgentSessionStore.setState({
    sessions: [session],
    detailLoading: false,
    streamingCompletedSteps: [{
      stepId: "old-step", stepIndex: 1, runId: "old-run",
      blocks: [{ type: "text", content: "Previous answer" }],
    }],
  });
  render(<SessionTranscript />);
  const message = {
    id: "pending:next", sessionId: "s1", role: "user" as const, content: "Next question",
    runId: null, stepId: null, metadata: { requestId: "next" }, createdAt: "",
  };
  act(() => usePendingSubmissionStore.getState().begin("s1", { requestId: "next", message }));
  const wait = screen.getByTestId("thinking-indicator");
  act(() => useAgentSessionStore.setState({
    messages: [{ ...message, id: "saved", runId: run.id }],
  }));
  expect(screen.getAllByText(message.content)).toHaveLength(1);
  expect(screen.getByTestId("thinking-indicator")).toBe(wait);
  act(() => useAgentSessionStore.setState({
    sessions: [{ ...session, status: "running", activeRunId: run.id }],
    runs: [{ ...run, status: "running", metadata: { runtime: { requestId: "next" } } }],
    streamingStepId: "new-step",
  }));
  expect(screen.getByTestId("thinking-indicator")).toBe(wait);
});

it("keeps the wait row mounted while a session detail snapshot refreshes", () => {
  const session = {
    id: "s1",
    status: "running",
    activeRunId: run.id,
  } as AgentSession;
  useAgentSessionStore.setState({
    sessions: [session],
    detailLoading: false,
    detailRefreshing: true,
    runs: [],
    messages: [],
  });
  render(<SessionTranscript />);
  expect(screen.getByTestId("thinking-indicator")).toBeInTheDocument();
});

it("shows cached history immediately while change pages reconcile in the background", async () => {
  useAgentSessionStore.setState({
    sessions: [{ id: "s1", status: "running", activeRunId: run.id } as AgentSession],
    detailLoading: false, detailRefreshing: true,
    messages: [{ id: "cached", sessionId: "s1", role: "assistant", content: "Cached answer", metadata: {}, runId: null, stepId: null, createdAt: "" }],
  });
  const { container } = render(<SessionTranscript />);
  const viewport = container.querySelector('.session-chat-scroll');
  const cached = screen.getByText('Cached answer');
  expect(viewport).toHaveAttribute('data-preparing', 'false');
  expect(viewport).toHaveAttribute('aria-hidden', 'false');
  expect(screen.queryByText('正在同步最新消息')).not.toBeInTheDocument();
  expect(container.querySelector('.session-transcript-skeleton')).toBeNull();
  act(() => useAgentSessionStore.setState({
    messages: [...useAgentSessionStore.getState().messages, { id: 'new', sessionId: 's1', role: 'assistant', content: 'New answer', metadata: {}, runId: null, stepId: null, createdAt: '' }],
  }));
  expect(screen.getByText('Cached answer')).toBe(cached);
  expect(viewport).toHaveAttribute('data-preparing', 'false');
  expect(useAgentSessionStore.getState().detailRefreshing).toBe(true);
  act(() => useAgentSessionStore.setState({ detailRefreshing: false }));
  await waitFor(() => expect(viewport).toHaveAttribute('data-preparing', 'false'));
  expect(screen.getByText('Cached answer')).toBeVisible();
  expect(screen.getByText('New answer')).toBeVisible();
  expect(container.querySelector('.session-transcript-loading')).toHaveAttribute('data-visible', 'false');
  act(() => useAgentSessionStore.setState({ detailRefreshing: true }));
  expect(viewport).toHaveAttribute('data-preparing', 'false');
  expect(screen.queryByText('正在同步最新消息')).not.toBeInTheDocument();
});

it("releases the transition on refresh failure and preserves the cached content with retry", () => {
  useAgentSessionStore.setState({
    detailLoading: false, detailRefreshing: true,
    messages: [{ id: 'cached', sessionId: 's1', role: 'assistant', content: 'Cached answer', metadata: {}, runId: null, stepId: null, createdAt: '' }],
  });
  const { container } = render(<SessionTranscript />);
  act(() => useAgentSessionStore.setState({ detailRefreshing: false, detailError: 'offline' }));
  expect(container.querySelector('.session-chat-scroll')).toHaveAttribute('data-preparing', 'false');
  expect(screen.getByText('Cached answer')).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent('历史更新失败');
  expect(screen.getByRole('button', { name: '重试' })).toBeVisible();
});

it("cancels the previous reveal when switching again during reconciliation", async () => {
  useAgentSessionStore.setState({ detailLoading: false, detailRefreshing: true });
  const { container } = render(<SessionTranscript />);
  act(() => useAgentSessionStore.setState({ selectedSessionId: 's2', detailRefreshing: false }));
  act(() => useAgentSessionStore.setState({ selectedSessionId: 's3', detailLoading: true, detailRefreshing: true }));
  const viewport = container.querySelector('.session-chat-scroll');
  
  await act(async () => { await new Promise(resolve => setTimeout(resolve, 200)); });
  expect(viewport).toHaveAttribute('data-preparing', 'true');
  act(() => useAgentSessionStore.setState({ detailLoading: false, detailRefreshing: false }));
  await waitFor(() => expect(viewport).toHaveAttribute('data-preparing', 'false'));
});

it("shows the thinking placeholder for an already-running session without local pending state", async () => {
  const session = { id: "s1", status: "running", activeRunId: run.id } as AgentSession;
  const previousReply = {
    id: "old-reply",
    sessionId: "s1",
    runId: "previous-run",
    stepId: null,
    role: "assistant" as const,
    content: "Earlier answer",
    metadata: {},
    createdAt: "",
  };
  useAgentSessionStore.setState({
    sessions: [session],
    detailLoading: false,
    detailRefreshing: false,
    runs: [{ ...run, status: "running" }],
    messages: [],
  });
  const { container } = render(<SessionTranscript />);
  await waitFor(() => expect(container.querySelector('.session-chat-scroll')).toHaveAttribute('data-preparing', 'false'));
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();
  expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);

  act(() => useAgentSessionStore.setState({ messages: [previousReply] }));
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();
  act(() => useAgentSessionStore.setState({ streamingStepId: "step-1" }));
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();

  act(() => useAgentSessionStore.setState({ runs: [{ ...run, status: "waiting_input" }] }));
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
  act(() => useAgentSessionStore.setState({ runs: [{ ...run, status: "running" }] }));
  expect(screen.getByTestId("thinking-indicator")).toBeVisible();

  act(() => useAgentSessionStore.setState({
    runs: [],
    messages: [{ ...previousReply, id: "new-reply", runId: run.id, content: "New answer" }],
  }));
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();

  act(() => useAgentSessionStore.setState({
    runs: [{ ...run, status: "completed" }],
    messages: [previousReply],
  }));
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
});

it("shows one real message when it arrives before the run-start linkage and HTTP response", async () => {
  let finish!: (result: { run: AgentRun; reused: boolean }) => void;
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  render(<SessionTranscript />);
  let sending!: Promise<void>;
  act(() => {
    sending = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "我上一轮说了啥" });
  });
  const pending = usePendingSubmissionStore.getState().items.s1;
  act(() => useAgentSessionStore.setState({
    detailLoading: false,
    messages: [{ ...pending.message, id: "persisted", runId: null, metadata: { requestId: pending.requestId } }],
    runs: [],
  }));
  expect(screen.getAllByText("我上一轮说了啥")).toHaveLength(1);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("正在思考"));
  await act(async () => {
    finish({ run, reused: false });
    await sending;
  });
  expect(screen.getAllByText("我上一轮说了啥")).toHaveLength(1);
});

it("holds partial history until the initial snapshot is ready, then preserves it during refresh", async () => {
  const message = {
    id: "history-reply", sessionId: "s1", runId: "old-run", stepId: null,
    role: "assistant" as const, content: "Complete history answer",
    metadata: {}, createdAt: "2026-01-01T00:00:00Z",
  };
  const { container } = render(<SessionTranscript />);
  act(() => useAgentSessionStore.setState({ messages: [message] }));
  expect(screen.queryByText(message.content)).not.toBeInTheDocument();
  expect(container.querySelector(".session-transcript-skeleton")).not.toBeNull();
  act(() => useAgentSessionStore.setState({ detailLoading: false, detailRefreshing: false }));
  const answer = screen.getByText(message.content);
  expect(container.querySelector(".session-transcript-skeleton")).toBeNull();
  act(() => useAgentSessionStore.setState({ detailRefreshing: true }));
  expect(screen.getByText(message.content)).toBe(answer);
});

it("keeps one calm reply status while tool activity leads and clears it at the first assistant line", async () => {
  let finish!: (result: { run: AgentRun; reused: boolean }) => void;
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const { container } = render(<SessionTranscript />);
  let sending!: Promise<void>;
  act(() => {
    sending = useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Generate a reply" });
  });
  const pending = usePendingSubmissionStore.getState().items.s1;
  const runningRun = {
    ...run,
    status: "running" as const,
    metadata: { runtime: { requestId: pending.requestId } },
  };
  const toolCall = {
    id: "tool-1",
    sessionId: "s1",
    runId: runningRun.id,
    stepId: "step-1",
    toolId: "search",
    category: "read",
    mutability: "read" as const,
    inputSummary: "",
    outputSummary: null,
    status: "running" as const,
    startedAt: "",
    endedAt: null,
    error: null,
  };
  act(() =>
    useAgentSessionStore.setState({
      detailLoading: false,
      runs: [runningRun],
      messages: [
        {
          ...pending.message,
          id: "persisted-user",
          metadata: { requestId: pending.requestId },
        },
      ],
      streamingStepId: "step-1",
      streamingLive: {
        blocks: [],
        pendingThinking: "",
        pendingText: "",
        pendingToolCalls: [toolCall],
      },
    }),
  );

  expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);
  
  expect(screen.getByTestId("thinking-indicator")).toHaveAttribute("data-phase", "working");
  expect(screen.getByRole("status")).toHaveAccessibleName("正在处理");

  act(() =>
    useAgentSessionStore.setState({
      messages: [
        {
          ...pending.message,
          id: "persisted-user",
          metadata: { requestId: pending.requestId },
        },
        {
          id: "assistant-1",
          sessionId: "s1",
          runId: runningRun.id,
          stepId: "step-1",
          role: "assistant",
          content: "第一行内容",
          metadata: {},
          createdAt: new Date().toISOString(),
        },
      ],
    }),
  );

  await waitFor(() => {
    expect(container.querySelectorAll(".loading-state-cell")).toHaveLength(0);
  });
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
  expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();

  await act(async () => {
    finish({ run: runningRun, reused: false });
    await sending;
  });
});

it("deduplicates an SSE confirmation arriving before the POST response and keeps identical earlier messages", async () => {
  let finish!: (result: { run: AgentRun; reused: boolean }) => void;
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(<SessionTranscript />);
  let sending!: Promise<void>;
  act(() => {
    sending = useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Same message" });
  });
  const pending = usePendingSubmissionStore.getState().items.s1;
  act(() =>
    useAgentSessionStore.setState({
      detailLoading: false,
      runs: [
        {
          ...run,
          status: "completed",
          triggerMessageId: "server-message",
          metadata: { runtime: { requestId: pending.requestId } },
        },
      ],
      messages: [
        { ...pending.message, id: "older-message", runId: "previous-run" },
        { ...pending.message, id: "server-message" },
      ],
    }),
  );
  await waitFor(() =>
    expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined(),
  );
  expect(screen.getAllByText("Same message")).toHaveLength(2);
  await act(async () => {
    finish({ run, reused: false });
    await sending;
  });
  expect(screen.getAllByText("Same message")).toHaveLength(2);
});

it("rolls back only the failed session's temporary message after switching sessions", async () => {
  let reject!: (error: Error) => void;
  vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(
    () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      }),
  );
  render(<SessionTranscript />);
  let sending!: Promise<void>;
  act(() => {
    sending = useAgentSessionStore
      .getState()
      .sendSessionMessage("s1", { message: "Old session input" });
  });
  const failure = sending.catch((error) => error);
  act(() =>
    useAgentSessionStore.setState({
      selectedSessionId: "s2",
      detailLoading: false,
    }),
  );
  expect(screen.queryByText("Old session input")).not.toBeInTheDocument();
  await act(async () => {
    reject(new Error("Send failed"));
    await failure;
  });
  expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();
  expect(useAgentSessionStore.getState().selectedSessionId).toBe("s2");
});

it("keeps the scrollport keyboard-accessible without rendering focus hints", () => {
  const { container } = render(<SessionTranscript />);
  const scroll = screen.getByLabelText("对话记录");
  expect(scroll).toHaveAttribute("tabindex", "0");
  expect(container.querySelector(".session-transcript-focus-hint")).toBeNull();
  expect(
    screen.queryByText(/键盘滚动|Keyboard scrolling/),
  ).not.toBeInTheDocument();
});

it("hides the generic thinking placeholder after real thinking appears", () => {
  const session = { id: "s1", status: "running", activeRunId: run.id } as AgentSession;
  useAgentSessionStore.setState({
    sessions: [session],
    runs: [{ ...run, status: "running" }],
    streamingStepId: "step-2",
    streamingCompletedSteps: [
      {
        stepId: "step-1",
        stepIndex: 1,
        blocks: [{ type: "thinking", content: "Plan" }],
      },
    ],
  });

  render(<SessionTranscript />);

  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
});

it("releases the waiting row once reasoning owns the timeline", () => {
  const session = { id: "s1", status: "running", activeRunId: run.id } as AgentSession;
  useAgentSessionStore.setState({
    sessions: [session],
    runs: [{ ...run, status: "running" }],
    detailLoading: false,
    detailRefreshing: false,
    streamingStepId: "step-2",
    streamingCompletedSteps: [
      { stepId: "step-1", stepIndex: 1, blocks: [{ type: "thinking", content: "Plan" }] },
    ],
  });
  const { container } = render(<SessionTranscript />);
  
  expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
  expect(container.querySelector(".session-wait-slot")).toBeNull();

  act(() =>
    useAgentSessionStore.setState({
      streamingCompletedSteps: [
        {
          stepId: "step-1",
          stepIndex: 1,
          blocks: [
            {
              type: "tool_call",
              call: {
                id: "tc-1",
                toolId: "bash",
                inputSummary: "ls",
                outputSummary: "",
                status: "running",
                category: "shell",
                duration: null,
                mutability: "read",
              },
            },
          ],
        },
      ],
    }),
  );

  expect(screen.getByTestId("thinking-indicator")).toBeVisible();
  expect(screen.getAllByTestId("thinking-indicator")).toHaveLength(1);
});

it.each(["completed", "failed", "interrupted", "blocked"] as const)(
  "settles a first submission from a %s live run before history and the POST reply catch up",
  async (status) => {
    let finish!: (value: { run: AgentRun; reused: boolean }) => void;
    vi.spyOn(agentRuntimeApi, "submitRun").mockImplementation(() => new Promise(resolve => { finish = resolve; }));
    const session = { id: "s1", status: "running", activeRunId: run.id } as AgentSession;
    useAgentSessionStore.setState({ sessions: [session], detailLoading: false });
    render(<SessionTranscript />);
    let sending!: Promise<void>;
    act(() => { sending = useAgentSessionStore.getState().sendSessionMessage("s1", { message: "First request" }); });
    const pending = usePendingSubmissionStore.getState().items.s1;
    const finished: AgentRun = { ...run, status, triggerMessageId: "persisted-user",
      metadata: { runtime: { requestId: pending.requestId } } };
    
    act(() => useAgentSessionStore.setState({
      messages: [{ ...pending.message, id: "persisted-user", runId: run.id, metadata: {} }],
      runs: [],
    }));
    const projector = new RuntimeStreamProjector();
    act(() => {
      for (const event of projector.record({ sequence: 1, sessionId: "s1", runId: run.id,
        chunk: { type: "run_finished", run: finished },
        state: { ...session, status: status === "blocked" ? "completed" : status,
          activeRunId: null, pendingResumeToken: null, blockedReason: null, updatedAt: "" },
      })) useAgentSessionStore.getState().applyLiveEvent(event, "s1");
    });
    expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
    expect(screen.getAllByText("First request")).toHaveLength(1);
    expect(usePendingSubmissionStore.getState().items.s1).toBeUndefined();
    await act(async () => { finish({ run, reused: false }); await sending; });
    expect(screen.queryByTestId("thinking-indicator")).not.toBeInTheDocument();
  },
);
