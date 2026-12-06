import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { SessionStaticTimeline } from "../SessionStaticTimeline";
import { useAgentSessionStore } from "../state/agentSessionStore";
import type {
  AgentRuntimeMessage,
  AgentRunStep,
  AgentSession,
} from "../../../adapters/transport/agentRuntime";

const session = {
  id: "session",
  projectId: "project",
  parentSessionId: null,
  childSessionIds: [],
  nodeId: null,
  profileId: "planner",
  status: "completed",
  title: "Preview budget",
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

const FENCE = "```synax-visualize\n<button>Demo</button>\n```";

function previewMessage(index: number, title: string): AgentRuntimeMessage {
  const lead = `预览 ${index}\n`;
  return {
    id: `preview-${index}`,
    sessionId: session.id,
    runId: `run-${index}`,
    stepId: `step-${index}`,
    role: "assistant",
    content: `${lead}${FENCE}`,
    metadata: {
      source: "inline_visualization",
      visualization: {
        id: `preview:${index}`,
        title,
        html: "<button>Demo</button>",
        start: lead.length,
        end: lead.length + FENCE.length,
      },
    },
    createdAt: `2026-01-01T00:0${index}:00Z`,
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
    createdAt: `2026-01-01T01:0${index}:00Z`,
  };
}

function stepOf(index: number): AgentRunStep {
  return {
    id: `step-${index}`,
    sessionId: session.id,
    runId: `run-${index}`,
    index,
    status: "completed",
    model: "test-model",
    startedAt: `2026-01-01T00:0${index}:00Z`,
    completedAt: `2026-01-01T00:0${index}:30Z`,
    finishReason: "end_turn",
    metadata: {},
  } as AgentRunStep;
}

const messages = [
  userMessage(1),
  previewMessage(1, "旧预览"),
  userMessage(2),
  previewMessage(2, "新预览"),
];
const steps = [stepOf(1), stepOf(2)];

afterEach(() => {
  cleanup();
  useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
});

it("mounts one frame for the newest reply and folds the older preview", async () => {
  const { container } = render(
    <SessionStaticTimeline
      session={session}
      runs={[]}
      steps={steps}
      messages={messages}
      toolCalls={[]}
    />,
  );

  await waitFor(() => expect(container.querySelectorAll("iframe")).toHaveLength(1));
  expect(container.querySelector("iframe")).toHaveAttribute("title", "新预览");
  expect(container.querySelector(".inline-visualization__collapsed")).toHaveTextContent(
    "旧预览",
  );
});
