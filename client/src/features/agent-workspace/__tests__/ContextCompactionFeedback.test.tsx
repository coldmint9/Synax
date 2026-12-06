import { act, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ContextCompactionFeedback } from "../ContextCompactionFeedback";
import { useAgentSessionStore } from "../state/agentSessionStore";

const completed = {
  type: "context_compaction_state" as const,
  state: {
    id: "cmp-1",
    status: "completed" as const,
    startedAt: "",
    requestId: null,
    completedAt: "",
    compacted: true,
    originalTokens: 10000,
    compressedTokens: 2000,
    messageCount: 4,
  },
  message: {
    id: "msg-1",
    sessionId: "s",
    runId: null,
    stepId: null,
    role: "system" as const,
    content: "上下文已压缩",
    metadata: { source: "context_compaction" },
    createdAt: "",
  },
};

beforeEach(() => {
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    selectedSessionId: "s",
    sessions: [{ id: "s", sessionMetadata: {} } as never],
    fetchSessionStats: vi.fn(async () => {}),
    refreshDetail: vi.fn(async () => {}),
  });
});

describe("context compaction feedback", () => {
  it("never publishes a locally estimated context occupancy after compaction", () => {
    act(() => useAgentSessionStore.getState().applyLiveEvent(completed, "s"));
    expect(
      useAgentSessionStore.getState().sessions[0].sessionMetadata?.contextUsage,
    ).toBeUndefined();
    expect(useAgentSessionStore.getState().contextCompactionNotice?.status).toBe(
      "completed",
    );
  });

  it("keeps a running state after refresh data is applied", () => {
    render(
      <ContextCompactionFeedback
        state={{ id: "cmp", status: "running", startedAt: "", requestId: null }}
      />,
    );
    expect(screen.getByRole("status")).toHaveTextContent("正在压缩上下文");
  });

  it("renders the durable completion row", () => {
    render(<ContextCompactionFeedback state={completed.state} />);
    expect(screen.getByRole("status")).toHaveTextContent("上下文已压缩");
    expect(screen.getByText(/2,000 tokens/)).toBeInTheDocument();
  });

  it("renders failures as an alert", () => {
    render(
      <ContextCompactionFeedback
        state={{
          id: "cmp",
          status: "failed",
          startedAt: "",
          requestId: null,
          error: "摘要服务超时",
        }}
      />,
    );
    expect(screen.getByRole("alert")).toHaveTextContent("摘要服务超时");
  });
});
