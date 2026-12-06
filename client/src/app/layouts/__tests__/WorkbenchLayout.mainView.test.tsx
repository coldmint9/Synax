import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { projectApi } from "../../../adapters/transport/project";
import { useShellStore } from "../../../shared/state/shellStore";
import { useFlowStore } from "../../../features/flow/data/flow-store";
import WorkbenchLayout from "../WorkbenchLayout";

vi.mock("../../../adapters/transport/project", () => ({
  projectApi: { deleteProject: vi.fn(), getProject: vi.fn() },
}));
vi.mock("../WorkbenchHeader", () => ({
  WorkbenchHeader: ({
    activePanel,
    onPanelToggle,
  }: {
    activePanel: string | null;
    onPanelToggle: (panel: string) => void;
  }) => (
    <div>
      <output data-testid="active-panel">{activePanel ?? ""}</output>
      <button type="button" onClick={() => onPanelToggle("sessions")}>
        Open work
      </button>
    </div>
  ),
}));
vi.mock("../WorkbenchSidebar", () => ({
  WorkbenchSidebar: () => null,
}));
vi.mock("../../../features/git/GitToolbarPortal", () => ({
  GitToolbarProvider: ({ children }: { children: ReactNode }) => children,
}));
vi.mock("../../../features/agent-workspace/SessionEnvironmentContext", () => ({
  SessionEnvironmentProvider: ({ children }: { children: ReactNode }) =>
    children,
}));
vi.mock("../../../features/terminal/TerminalDrawer", () => ({
  TerminalDrawer: () => null,
}));
vi.mock("../../../features/project-create/ProjectCreateDialog", () => ({
  ProjectCreateDialog: () => null,
}));
vi.mock("../../../shared/ui/ToastContainer", () => ({
  ToastContainer: () => null,
}));
vi.mock("../CachedWorkbenchPage", () => ({
  PageLoading: () => <span>Loading workspace</span>,
}));
vi.mock("../../pages/SessionsPage", () => ({
  default: () => <span>Workspace sessions</span>,
}));
vi.mock("../../../shared/hooks/useAgentPermissionNotifier", () => ({
  useAgentPermissionNotifier: () => {},
}));
vi.mock("../../../shared/hooks/useDesktopNotification", () => ({
  useDesktopNotification: () => {},
}));
vi.mock("../../../shared/hooks/useTaskNotificationListener", () => ({
  useTaskNotificationListener: () => {},
}));
vi.mock("../../../features/agent-workspace/useRuntimeSSE", () => ({
  useRuntimeSSE: () => {},
}));

function Location() {
  const location = useLocation();
  return (
    <output data-testid="location">{location.pathname + location.search}</output>
  );
}

function mount(initialRoute: string) {
  return render(
    <MemoryRouter initialEntries={[initialRoute]}>
      <Location />
      <Routes>
        <Route element={<WorkbenchLayout />}>
          <Route path="/" element={<span>Global home</span>} />
          <Route path="/flow" element={<span data-testid="flow-page">Flow conversation</span>} />
          <Route path="/projects/:projectId/sessions" element={null} />
          <Route path="/projects/:projectId/*" element={null} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useFlowStore.getState().reset();
  useFlowStore.getState().setDirectory([
    {
      member: { agentId: "a1", name: "调研", role: "研究", hue: 200 },
      channels: [
        { channelId: "g1", name: "synax迭代", kind: "group" },
        { channelId: "d1", name: "调研", kind: "direct" },
      ],
      directChannelId: "d1",
    },
  ]);
  useFlowStore.getState().setSummaries([
    {
      channelId: "d1",
      projectId: "ws-a",
      name: "调研",
      kind: "direct",
      headSeq: 1,
      lastPreview: "",
      lastAt: "2026-03-02T00:00:00Z",
      unread: 0,
      activeThreads: 0,
    },
    {
      channelId: "g1",
      projectId: "ws-a",
      name: "synax迭代",
      kind: "group",
      headSeq: 1,
      lastPreview: "",
      lastAt: "2026-03-01T00:00:00Z",
      unread: 0,
      activeThreads: 0,
    },
  ]);
  useShellStore.setState({
    preferences: { ...useShellStore.getInitialState().preferences, defaultHome: "last-project" },
    projects: [
      { id: "ws-a", name: "A", updatedAt: "2026-10-01T00:00:00.000Z" },
    ],
    projectsLoaded: true,
    currentProjectId: "ws-a",
  });
  vi.mocked(projectApi.getProject).mockResolvedValue(null);
});

afterEach(() => {
  cleanup();
  useShellStore.setState(useShellStore.getInitialState());
  useFlowStore.getState().reset();
});

describe("workbench main view in the layout", () => {
  it("keeps the Work tab selected on /flow and does not treat it as a session page", () => {
    mount("/flow?channel=g1");
    expect(screen.getByTestId("active-panel")).toHaveTextContent("sessions");
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
    expect(screen.getByTestId("flow-page")).toBeVisible();
    expect(screen.queryByText("Workspace sessions")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open work" }));
    expect(screen.getByTestId("location")).toHaveTextContent("/flow?channel=g1");
  });

  it("stays on the conversation when ?view=board is present and does not offer a board switch", async () => {
    mount("/projects/ws-a/sessions?session=s1&view=board");
    expect(await screen.findByText("Workspace sessions")).toBeVisible();
    expect(screen.queryByTestId("workbench-board")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "看板" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "对话" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/projects/ws-a/sessions?session=s1&view=board",
    );
    expect(screen.getByTestId("active-panel")).toHaveTextContent("sessions");
  });

  it("keeps a selected bot conversation visible without a workbench heading", () => {
    mount("/flow?channel=d1");
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
    expect(screen.getByTestId("flow-page")).toBeVisible();
    expect(screen.queryByRole("button", { name: "看板" })).not.toBeInTheDocument();
    expect(screen.queryByTestId("workbench-board")).not.toBeInTheDocument();
  });

  it("omits the new-session heading and lead copy on the empty composer", async () => {
    mount("/projects/ws-a/sessions/new");
    expect(await screen.findByText("Workspace sessions")).toBeVisible();
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
    expect(screen.queryByText("新会话")).not.toBeInTheDocument();
    expect(
      screen.queryByText("不必先选人，写第一句就会成为标题"),
    ).not.toBeInTheDocument();
  });

  it("keeps a Flow channel conversation visible when an old ?view=board link is opened", () => {
    mount("/flow?channel=g1&view=board");
    expect(screen.queryByTestId("workbench-board")).not.toBeInTheDocument();
    expect(screen.getByTestId("flow-page")).toBeVisible();
    expect(screen.getByTestId("location")).toHaveTextContent(
      "/flow?channel=g1&view=board",
    );
    expect(screen.queryByTestId("workbench-main-head")).not.toBeInTheDocument();
  });
});
