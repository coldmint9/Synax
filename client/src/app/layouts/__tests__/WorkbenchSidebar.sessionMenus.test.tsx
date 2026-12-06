import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import type { ProjectSummary } from "../../../shared/state/shellStore";
import { useShellStore } from "../../../shared/state/shellStore";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { WorkbenchSidebar } from "../WorkbenchSidebar";

const navigate = vi.hoisted(() => vi.fn());

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
  useLocation: () => ({ pathname: "/projects/a/sessions", search: "" }),
}));

const noop = () => {};


const rail = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("../../../features/agent-workspace/useSessionList", () => ({
  useSessionList: () => ({
    ensureLoaded: noop,
    isProjectReady: true,
    groups: rail.rows,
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
    togglePin: noop,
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

vi.mock("../../../features/agent-workspace/PinnedSessionSection", () => ({
  PinnedSessionSection: () => <div data-testid="pinned-seat" />,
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

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "a1",
    projectId: "a",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "goal",
    status: "completed",
    title: "修复工作区和会话列表改版",
    prompt: "修复工作区和会话列表改版",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    sessionMetadata: {},
    ...overrides,
  };
}

const project = (id: string, name: string): ProjectSummary =>
  ({ id, name, status: "healthy" }) as ProjectSummary;
const projects = [project("a", "Alpha"), project("b", "Beta")];


function renderOpenWorkspace() {
  window.localStorage.setItem(
    "synax-workspace-open",
    JSON.stringify(["a"]),
  );
  return render(
    <ContextMenuProvider>
      <WorkbenchSidebar
        collapsed={false}
        onToggleCollapsed={noop}
        currentProjectId="a"
        projects={projects}
        onCreateProject={noop}
        onRemoveProject={async () => {}}
      />
    </ContextMenuProvider>,
  );
}

const railMoreButton = (container: HTMLElement) =>
  container.querySelector<HTMLElement>(
    ".workspace-sidebar__sessions .session-list-delete",
  );

beforeEach(() => {
  window.localStorage.clear();
  navigate.mockClear();
  rail.rows = [
    {
      key: "today",
      label: "今天",
      count: 1,
      collapsed: false,
      sessions: [
        { session: makeSession(), depth: 0, children: [], expanded: false },
      ],
    },
  ];
  useShellStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      locale: "zh",
      sessionListDisplayMode: "title",
      sessionListClusterByIntent: false,
    },
  }));
});

describe("workspace rail session rows", () => {
  it("keeps the row's own more button on the rail", () => {
    const { container } = renderOpenWorkspace();

    const more = railMoreButton(container);
    expect(more).not.toBeNull();
    expect(more).toHaveAttribute("aria-haspopup", "menu");
    expect(more).toHaveAttribute("aria-label", "更多操作");
  });

  it("opens the full conversation menu from that button", async () => {
    const { container } = renderOpenWorkspace();

    fireEvent.click(railMoreButton(container)!);

    expect(await screen.findByRole("menuitem", { name: "打开" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "重命名" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "归档" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "永久删除" })).toBeTruthy();
  });

  it("opens the same menu from a right click on the row", async () => {
    const { container } = renderOpenWorkspace();
    const row = container.querySelector(".workspace-sidebar__sessions .session-list-item")!;

    fireEvent.contextMenu(row);

    expect(await screen.findByRole("menuitem", { name: "重命名" })).toBeTruthy();
    expect(screen.getByRole("menuitem", { name: "永久删除" })).toBeTruthy();
  });

  it("keeps pinning reachable next to the dialog actions", async () => {
    const { container } = renderOpenWorkspace();

    fireEvent.click(railMoreButton(container)!);

    expect(await screen.findByRole("menuitem", { name: "置顶" })).toBeTruthy();
  });
});
