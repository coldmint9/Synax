import type { ReactNode } from "react";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { AgentCommandRail } from "../AgentCommandRail";
import { useAgentSessionStore } from "../state/agentSessionStore";
import type {
  AgentSession,
  PermissionDecision,
} from "../../../adapters/transport/agentRuntime";
vi.mock("../SessionComposer", () => ({
  SessionComposer: ({ statusSlot }: { statusSlot?: ReactNode }) => (
    <div>
      {statusSlot}
      <textarea aria-label="Draft" />
    </div>
  ),
}));
vi.mock("../SessionFileChangeIsland", () => ({
  SessionFileChangeIsland: ({
    sessionId,
    isRunning,
  }: {
    sessionId: string;
    isRunning: boolean;
  }) => (
    <div
      data-testid="file-summary"
      data-session-id={sessionId}
      data-running={String(isRunning)}
    />
  ),
}));
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("releases the approval row after the last permission is resolved", async () => {
  const reply = vi.fn(async () => {});
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [
      {
        id: "one",
        profileId: "planner",
        sessionMetadata: null,
      } as AgentSession,
    ],
    permissions: [
      {
        id: "p1",
        sessionId: "one",
        action: "ask",
        patterns: ["file.txt"],
        resolvedAt: null,
        metadata: {},
      } as PermissionDecision,
    ],
    replyPermission: reply,
  });
  const view = render(
    <div className="agent-page-shell">
      <div className="session-chat-scroll" />
      <AgentCommandRail
        sessionId="one"
        projectId="project"
        focus={false}
      />
    </div>,
  );
  expect(view.container.querySelector(".agent-command-rail")).toBeInTheDocument();
  await userEvent.click(screen.getByRole("button", { name: "permAllowOnce" }));
  expect(reply).toHaveBeenCalledWith("p1", "once");
  act(() => useAgentSessionStore.setState({ permissions: [] }));
  expect(view.container.querySelector(".agent-command-rail")).toBeNull();
});

it("hides the composer for a workspace viewer without unmounting its input", () => {
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    sessions: [
      {
        id: "one",
        profileId: "synax",
        sessionMetadata: { source: "session-page", mode: "chat" },
      } as AgentSession,
    ],
  });
  const props = {
    sessionId: "one",
    projectId: "project",
    focus: false,
  };
  const view = render(<AgentCommandRail {...props} />);
  const input = screen.getByRole("textbox");
  view.rerender(<AgentCommandRail {...props} hidden />);
  expect(input.isConnected).toBe(true);
  expect(input.closest(".agent-command-rail")).toHaveAttribute("hidden");
  view.rerender(<AgentCommandRail {...props} />);
  expect(screen.getByRole("textbox")).toBe(input);
});

it.each(["running", "completed"])(
  "keeps the file summary above the composer for a %s session while reading history",
  (status) => {
    useAgentSessionStore.setState({
      ...useAgentSessionStore.getInitialState(),
      sessions: [
        {
          id: "one",
          profileId: "synax",
          status,
          sessionMetadata: { source: "session-page", mode: "chat" },
        } as AgentSession,
      ],
    });
    
    const props = {
      sessionId: "one",
      projectId: "project",
      focus: false,
      showFileSummary: false,
    };
    const view = render(<AgentCommandRail {...props} />);
    const summary = screen.getByTestId("file-summary");
    expect(summary).toHaveAttribute("data-session-id", "one");
    expect(summary).toHaveAttribute(
      "data-running",
      String(status === "running"),
    );
    expect(summary.nextElementSibling).toBe(screen.getByRole("textbox"));
    view.rerender(<AgentCommandRail {...props} readingHistory />);
    expect(screen.getByTestId("file-summary")).toBe(summary);
    expect(summary).toBeVisible();
  },
);
