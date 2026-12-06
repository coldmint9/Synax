import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useAgentSessionStore as store } from "../agentSessionStore";
import { materializeLiveBlocks } from "../../streamingLiveBlocks";
import type {
  AgentSession,
  AgentRunStep,
  ToolCallRecord,
} from "../../../../adapters/transport/agentRuntime";

const toolCall = {
  id: "tool",
  sessionId: "s",
  runId: "run",
  stepId: "first",
  toolId: "file.read",
  category: "read",
  mutability: "read",
  inputSummary: "README.md",
  outputSummary: null,
  status: "running",
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  error: null,
} as ToolCallRecord;
const start = (stepId: string) =>
  store
    .getState()
    .applyLiveEvent({ type: "step_started", stepId, stepIndex: 1 });
const delta = (
  text: string,
  type: "message_delta" | "thought_delta" = "message_delta",
  stepId = "first",
) => store.getState().applyLiveEvent({ type, stepId, delta: text });

beforeEach(() => {
  vi.useFakeTimers();
  store.setState({ ...store.getInitialState(), selectedSessionId: "s" });
  start("first");
});
afterEach(() => {
  store
    .getState()
    .applyLiveEvent({
      type: "runtime_state",
      sessionId: "s",
      patch: {},
      reset: true,
      refresh: false,
    });
  store.setState(store.getInitialState());
  vi.useRealTimers();
});

it("batches a burst without dropping text at a step boundary", () => {
  const content = "Streaming answer ".repeat(500);
  delta(content);
  start("second");
  expect(store.getState().streamingCompletedSteps[0]?.blocks).toEqual([
    { type: "text", content },
  ]);
  vi.advanceTimersByTime(100);
  expect(materializeLiveBlocks(store.getState().streamingLive)).toEqual([]);
});

it("hydrates a reconnect snapshot in one visible state transition", () => {
  const session = {
    id: "s",
    status: "running",
    activeRunId: "run",
    pendingResumeToken: null,
    blockedReason: null,
    updatedAt: "2026-01-01T00:00:00Z",
  } as AgentSession;
  const run = { id: "run", sessionId: "s", status: "running", metadata: {} } as never;
  const step = {
    id: "snapshot-step",
    sessionId: "s",
    runId: "run",
    index: 2,
    status: "running",
  } as AgentRunStep;
  const listener = vi.fn();
  store.setState({
    selectedSessionId: "s",
    sessions: [session],
    
    streamingCompletedSteps: [{
      stepId: step.id,
      stepIndex: step.index,
      blocks: [{ type: "text", content: "stale preview" }],
    }] as never,
  });
  const unsubscribe = store.subscribe((state, previous) => {
    if (
      state.streamingStepId !== previous.streamingStepId ||
      state.streamingLive !== previous.streamingLive
    )
      listener();
  });

  store.getState().applyLiveEvent({
    type: "runtime_snapshot",
    sessionId: "s",
    session,
    run,
    cursor: 12,
    completedStepIds: [],
    liveChunks: [
      { type: "step_started", step },
      { type: "message_delta", stepId: step.id, delta: "Recovered" },
      {
        type: "tool_call",
        stepId: step.id,
        toolCall: { ...toolCall, stepId: step.id },
      },
    ],
  });

  expect(listener).toHaveBeenCalledTimes(1);
  expect(store.getState().streamingStepId).toBe(step.id);
  expect(store.getState().streamingCompletedSteps).toEqual([]);
  expect(materializeLiveBlocks(store.getState().streamingLive)).toEqual([
    { type: "text", content: "Recovered" },
    expect.objectContaining({ type: "tool_call" }),
  ]);
  unsubscribe();
});

it("preserves text/thought/tool ordering when events arrive before the next paint", () => {
  delta("First answer");
  delta("Then inspect", "thought_delta");
  store
    .getState()
    .applyLiveEvent({ type: "tool_call", stepId: "first", toolCall });
  delta("Final answer");
  vi.advanceTimersByTime(100);
  expect(materializeLiveBlocks(store.getState().streamingLive)).toEqual([
    { type: "text", content: "First answer" },
    { type: "thinking", content: "Then inspect" },
    expect.objectContaining({ type: "tool_call" }),
    { type: "text", content: "Final answer" },
  ]);
});

it("shows first text immediately and then commits the following tool boundary", () => {
  const frames: ReturnType<typeof materializeLiveBlocks>[] = [];
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.streamingLive !== previous.streamingLive)
      frames.push(materializeLiveBlocks(state.streamingLive));
  });

  delta("Before the tool");
  store
    .getState()
    .applyLiveEvent({ type: "tool_call", stepId: "first", toolCall });

  expect(frames).toHaveLength(2);
  expect(frames[0]).toEqual([{ type: "text", content: "Before the tool" }]);
  expect(frames[1]).toEqual([
    { type: "text", content: "Before the tool" },
    expect.objectContaining({ type: "tool_call" }),
  ]);
  unsubscribe();
});

it("keeps the last answer visible while completion waits for the persisted transcript", () => {
  delta("Finished answer");
  store
    .getState()
    .applyLiveEvent({
      type: "runtime_state",
      sessionId: "s",
      patch: { status: "completed" },
      reset: true,
      refresh: false,
    });
  expect(store.getState().streamingStepId).toBeNull();
  expect(store.getState().streamingCompletedSteps[0]?.blocks).toEqual([
    { type: "text", content: "Finished answer" },
  ]);
  delta("Late answer");
  expect(store.getState().streamingCompletedSteps[0]?.blocks).toEqual([
    { type: "text", content: "Finished answer" },
  ]);
});

it("ignores late deltas from a previous step", () => {
  start("second");
  delta("Stale answer");
  delta("Current answer", "message_delta", "second");
  vi.advanceTimersByTime(100);
  expect(materializeLiveBlocks(store.getState().streamingLive)).toEqual([
    { type: "text", content: "Current answer" },
  ]);
});

it("publishes first text immediately and batches the remaining burst without an idle timer", () => {
  const listener = vi.fn();
  const unsubscribe = store.subscribe((state, previous) => {
    if (state.streamingLive !== previous.streamingLive) listener();
  });
  for (let i = 0; i < 100; i++) delta("x");
  vi.advanceTimersByTime(100);
  expect(listener).toHaveBeenCalledTimes(2);
  expect(store.getState().streamingLive.pendingText).toBe("x".repeat(100));
  expect(vi.getTimerCount()).toBe(0);
  unsubscribe();
});

it("does not park already persisted reasoning again when the terminal event arrives", () => {
  const step = {
    id: "first", sessionId: "s", runId: "run", index: 1, status: "completed",
    startedAt: "2026-01-01T00:00:01Z", completedAt: "2026-01-01T00:00:04Z", metadata: {},
  } as AgentRunStep;
  store.setState({ steps: [step], sessions: [{ id: "s", status: "running", activeRunId: "run" } as AgentSession] });
  delta("Reasoning for the first reply", "thought_delta");
  store.getState().applyLiveEvent({ type: "message", message: {
    id: "reply", sessionId: "s", runId: "run", stepId: "first", role: "assistant",
    content: "Saved answer", metadata: { thought: "Reasoning for the first reply" }, createdAt: "2026-01-01T00:00:04Z",
  } });
  store.getState().applyLiveEvent({ type: "runtime_state", sessionId: "s", patch: { status: "completed", activeRunId: null }, reset: true, refresh: false });
  expect(store.getState().streamingCompletedSteps).toEqual([]);
  expect(store.getState().messages.map(message => message.content)).toContain("Saved answer");
  start("second");
  expect(store.getState().streamingCompletedSteps).toEqual([]);
});
