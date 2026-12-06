import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { WorkbenchSidebar } from "../WorkbenchSidebar";
import { useShellStore } from "../../../shared/state/shellStore";
import type { ProjectSummary } from "../../../shared/state/shellStore";
import { saveLastOpenedWorkspaceId } from "../../../features/workspace/lastOpenedWorkspace";
import { useFlowEntryStore } from "../../../features/flow/flow-entry";
import { useFlowStore } from "../../../features/flow/data/flow-store";
import { useAgentSessionStore } from "../../../features/agent-workspace/state/agentSessionStore";
import {
  reportRenderedSessionRows,
  resetRenderedSessionRows,
} from "../../../features/agent-workspace/renderedSessionRows";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";

const navigate = vi.hoisted(() => vi.fn());

const route = vi.hoisted(() => ({ pathname: "/projects/a/sessions", search: "" }));

vi.mock("react-router-dom", () => ({
  useNavigate: () => navigate,
  useLocation: () => route,
}));

const noop = () => {};

vi.mock("../../../features/agent-workspace/useSessionList", () => ({
  useSessionList: () => ({
    ensureLoaded: noop,
    isProjectReady: true,
    groups: [],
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

vi.mock("../../../features/agent-workspace/SessionTimeGroups", () => ({
  SessionTimeGroups: ({ hideGroupHeaders }: { hideGroupHeaders?: boolean }) => (
    <div
      data-testid="rail-session-groups"
      data-hide-headers={String(hideGroupHeaders === true)}
    />
  ),
}));

vi.mock("../../../features/agent-workspace/SessionArchiveDialog", () => ({
  SessionArchiveDialog: ({ open }: { open: boolean }) =>
    open ? <div role="dialog" aria-label="archive" /> : null,
}));

vi.mock("../../../features/agent-workspace/PinnedSessionSection", () => ({
  PinnedSessionSection: ({ selectedId }: { selectedId: string | null }) => (
    <div data-testid="pinned-seat" data-selected={selectedId ?? ""} />
  ),
}));

vi.mock("../../../features/flow/data/flow-list-sync", () => ({
  useFlowListSync: () => {},
}));

vi.mock("../../../features/flow/ui/MemberSettings", () => ({
  MemberSettings: () => null,
}));

vi.mock("../../../features/agent-workspace/WorkspaceDirectoryTree", () => ({
  WorkspaceDirectoryTree: ({ projectId }: { projectId: string }) => (
    <nav aria-label="工作区目录树" data-project={projectId} />
  ),
}));

vi.mock("../../../features/agent-workspace/projectSessionBadges", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../features/agent-workspace/projectSessionBadges")
  >()),
  useProjectSessionBadges: () => ({ badges: {}, refresh: async () => {} }),
}));

const project = (id: string, name: string): ProjectSummary =>
  ({ id, name, status: "healthy" }) as ProjectSummary;

const projects = [project("a", "Alpha"), project("b", "Beta")];

function renderSidebar(
  props: Partial<React.ComponentProps<typeof WorkbenchSidebar>> = {},
) {
  return render(
    <WorkbenchSidebar
      collapsed={false}
      onToggleCollapsed={noop}
      currentProjectId="a"
      projects={projects}
      onCreateProject={noop}
      onRemoveProject={async () => {}}
      {...props}
    />,
  );
}

beforeEach(() => {
  window.localStorage.clear();
  navigate.mockClear();
  route.pathname = "/projects/a/sessions";
  route.search = "";
  resetRenderedSessionRows();
  useAgentSessionStore.setState({ sessions: [] });
  useFlowEntryStore.setState({ enabled: false, loaded: true });
  useFlowStore.getState().reset();
  useShellStore.setState((state) => ({
    preferences: {
      ...state.preferences,
      locale: "zh",
      sessionListDisplayMode: "preview",
      sessionListClusterByIntent: false,
    },
  }));
});

describe("workspace rail", () => {
  it("resizes the rail from its separator and remembers the width", () => {
    const { container } = renderSidebar();
    const separator = screen.getByRole("separator", {
      name: "调整工作区侧栏宽度",
    });
    expect(separator).toHaveAttribute("aria-valuenow", "302");
    expect(separator).toHaveAttribute("aria-valuemin", "220");
    expect(separator).toHaveAttribute("aria-valuemax", "420");

    fireEvent.keyDown(separator, { key: "ArrowRight" });

    expect(separator).toHaveAttribute("aria-valuenow", "322");
    expect(
      window.localStorage.getItem("synax-workspace-rail-width"),
    ).toBe("322");
    const aside = container.querySelector(".workspace-sidebar") as HTMLElement;
    expect(aside.style.getPropertyValue("--workspace-rail-width")).toBe(
      "322px",
    );
  });

  it("drops the old views rail: no panel switches, settings or home entries", () => {    renderSidebar();

    expect(screen.queryByRole("navigation", { name: "主导航" })).toBeNull();
    expect(screen.queryByText("视图")).toBeNull();
    for (const label of ["工作", "Git", "看板", "Flow", "设置", "首页"]) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
  });

  it("leaves the header to its switches: the workspace heading is gone", () => {
    const { container } = renderSidebar();

    expect(container.querySelector(".workspace-sidebar__title")).toBeNull();
    expect(screen.queryByText("工作区")).toBeNull();
    
    expect(container.querySelector(".workspace-sidebar__title-toggles")).not.toBeNull();
    expect(container.querySelector(".workspace-sidebar__title-actions")).not.toBeNull();
  });

  it("keeps creation in the title row instead of a footer button", () => {
    const onCreateProject = vi.fn();
    const { container } = renderSidebar({ onCreateProject });

    const create = screen.getByRole("button", { name: "新建工作区" });
    expect(create).toHaveClass("workspace-sidebar__title-action");
    expect(screen.getAllByRole("button", { name: "新建工作区" })).toHaveLength(1);
    fireEvent.click(create);
    expect(onCreateProject).toHaveBeenCalledOnce();
    
    expect(container.querySelector(".workspace-sidebar__create")).toBeNull();
    expect(container.querySelector(".workspace-sidebar__section-label")).toBeNull();
  });

  it("shows an open folder alongside the expanded workspace name", () => {
    const { container } = renderSidebar();

    expect(screen.getByRole("button", { name: "Alpha" }).querySelector(".lucide-folder-open")).toHaveAttribute("aria-hidden", "true");
    expect(container.querySelector(".workspace-sidebar__workspace-meta")).toBeNull();
    expect(container.querySelector(".workspace-sidebar__chevron")).toBeNull();
    expect(screen.queryByText("LOCAL")).toBeNull();
    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("leaves status dots to the session rows, not the workspace chip", () => {
    const { container } = renderSidebar();
    const alpha = screen.getByRole("button", { name: "Alpha" });

    expect(container.querySelector(".workspace-sidebar__activity")).toBeNull();
    expect(alpha.querySelector(".workspace-sidebar__activity")).toBeNull();
    expect(alpha.textContent).toBe("Alpha");
  });

  it("pins the new-session and more buttons in one slot per row", () => {
    const { container } = renderSidebar();
    const slots = [...container.querySelectorAll(".workspace-sidebar__row-actions")];

    expect(slots).toHaveLength(2);
    for (const slot of slots) {
      
      const buttons = [...slot.querySelectorAll("button")];
      expect(buttons).toHaveLength(2);
      expect(buttons[0]).toHaveClass("workspace-sidebar__new");
      expect(buttons[1]).toHaveClass("workspace-sidebar__more");
    }
  });

  it("marks the open row menu so its hidden slot stays revealed", async () => {
    const user = userEvent.setup();
    renderSidebar();

    const more = screen.getByRole("button", { name: "工作区操作: Alpha" });
    
    expect(more).not.toHaveAttribute("data-open");

    await user.click(more);

    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(more).toHaveAttribute("data-open");
  });

  it("seats pinned conversations above every workspace directory", () => {
    const { container } = renderSidebar();

    const seat = screen.getByTestId("pinned-seat");
    const list = container.querySelector(".workspace-sidebar__list")!;
    
    expect(list.contains(seat)).toBe(false);
    expect(
      seat.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("keeps workspaces as disclosures instead of a selection", () => {
    renderSidebar();

    expect(screen.getByRole("button", { name: "Alpha" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
    expect(screen.queryByLabelText("当前工作区")).toBeNull();
    expect(screen.queryByText(/当前/)).toBeNull();

    const beta = screen.getByRole("button", { name: "Beta" });
    expect(beta).toHaveAttribute("aria-expanded", "false");
    expect(beta.querySelector(".lucide-folder")).toBeInTheDocument();
    fireEvent.click(beta);
    expect(beta.querySelector(".lucide-folder-open")).toBeInTheDocument();
    
    expect(navigate).not.toHaveBeenCalled();
    expect(beta).toHaveAttribute("aria-expanded", "true");
  });

  it("expands and collapses every workspace from one control", () => {
    const { container } = renderSidebar();
    const expandedCount = () =>
      container.querySelectorAll(".workspace-sidebar__sessions").length;

    expect(expandedCount()).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: "全部展开" }));
    expect(expandedCount()).toBe(2);

    fireEvent.click(screen.getByRole("button", { name: "全部折叠" }));
    expect(expandedCount()).toBe(0);
    expect(
      screen.getAllByRole("button", { expanded: false }).length,
    ).toBeGreaterThanOrEqual(2);
  });

  it("keeps the session reading toggles in the title row", () => {
    const { container } = renderSidebar();

    const row = container.querySelector(".workspace-sidebar__title-row");
    const toggles = container.querySelector(".workspace-sidebar__title-toggles");
    const newChat = container.querySelector(".workspace-sidebar__new-chat");
    expect(row).not.toBeNull();
    expect(toggles).not.toBeNull();
    expect(newChat).not.toBeNull();
    
    expect(row!.contains(toggles!)).toBe(true);
    expect(container.querySelector(".workspace-sidebar__toolbar")).toBeNull();
    expect(
      toggles!.compareDocumentPosition(newChat!) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);

    expect(screen.getByRole("button", { name: "按意图分类聚合会话" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "标题与摘要" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );

    fireEvent.click(screen.getByRole("button", { name: "仅标题" }));
    expect(useShellStore.getState().preferences.sessionListDisplayMode).toBe(
      "title",
    );
    fireEvent.click(screen.getByRole("button", { name: "按意图分类聚合会话" }));
    expect(
      useShellStore.getState().preferences.sessionListClusterByIntent,
    ).toBe(true);
  });

  it("spells the intent groups out only while clustering is on", () => {
    renderSidebar();
    const groups = () => screen.getAllByTestId("rail-session-groups");

    expect(groups()).toHaveLength(1);
    
    expect(groups()[0]).toHaveAttribute("data-hide-headers", "true");

    fireEvent.click(screen.getByRole("button", { name: "按意图分类聚合会话" }));

    expect(useShellStore.getState().preferences.sessionListClusterByIntent).toBe(
      true,
    );
    
    expect(groups()[0]).toHaveAttribute("data-hide-headers", "false");
  });

  it("creates a session inside the workspace whose row owns the button", () => {
    renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "新建会话: Beta" }));
    expect(navigate).toHaveBeenCalledWith("/projects/b/sessions/new");
  });

  it("replaces the search field with one new-chat entry", () => {
    const { container } = renderSidebar();

    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(container.querySelector(".workspace-sidebar__search")).toBeNull();
    expect(screen.getByRole("button", { name: "新聊天" })).toHaveClass(
      "workspace-sidebar__new-chat",
    );
  });

  it("opens a new chat in the workspace on screen", () => {
    renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "新聊天" }));
    expect(navigate).toHaveBeenCalledWith("/projects/a/sessions/new");
  });

  it("falls back to the last workspace the user was in", () => {
    
    saveLastOpenedWorkspaceId("b");
    renderSidebar({ currentProjectId: "" });

    fireEvent.click(screen.getByRole("button", { name: "新聊天" }));
    expect(navigate).toHaveBeenCalledWith("/projects/b/sessions/new");
  });

  it("has nothing to open before the first workspace exists", () => {
    renderSidebar({ projects: [], currentProjectId: "" });

    expect(screen.getByRole("button", { name: "新聊天" })).toBeDisabled();
    expect(screen.getByText("还没有工作区")).toBeInTheDocument();
  });

  it("keeps the directory-tree switch in the pill for the open workspace", () => {
    renderSidebar();

    expect(
      screen.getByRole("button", { name: "切换到工作区目录树" }),
    ).toHaveAttribute("aria-pressed", "false");
  });

  it("swaps the conversation index for the workspace tree and remembers it", () => {
    const { container } = renderSidebar();

    fireEvent.click(screen.getByRole("button", { name: "切换到工作区目录树" }));

    
    expect(screen.getByRole("navigation", { name: "工作区目录树" })).toHaveAttribute(
      "data-project",
      "a",
    );
    expect(container.querySelector(".workspace-sidebar__list")).toBeNull();
    expect(screen.queryByTestId("pinned-seat")).toBeNull();
    
    expect(window.localStorage.getItem("synax-sessions-sidebar-view")).toBe(
      "workspace",
    );
  });

  it("restores the remembered tree view and switches back to sessions", () => {
    window.localStorage.setItem("synax-sessions-sidebar-view", "workspace");
    renderSidebar();

    const toggle = screen.getByRole("button", { name: "切换到会话列表" });
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("navigation", { name: "工作区目录树" })).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(screen.getByTestId("pinned-seat")).toBeInTheDocument();
    expect(screen.queryByRole("navigation", { name: "工作区目录树" })).toBeNull();
    expect(window.localStorage.getItem("synax-sessions-sidebar-view")).toBe(
      "sessions",
    );
  });

  it("keeps the manage-workspace entry while the tree owns the rail", () => {
    window.localStorage.setItem("synax-sessions-sidebar-view", "workspace");
    renderSidebar();

    
    fireEvent.click(screen.getByRole("button", { name: "管理工作区: Alpha" }));

    expect(navigate).toHaveBeenCalledWith("/workspaces/a/manage", {
      state: { workspaceReturnTo: "/projects/a/sessions" },
    });
  });

  it("hosts the rail switches in the toolbar and archives the open workspace", () => {
    const onToggleCollapsed = vi.fn();
    renderSidebar({ onToggleCollapsed });

    fireEvent.click(screen.getByRole("button", { name: "收起侧栏" }));
    expect(onToggleCollapsed).toHaveBeenCalledOnce();

    fireEvent.click(screen.getByRole("button", { name: "归档不活跃会话" }));
    expect(screen.getByRole("dialog", { name: "archive" })).toBeInTheDocument();
  });
});


describe("workbench rail levels", () => {
  function seedFlow() {
    useFlowEntryStore.setState({ enabled: true, loaded: true });
    useFlowStore.getState().setSummaries([
      {
        channelId: "g1",
        projectId: "a",
        name: "synax迭代",
        kind: "group",
        headSeq: 1,
        lastPreview: "进度",
        lastAt: "2026-03-01T00:00:00Z",
        unread: 0,
        activeThreads: 1,
      },
      {
        channelId: "d1",
        projectId: "a",
        name: "调研",
        kind: "direct",
        headSeq: 1,
        lastPreview: "好",
        lastAt: "2026-04-01T00:00:00Z",
        unread: 0,
        activeThreads: 0,
        waitingThreads: 1,
      },
    ]);
    useFlowStore.getState().setDirectory([
      {
        member: { agentId: "a1", name: "调研", role: "研究", hue: 10 },
        channels: [
          { channelId: "g1", name: "synax迭代", kind: "group" },
          { channelId: "d1", name: "调研", kind: "direct" },
        ],
        directChannelId: "d1",
      },
    ]);
  }

  it("orders pinned, workspace projects, then one Flow Bot level", () => {
    seedFlow();
    const { container } = renderSidebar();

    const pinned = screen.getByTestId("pinned-seat");
    const projects = screen.getByTestId("projects-section");
    const flowBots = screen.getByTestId("flow-bots-section");

    const order = [pinned, projects, flowBots];
    for (let index = 0; index < order.length - 1; index++) {
      expect(
        order[index].compareDocumentPosition(order[index + 1]) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
    }

    expect(projects).toHaveTextContent("工作区项目");
    
    expect(flowBots).toHaveTextContent("Flow Bot");
    expect(flowBots).not.toHaveTextContent("#synax迭代");
    expect(flowBots).toHaveTextContent("调研");
    expect(screen.queryByTestId("recent-section")).toBeNull();
    expect(screen.queryByTestId("groups-section")).toBeNull();
    expect(screen.queryByTestId("bots-section")).toBeNull();
    const actions = flowBots.querySelector(".workspace-sidebar__level-actions");
    expect(actions).not.toBeNull();
    expect(
      within(actions as HTMLElement)
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["请一位 bot"]);
    expect(container.querySelector(".workspace-sidebar__flow")).toBeNull();
    expect(screen.queryByText("员工")).toBeNull();
    expect(screen.queryByText("联系人")).toBeNull();
    
    expect(projects.contains(flowBots)).toBe(false);
  });

  it("keeps the Flow Bot seat outside the scrolling index, at the bottom", () => {
    seedFlow();
    const { container } = renderSidebar();

    const scroll = container.querySelector(".workspace-sidebar__scroll");
    const footer = container.querySelector(".workspace-sidebar__footer");
    expect(scroll).not.toBeNull();
    expect(footer).not.toBeNull();

    
    expect(scroll!.contains(screen.getByTestId("pinned-seat"))).toBe(true);
    expect(scroll!.contains(screen.getByTestId("projects-section"))).toBe(true);
    
    expect(scroll!.contains(footer!)).toBe(false);
    expect(footer!.contains(screen.getByTestId("flow-bots-section"))).toBe(true);
    expect(
      scroll!.compareDocumentPosition(footer!) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  const seedSession = (id: string, title: string) => {
    const session = {
      id,
      projectId: "a",
      parentSessionId: null,
      childSessionIds: [],
      nodeId: null,
      profileId: "goal",
      status: "completed",
      title,
      prompt: title,
      contextSnapshotId: null,
      thinkingMode: "standard",
      createdAt: "2026-01-01T00:00:00Z",
      updatedAt: "2026-05-01T00:00:00Z",
      completedAt: null,
      resultSummary: null,
      blockedReason: null,
      skillIds: [],
      activeRunId: null,
      pendingResumeToken: null,
      model: null,
      sessionMetadata: {},
    } as AgentSession;
    useAgentSessionStore.setState({ sessions: [session] });
  };

  it("keeps one mark for the current session: the open branch owns it", () => {
    route.search = "?session=s1";
    seedSession("s1", "多头像渲染性能优化");
    renderSidebar();

    
    expect(screen.getByTestId("pinned-seat")).toHaveAttribute("data-selected", "");
  });

  it("hands the mark to the seat when the branch paints other rows", () => {
    route.search = "?session=s1";
    seedSession("s1", "多头像渲染性能优化");
    
    reportRenderedSessionRows("rail:branch:a", ["other"]);
    renderSidebar();

    expect(screen.getByTestId("pinned-seat")).toHaveAttribute("data-selected", "s1");
  });

  it("hands the mark to the seat while that branch is folded", () => {
    route.search = "?session=s1";
    seedSession("s1", "多头像渲染性能优化");
    renderSidebar();
    fireEvent.click(screen.getByRole("button", { name: "Alpha" }));

    expect(screen.getByTestId("pinned-seat")).toHaveAttribute("data-selected", "s1");
  });

  it("leaves the active channel mark to the directory that owns it", () => {
    seedFlow();
    useFlowStore.getState().setActiveChannel("d1");
    route.pathname = "/flow";
    renderSidebar();

    const flowBots = screen.getByTestId("flow-bots-section");
    expect(within(flowBots).queryByRole("button", { name: "#synax迭代" })).toBeNull();
    expect(within(flowBots).getByRole("button", { name: "调研" })).toHaveAttribute("aria-current", "true");
  });

  it("does not offer a group from the rail, and opens a direct without a Flow mode switch", () => {
    seedFlow();
    renderSidebar();
    const flowBots = screen.getByTestId("flow-bots-section");
    expect(within(flowBots).queryByRole("button", { name: "#synax迭代" })).toBeNull();
    fireEvent.click(within(flowBots).getByRole("button", { name: "调研" }));
    expect(navigate).toHaveBeenCalledWith("/flow?channel=d1");
    expect(navigate).not.toHaveBeenCalledWith("/flow?channel=g1");
  });

  it("hides the Flow Bot level while the experimental Flow entry is off", () => {
    useFlowEntryStore.setState({ enabled: false, loaded: true });
    renderSidebar();
    expect(screen.queryByTestId("flow-bots-section")).toBeNull();
    expect(screen.getByTestId("projects-section")).toBeInTheDocument();
  });

  it("folds the projects level and remembers the disclosure", () => {
    renderSidebar();
    const projects = screen.getByTestId("projects-section");
    const toggle = within(projects).getByRole("button", { name: "工作区项目" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(within(projects).getByRole("button", { name: "Alpha" })).toBeInTheDocument();

    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(within(projects).queryByRole("button", { name: "Alpha" })).toBeNull();
    expect(window.localStorage.getItem("synax-workbench-projects-collapsed")).toBe("1");
  });
});
