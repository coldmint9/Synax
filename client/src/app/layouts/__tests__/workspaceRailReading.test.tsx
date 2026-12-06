import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { WorkbenchSidebar } from "../WorkbenchSidebar";
import { useShellStore } from "../../../shared/state/shellStore";
import type { ProjectSummary } from "../../../shared/state/shellStore";
import { useAgentSessionStore } from "../../../features/agent-workspace/state/agentSessionStore";
import type {
  SessionGroup,
  SessionTreeNode,
} from "../../../features/agent-workspace/useSessionList";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";








vi.mock("react-router-dom", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react-router-dom")>()),
  useNavigate: () => () => {},
  useLocation: () => ({ pathname: "/projects/a/sessions", search: "" }),
}));

const noop = () => {};

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    projectId: "a",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: "Run a command",
    prompt: "hello",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    completedAt: null,
    resultSummary: "收尾摘要",
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    ...overrides,
  };
}

function makeNode(session: AgentSession): SessionTreeNode {
  return { session, depth: 0, children: [], expanded: false };
}

const railGroups: SessionGroup[] = [
  {
    key: "today",
    label: "今天",
    collapsible: true,
    collapsed: false,
    count: 2,
    statusCounts: { success: 2 },
    sessions: [
      makeNode(makeSession({ id: "sess-1", title: "梳理侧栏" })),
      makeNode(makeSession({ id: "sess-2", title: "补测试" })),
    ],
  },
];

vi.mock("../../../features/agent-workspace/useSessionList", () => ({
  useSessionList: () => ({
    ensureLoaded: noop,
    isProjectReady: true,
    groups: railGroups,
    viewCounts: { workflow: 0 },
    hasMore: false,
    isLoading: false,
    error: null,
    selectedId: null,
    isLoadingMore: false,
    hasPinned: false,
    select: noop,
    toggleGroup: noop,
    toggleExpand: noop,
    togglePin: async () => {},
    loadMore: noop,
    openNewDraft: noop,
    deleteSession: async () => [],
    refresh: async () => {},
  }),
}));

vi.mock("../../../features/agent-workspace/SessionToolbarPortal", () => ({
  SessionToolbarContent: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("../../../features/agent-workspace/SessionArchiveDialog", () => ({
  SessionArchiveDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="archive" /> : null,
}));

vi.mock(
  "../../../features/agent-workspace/projectSessionBadges",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../../features/agent-workspace/projectSessionBadges")
    >()),
    useProjectSessionBadges: () => ({ badges: {}, refresh: async () => {} }),
  }),
);

const project = (id: string, name: string): ProjectSummary =>
  ({ id, name, status: "healthy" }) as ProjectSummary;

function renderRail() {
  return render(
    <ContextMenuProvider>
      <WorkbenchSidebar
        collapsed={false}
        onToggleCollapsed={noop}
        currentProjectId="a"
        projects={[project("a", "Alpha")]}
        onCreateProject={noop}
        onRemoveProject={async () => {}}
      />
    </ContextMenuProvider>,
  );
}

const rowNodes = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(".session-list-item"),
];
const reveals = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(".session-list-preview-reveal"),
];
const groupLabels = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>(
    ".session-list-section-label, .session-list-section-toggle",
  ),
];

beforeEach(() => {
  window.localStorage.clear();
  useAgentSessionStore.setState({
    projectId: "a",
    readSessionMarkers: {},
    selectedSessionId: null,
    messages: [],
    sessionDetailCache: {},
    childSessions: {},
  });
  useShellStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      locale: "zh",
      sessionListDisplayMode: "preview",
      sessionListClusterByIntent: false,
    },
  }));
  useShellStore.getState().setSessionListDisplayMode("preview");
});

describe("rail reading switches", () => {
  it("re-reads every row when the display mode switch is pressed", () => {
    const { container } = renderRail();

    
    expect(rowNodes(container)).toHaveLength(2);
    expect(
      rowNodes(container).filter((row) =>
        row.classList.contains("session-list-item--title-only"),
      ),
    ).toHaveLength(0);
    expect(reveals(container)).toHaveLength(2);
    for (const reveal of reveals(container)) {
      expect(reveal).toHaveAttribute("data-expanded", "true");
      expect(reveal).toHaveAttribute("aria-hidden", "false");
    }

    fireEvent.click(screen.getByRole("button", { name: "仅标题" }));

    
    expect(useShellStore.getState().preferences.sessionListDisplayMode).toBe(
      "title",
    );
    expect(
      rowNodes(container).filter((row) =>
        row.classList.contains("session-list-item--title-only"),
      ),
    ).toHaveLength(2);
    for (const reveal of reveals(container)) {
      expect(reveal).toHaveAttribute("data-expanded", "false");
      expect(reveal).toHaveAttribute("aria-hidden", "true");
    }

    fireEvent.click(screen.getByRole("button", { name: "标题与摘要" }));
    expect(
      rowNodes(container).filter((row) =>
        row.classList.contains("session-list-item--title-only"),
      ),
    ).toHaveLength(0);
  });

  it("names the intent groups only after the cluster switch is pressed", () => {
    const { container } = renderRail();

    
    expect(rowNodes(container)).toHaveLength(2);
    expect(groupLabels(container)).toHaveLength(0);

    fireEvent.click(
      screen.getByRole("button", { name: "按意图分类聚合会话" }),
    );

    expect(useShellStore.getState().preferences.sessionListClusterByIntent).toBe(
      true,
    );
    expect(groupLabels(container)).toHaveLength(1);
    expect(groupLabels(container)[0]).toHaveTextContent("今天");

    fireEvent.click(
      screen.getByRole("button", { name: "按意图分类聚合会话" }),
    );
    expect(groupLabels(container)).toHaveLength(0);
  });

  it("keeps all three switches on the pressed state the row reads", () => {
    renderRail();

    const cluster = screen.getByRole("button", { name: "按意图分类聚合会话" });
    const title = screen.getByRole("button", { name: "仅标题" });
    const preview = screen.getByRole("button", { name: "标题与摘要" });

    expect(preview).toHaveAttribute("aria-pressed", "true");
    expect(title).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(title);
    expect(title).toHaveAttribute("aria-pressed", "true");
    expect(preview).toHaveAttribute("aria-pressed", "false");
    expect(cluster).toHaveAttribute("aria-pressed", "false");
  });
});
