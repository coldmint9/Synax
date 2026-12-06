import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { beforeEach, expect, it, vi } from "vitest";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { useRightPanelHomeStore } from "../../features/agent-workspace/state/rightPanelHomeStore";
import { useSessionWorkspaceStore } from "../../features/agent-workspace/state/sessionWorkspaceStore";
import { useShellStore } from "../../shared/state/shellStore";
import SessionsPage from "./SessionsPage";


const backgroundTasks = vi.hoisted(() => ({ live: 0, total: 0 }));

vi.mock(
  "../../features/agent-workspace/super-coding/SuperWorkflowBoard",
  () => ({
    SuperWorkflowBoard: () => null,
    useBackgroundTaskCounts: () => backgroundTasks,
  }),
);
vi.mock("../../features/agent-workspace/useSessionDetailPolling", () => ({
  useSessionDetailPolling: () => {},
}));
vi.mock("../../features/agent-workspace/useSessionLiveStream", () => ({
  useSessionLiveStream: () => {},
}));
vi.mock("../../features/agent-workspace/useSessionRouteSync", () => ({
  useSessionRouteSync: () => {},
}));
vi.mock("../../shared/hooks/useMediaQuery", () => ({
  
  useMediaQuery: (query: string) => query.includes("1280"),
}));
vi.mock("../../features/agent-workspace/SessionTranscript", () => ({
  SessionTranscript: () => <div data-testid="transcript" />,
}));
vi.mock("../../features/agent-workspace/SessionListPanel", () => ({
  SessionListPanel: () => null,
}));
vi.mock("../../features/agent-workspace/SessionWorkspacePanel", () => ({
  SessionWorkspacePanel: () => null,
}));
vi.mock("../../features/agent-workspace/SessionComposer", () => ({
  SessionComposer: () => null,
}));
vi.mock("../../features/agent-workspace/AgentCommandRail", () => ({
  AgentCommandRail: () => null,
}));
vi.mock("../../features/agent-workspace/SideChatPanel", () => ({
  SideChatPanel: () => null,
}));
vi.mock("../../features/agent-workspace/SubagentConversationPanel", () => ({
  SubagentConversationPanel: () => null,
}));
vi.mock("../../features/agent-workspace/WorkspaceWidgetDock", () => ({
  WorkspaceWidgetDock: () => null,
}));

function mount() {
  return render(
    <MemoryRouter initialEntries={["/projects/project/sessions?session=parent"]}>
      <Routes>
        <Route
          path="/projects/:projectId/sessions"
          element={<SessionsPage />}
        />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  backgroundTasks.live = 0;
  backgroundTasks.total = 0;
  useRightPanelHomeStore.setState({ tab: "widgets", focusRunId: null });
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    projectId: "project",
    selectedSessionId: "parent",
    panelOpen: true,
    sessions: [{ id: "parent", status: "completed" } as AgentSession],
  });
  useSessionWorkspaceStore.setState({ sessions: {} });
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
});

it("keeps the right panel whole while the session has no background tasks", () => {
  const { container } = mount();
  expect(container.querySelector(".session-side-panel")).toHaveAttribute(
    "data-view",
    "widgets",
  );
  expect(screen.queryByRole("tablist")).toBeNull();
});

it("splits widgets and background tasks only once tasks exist", () => {
  backgroundTasks.live = 1;
  backgroundTasks.total = 2;
  const { container } = mount();

  const tabs = screen.getByRole("tablist");
  const taskTab = within(tabs).getByRole("tab", { name: /后台任务/ });
  expect(taskTab.textContent).toContain("1");

  fireEvent.click(taskTab);
  expect(container.querySelector(".session-side-panel")).toHaveAttribute(
    "data-view",
    "workflows",
  );
});

it("falls back to widgets when a remembered tasks tab has no board", () => {
  useRightPanelHomeStore.setState({ tab: "workflows" });
  const { container } = mount();
  expect(container.querySelector(".session-side-panel")).toHaveAttribute(
    "data-view",
    "widgets",
  );
  expect(screen.queryByRole("tablist")).toBeNull();
});
