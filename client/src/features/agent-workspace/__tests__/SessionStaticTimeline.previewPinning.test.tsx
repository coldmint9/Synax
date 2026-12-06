import { act, cleanup, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { buildConversationTimeline } from "../buildConversationTimeline";
import { groupActivityEntries } from "../groupActivityEntries";
import { scrollToVirtualEntry } from "../TimelineVirtualWindow";
import {
  scrollVirtualList,
  settleVirtualList,
  stubVirtualListLayout,
} from "../../../test/virtualListLayout";
import { useAgentSessionStore } from "../state/agentSessionStore";
import type {
  AgentRuntimeMessage,
  AgentRunStep,
  AgentSession,
} from "../../../adapters/transport/agentRuntime";


vi.mock("../TimelineEntryView", () => ({
  TimelineEntryView: ({ entry }: { entry: { id: string } }) => (
    <div data-entry-body={entry.id}>{entry.id}</div>
  ),
}));

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "completed",
  title: "Preview history",
  prompt: "Ship it",
  contextSnapshotId: null,
  thinkingMode: "standard",
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-01T00:00:00Z",
  completedAt: "2026-01-01T00:00:00Z",
  resultSummary: null,
  blockedReason: null,
  skillIds: [],
  activeRunId: "run-1",
  pendingResumeToken: null,
  model: "test-model",
} as AgentSession;

const PREVIEW = "```synax-visualize\n<button>Demo</button>\n```";

function previewMessage(index: number): AgentRuntimeMessage {
  const lead = `预览 ${index}\n`;
  return {
    id: `preview-${index}`,
    sessionId: session.id,
    runId: `run-${index}`,
    stepId: `step-${index}`,
    role: "assistant",
    content: `${lead}${PREVIEW}`,
    metadata: {
      source: "inline_visualization",
      visualization: {
        id: `preview:${index}`,
        html: "<button>Demo</button>",
        start: lead.length,
        end: lead.length + PREVIEW.length,
      },
    },
    createdAt: `2026-01-01T00:${String(index).padStart(2, "0")}:00Z`,
  };
}

function userMessage(index: number): AgentRuntimeMessage {
  return {
    id: `user-${index}`,
    sessionId: session.id,
    runId: null,
    stepId: null,
    role: "user",
    content: `问题 ${index}`,
    metadata: {},
    createdAt: `2026-01-01T01:${String(index).padStart(2, "0")}:00Z`,
  };
}

function stepOf(index: number): AgentRunStep {
  const at = `2026-01-01T00:${String(index).padStart(2, "0")}:`;
  return {
    id: `step-${index}`,
    sessionId: session.id,
    runId: `run-${index}`,
    index,
    status: "completed",
    model: "test-model",
    startedAt: `${at}00Z`,
    completedAt: `${at}30Z`,
    finishReason: "end_turn",
    metadata: {},
  } as AgentRunStep;
}


const messages: AgentRuntimeMessage[] = [];
const steps: AgentRunStep[] = [];
for (let index = 0; index < 24; index += 1) {
  messages.push(userMessage(index));
  if (index === 1 || index === 20) {
    messages.push(previewMessage(index));
    steps.push(stepOf(index));
  }
}
const rows = groupActivityEntries(buildConversationTimeline([], steps, messages, []));
const previewRow = rows.find(
  (entry) =>
    entry.kind === "agent" &&
    entry.turn.blocks.some((block) => block.type === "visualization"),
)!;
const tailRow = rows[rows.length - 1];

function Harness() {
  const root = useRef<HTMLDivElement>(null);
  return (
    <div ref={root} data-testid="scroll" style={{ overflowY: "auto" }}>
      <SessionStaticTimeline
        session={session}
        runs={[]}
        steps={steps}
        messages={messages}
        toolCalls={[]}
        scrollRootRef={root}
      />
    </div>
  );
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
});

it("keeps a preview row mounted when the transcript scrolls away from it", async () => {
  stubVirtualListLayout({ viewport: 600, rowHeight: 120 });
  const { container, getByTestId } = render(<Harness />);
  const root = getByTestId("scroll");
  Object.defineProperty(root, "scrollHeight", { value: 100000, configurable: true });

  
  await settleVirtualList();
  await waitFor(() => expect(container.querySelector("[data-timeline-entry]")).not.toBeNull());

  
  await waitFor(() => expect(scrollToVirtualEntry(root, previewRow.id)).toBe(true));
  await settleVirtualList();
  scrollVirtualList(root);
  await settleVirtualList();
  await waitFor(() =>
    expect(container.querySelector(`[data-session-entry="${previewRow.id}"]`)).not.toBeNull(),
  );
  
  await settleVirtualList();
  const row = container.querySelector(`[data-session-entry="${previewRow.id}"]`);

  await waitFor(() => expect(scrollToVirtualEntry(root, tailRow.id)).toBe(true));
  await settleVirtualList();
  scrollVirtualList(root);
  await settleVirtualList();
  await waitFor(() =>
    expect(container.querySelector(`[data-session-entry="${tailRow.id}"]`)).not.toBeNull(),
  );

  
  expect(container.querySelector(`[data-session-entry="${previewRow.id}"]`)).toBe(row);
  expect(container.querySelector(`[data-entry-body="${previewRow.id}"]`)).not.toBeNull();
});
