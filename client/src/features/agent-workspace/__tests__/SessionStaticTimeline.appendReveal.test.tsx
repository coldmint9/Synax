import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { useAgentSessionStore as store } from "../state/agentSessionStore";
import { projectPendingSubmission } from "../state/pendingSubmissionStore";
import type { ConversationTimelineEntry } from "../buildConversationTimeline";
import type {
  AgentRun,
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
} from "../../../adapters/transport/agentRuntime";

vi.mock("../TimelineEntryView", () => ({
  TimelineEntryView: ({ entry }: { entry: ConversationTimelineEntry }) => (
    <section data-testid={entry.id} />
  ),
}));

const session = {
  id: "s",
  prompt: "hello",
  status: "completed",
  createdAt: "2026-01-01T00:00:00Z",
} as AgentSession;
const runs = [
  { id: "r1", sessionId: "s", status: "completed", startedAt: "2026-01-01T00:00:01Z" },
  { id: "r2", sessionId: "s", status: "completed", startedAt: "2026-01-01T00:00:11Z" },
] as AgentRun[];
const steps = runs.map(
  (run, index) =>
    ({
      id: `step${index + 1}`,
      runId: run.id,
      sessionId: "s",
      index: 1,
      status: "completed",
      startedAt: `2026-01-01T00:00:0${index === 0 ? 2 : 2}Z`,
      completedAt: `2026-01-01T00:00:0${index === 0 ? 4 : 4}Z`,
      metadata: {},
    }) as AgentRunStep,
);
const earlier = {
  id: "u0",
  role: "user",
  runId: "r1",
  stepId: null,
  content: "older",
  createdAt: "2026-01-01T00:00:00Z",
  sessionId: "s",
  metadata: {},
} as AgentRuntimeMessage;
const messages = [
  {
    id: "u1",
    role: "user",
    runId: "r1",
    stepId: null,
    content: "hello",
    createdAt: "2026-01-01T00:00:01Z",
  },
  {
    id: "u2",
    role: "user",
    runId: "r2",
    stepId: null,
    content: "next",
    createdAt: "2026-01-01T00:00:11Z",
  },
  {
    id: "u3",
    role: "user",
    runId: "r2",
    stepId: null,
    content: "latest",
    createdAt: "2026-01-01T00:00:21Z",
  },
].map((message) => ({ sessionId: "s", metadata: {}, ...message }) as AgentRuntimeMessage);
const props = { unifiedLive: true, session, runs, steps, toolCalls: [], isRunning: false };


class PendingObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("IntersectionObserver", PendingObserver);
  store.setState({ ...store.getInitialState(), selectedSessionId: "s" });
});
afterEach(() => {
  act(() => store.setState(store.getInitialState()));
  vi.unstubAllGlobals();
});

function rowIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>("[data-session-entry]")].map(
    (row) => row.dataset.sessionEntry ?? "",
  );
}
function revealedIds(container: HTMLElement): string[] {
  return [...container.querySelectorAll<HTMLElement>("[data-session-entry]")]
    .filter((row) => row.classList.contains("session-entry-appended"))
    .map((row) => row.dataset.sessionEntry ?? "");
}

it("does not reveal the transcript that is already on screen", () => {
  const { container } = render(<SessionStaticTimeline {...props} messages={messages} />);
  expect(rowIds(container)).toEqual(expect.arrayContaining(["u1", "u2", "u3"]));
  expect(revealedIds(container)).toEqual([]);
});

it("reveals only the row appended to the tail", () => {
  const { container, rerender } = render(
    <SessionStaticTimeline {...props} messages={messages.slice(0, 2)} />,
  );
  rerender(<SessionStaticTimeline {...props} messages={messages} />);
  expect(revealedIds(container)).toEqual(["u3"]);
});

it("does not reveal an earlier history page that lands above the transcript", () => {
  const { container, rerender } = render(
    <SessionStaticTimeline {...props} messages={messages} />,
  );
  rerender(<SessionStaticTimeline {...props} messages={[earlier, ...messages]} />);
  expect(rowIds(container)).toContain("u0");
  expect(revealedIds(container)).toEqual([]);
});

it("does not reveal the persisted copy of the message already on screen", () => {
  const pending = {
    id: "pending:req-1",
    sessionId: "s",
    role: "user",
    runId: null,
    stepId: null,
    content: "hello",
    metadata: { requestId: "req-1" },
    createdAt: "2026-01-01T00:00:21Z",
  } as AgentRuntimeMessage;
  const persisted = {
    ...pending,
    id: "m1",
    runId: "r1",
    metadata: { source: "rust_loop" },
  } as AgentRuntimeMessage;
  const run = {
    id: "r1",
    sessionId: "s",
    status: "running",
    startedAt: "2026-01-01T00:00:20Z",
    triggerMessageId: "m1",
    metadata: { runtime: { requestId: "req-1" } },
  } as unknown as AgentRun;
  const history = [{ ...earlier, runId: null }];
  const submission = { requestId: "req-1", message: pending };
  const before = projectPendingSubmission(submission, [run], history).messages;
  const after = projectPendingSubmission(
    submission,
    [run],
    [...history, persisted],
  ).messages;
  expect(before.map((message) => message.id)).toEqual([
    "u0",
    "pending:req-1",
  ]);
  expect(after.map((message) => message.id)).toEqual(["u0", "m1"]);

  
  const { container, rerender } = render(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={history} />,
  );
  rerender(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={before} />,
  );
  expect(revealedIds(container)).toEqual(["pending:req-1"]);
  rerender(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={after} />,
  );
  expect(rowIds(container)).toEqual(["u0", "m1"]);
  expect(revealedIds(container)).toEqual([]);
  
  expect(
    container
      .querySelector('[data-session-entry="m1"]')
      ?.getAttribute("data-entry-pending"),
  ).toBeNull();
});

it("reveals only the row added beyond the ones already on screen", () => {
  const pending = {
    id: "pending:req-1",
    sessionId: "s",
    role: "user",
    runId: null,
    stepId: null,
    content: "hello",
    metadata: { requestId: "req-1" },
    createdAt: "2026-01-01T00:00:21Z",
  } as AgentRuntimeMessage;
  const persisted = { ...pending, id: "m1", runId: "r9" } as AgentRuntimeMessage;
  const run = {
    id: "r9",
    sessionId: "s",
    status: "running",
    startedAt: "2026-01-01T00:00:20Z",
    triggerMessageId: "m1",
    metadata: { runtime: { requestId: "req-1" } },
  } as unknown as AgentRun;
  
  const queued = {
    id: "u3",
    sessionId: "s",
    role: "user",
    runId: null,
    stepId: null,
    content: "next",
    metadata: {},
    createdAt: "2026-01-01T00:00:31Z",
  } as AgentRuntimeMessage;
  const history = [{ ...earlier, runId: null }];

  const { container, rerender } = render(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={history} />,
  );
  rerender(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={[...history, pending]} />,
  );
  rerender(
    <SessionStaticTimeline {...props} runs={[run]} steps={[]} messages={[...history, persisted, queued]} />,
  );
  expect(revealedIds(container)).toEqual(["u3"]);
});

it("keeps the reveal on the row it was applied to and never re-animates the rest", () => {
  const { container, rerender } = render(
    <SessionStaticTimeline {...props} messages={messages.slice(0, 2)} />,
  );
  rerender(<SessionStaticTimeline {...props} messages={messages} />);
  rerender(<SessionStaticTimeline {...props} messages={[...messages]} />);
  expect(revealedIds(container)).toEqual(["u3"]);
});
