import { act, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  agentRuntimeApi,
  type AgentSession,
  type SessionEnvironmentSubagent,
} from "../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "../../features/agent-workspace/state/agentSessionStore";
import { useSessionWorkspaceStore } from "../../features/agent-workspace/state/sessionWorkspaceStore";
import { SWITCH_TRANSITION_MIN_MS } from "../../features/agent-workspace/useSwitchTransition";
import { ContextMenuProvider } from "../../shared/ui/context-menu/ContextMenuProvider";
import { useShellStore } from "../../shared/state/shellStore";
import SessionsPage from "./SessionsPage";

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
  useMediaQuery: () => true,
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
vi.mock("../../features/agent-workspace/SubagentConversationPanel", () => ({
  SubagentConversationPanel: () => null,
}));
vi.mock("../../features/agent-workspace/WorkspaceWidgetDock", () => ({
  WorkspaceWidgetDock: () => null,
}));
const environment = vi.hoisted(() => ({
  subagents: [] as SessionEnvironmentSubagent[],
}));
vi.mock("../../features/agent-workspace/SessionEnvironmentContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../features/agent-workspace/SessionEnvironmentContext")>()),
  useSessionWorkspaceEnvironment: () => ({ environment }),
}));
vi.mock("../../features/agent-workspace/SideChatPanel", () => ({
  SideChatPanel: ({ onCollapse }: { onCollapse: () => void }) => (
    <div data-testid="side-chat-panel">
      <button type="button" onClick={onCollapse}>
        收起侧边聊天
      </button>
    </div>
  ),
}));

function mount() {
  return render(
    <MemoryRouter initialEntries={["/projects/project/sessions/parent"]}>
      <SessionsPage />
    </MemoryRouter>,
  );
}


function mountWithWorkspaceTabs() {
  return render(
    <MemoryRouter initialEntries={["/projects/project/sessions/parent"]}>
      <ContextMenuProvider>
        <SessionsPage />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "zh" },
  }));
  useAgentSessionStore.setState({
    ...useAgentSessionStore.getInitialState(),
    projectId: "project",
    selectedSessionId: "parent",
    panelOpen: true,
    sessions: [
      { id: "parent", status: "completed" } as AgentSession,
      { id: "other", status: "completed" } as AgentSession,
    ],
  });
  useSessionWorkspaceStore.setState({ sessions: {} });
  environment.subagents = [];
  vi.spyOn(agentRuntimeApi, "readSideChat").mockResolvedValue({ session: null });
});
afterEach(() => {
  vi.restoreAllMocks();
  useSessionWorkspaceStore.setState({ sessions: {}, layouts: {} });
  useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
});

async function settleSwitch() {
  await act(async () => {
    await new Promise((resolve) =>
      window.setTimeout(resolve, SWITCH_TRANSITION_MIN_MS + 20),
    );
  });
}

it("collapses the side chat into a pill and restores the expanded layout per conversation", async () => {
  mount();
  expect(
    screen.queryByRole("button", { name: "打开侧边聊天" }),
  ).not.toBeInTheDocument();

  act(() =>
    useSessionWorkspaceStore.getState().attachSideChat("parent", "side"),
  );
  expect(screen.getByTestId("side-chat-panel")).toBeInTheDocument();

  fireEvent.click(screen.getByRole("button", { name: "收起侧边聊天" }));
  expect(screen.queryByTestId("side-chat-panel")).not.toBeInTheDocument();
  expect(
    useSessionWorkspaceStore.getState().sessions.parent.sideChat,
  ).toEqual({ sessionId: "side", open: false });

  fireEvent.click(screen.getByRole("button", { name: "打开侧边聊天" }));
  expect(screen.getByTestId("side-chat-panel")).toBeInTheDocument();

  
  act(() => useAgentSessionStore.setState({ selectedSessionId: "other" }));
  await settleSwitch();
  expect(
    screen.queryByRole("button", { name: "打开侧边聊天" }),
  ).not.toBeInTheDocument();
  act(() => useAgentSessionStore.setState({ selectedSessionId: "parent" }));
  await settleSwitch();
  expect(screen.getByTestId("side-chat-panel")).toBeInTheDocument();
});

it("keeps the expanded side chat when another activity panel replaces the page", () => {
  const view = mount();
  act(() =>
    useSessionWorkspaceStore.getState().attachSideChat("parent", "side"),
  );
  view.unmount();

  mount();
  expect(screen.getByTestId("side-chat-panel")).toBeInTheDocument();
});

it("docks the subagent entry in the same edge stack as the collapsed side chat", () => {
  environment.subagents = [
    {
      id: "child",
      parentSessionId: "parent",
      subagentName: "林墨",
      roleName: "探索员",
      profileId: "explorer",
      status: "completed",
      title: null,
      prompt: "检查布局",
      updatedAt: "2026-10-08T00:00:00Z",
      completedAt: null,
      resultSummary: null,
    },
  ];
  mount();
  act(() =>
    useSessionWorkspaceStore.getState().attachSideChat("parent", "side"),
  );
  fireEvent.click(screen.getByRole("button", { name: "收起侧边聊天" }));

  const stack = document.querySelector(".work-edge-tabs");
  expect(stack).not.toBeNull();
  
  expect(stack).toContainElement(
    screen.getByRole("button", { name: "打开侧边聊天" }),
  );
});

it("keeps the edge stack below the workspace tab strip", () => {
  environment.subagents = [
    {
      id: "child",
      parentSessionId: "parent",
      subagentName: "林墨",
      roleName: "探索员",
      profileId: "explorer",
      status: "completed",
      title: null,
      prompt: "检查布局",
      updatedAt: "2026-10-08T00:00:00Z",
      completedAt: null,
      resultSummary: null,
    },
  ];
  
  useSessionWorkspaceStore.setState({
    layouts: {
      default: {
        tabs: [
          { id: "tab-child", kind: "subagent", sessionId: "child", title: "林墨" },
        ],
        activeTabId: null,
        presentation: "dock",
      },
    },
  });
  mountWithWorkspaceTabs();
  act(() =>
    useSessionWorkspaceStore.getState().attachSideChat("parent", "side"),
  );
  fireEvent.click(screen.getByRole("button", { name: "收起侧边聊天" }));

  const strip = document.querySelector(".workspace-tab-bar");
  const surface = document.querySelector(".work-conversation-surface");
  expect(strip).not.toBeNull();
  expect(surface).not.toBeNull();
  
  expect(strip?.nextElementSibling).toBe(surface);
  expect(surface).toContainElement(
    screen.getByRole("button", { name: "打开侧边聊天" }),
  );
});
