import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  cleanup,
  fireEvent,
  render as testingRender,
  screen,
  within,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";

const render: typeof testingRender = (ui, options) => testingRender(ui, {
  wrapper: ({ children }) => <MemoryRouter><ContextMenuProvider>{children}</ContextMenuProvider></MemoryRouter>,
  ...options,
});
import { projectApi } from "../../../adapters/transport/project";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import type { WorkspaceEnvironmentView } from "../workspaceEnvironmentView";
import { configApi } from "../../../adapters/transport/config";
import { useShellStore } from "../../../shared/state/shellStore";
import { WorkspaceDashboard } from "../WorkspaceDashboard";
import { useAgentSessionStore } from "../state/agentSessionStore";
import {
  useSessionWorkspaceStore,
  workspaceLayoutOf,
} from "../state/sessionWorkspaceStore";

vi.mock("../SessionBackgroundTasks", () => ({
  SessionBackgroundTasks: () => null,
}));

const environment: WorkspaceEnvironmentView = {
  sessionId: "session-1",
  projectId: "proj-1",
  rootId: "proj-1",
  name: "Project",
  role: "primary",
  status: "ready",
  repositories: [],
  workspacePath: "/fixture/example-client/.worktrees/feature",
  branch: "feature/dynamic-workflow-refactor",
  headCommitSha: "5e5727b0abcdef0123456789",
  dirty: true,
  additions: 585,
  deletions: 138,
  changedFiles: [
    {
      path: "src/views/chat-cli/index.vue",
      status: "modified",
      additions: 40,
      deletions: 12,
      staged: false,
      untracked: false,
    },
    {
      path: "src/views/cli_chat/components/blocks/BlockAsk.vue",
      status: "added",
      additions: 62,
      deletions: 0,
      staged: true,
      untracked: false,
    },
    {
      path: "notes.md",
      status: "untracked",
      additions: 4,
      deletions: 0,
      staged: false,
      untracked: true,
    },
  ],
  agentChangedFiles: [],
  outputFiles: [
    "src/views/cli_chat/index.vue",
    "src/views/cli_chat/utils/toolDisplay.js",
  ],
  subagents: [
    {
      id: "sub-1",
      parentSessionId: "session-1",
      profileId: "explorer",
      status: "completed",
      title: null,
      prompt:
        "## Investigation Task\n用只读方式深度调研 src/views/cli_chat 目录",
      updatedAt: "2026-09-10T00:00:00.000Z",
      completedAt: "2026-09-10T00:10:00.000Z",
      resultSummary: null,
    },
    {
      id: "sub-2",
      parentSessionId: "session-1",
      profileId: "worker",
      status: "running",
      title: "Writer",
      prompt: "重写 BlockTool.vue",
      updatedAt: "2026-09-10T00:20:00.000Z",
      completedAt: null,
      resultSummary: null,
    },
  ],
  refreshedAt: "2026-09-10T00:30:00.000Z",
};

function renderDashboard(overrides: Partial<WorkspaceEnvironmentView> = {}) {
  return render(
    <WorkspaceDashboard
      sessionId="session-1"
      environment={{ ...environment, ...overrides }}
      loading={false}
      reload={() => {}}
    />,
  );
}

describe("WorkspaceDashboard", () => {
  beforeEach(() => {
  vi.spyOn(projectApi, "listGitWorkspaces").mockImplementation(() => new Promise(() => {}));
    useSessionWorkspaceStore.setState({ sessions: {}, layouts: {} });
    useAgentSessionStore.setState({
      selectedSessionId: "session-1",
      sessionTodos: [],
    });
  });

  afterEach(() => {
    cleanup();
    localStorage.removeItem("synax:workspace:disclosure:session-1:changes");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, editor: "system" },
    }));
  });

  it("divides the snapshot into one card per component group", () => {
    const { container } = renderDashboard();

    expect(screen.getByText("feature/dynamic-workflow-refactor")).toBeTruthy();

    expect(screen.queryByRole("button", { name: /^Subagents/ })).toBeNull();
    expect(screen.getByRole("button", { name: "变更" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "产出文件" })).toBeTruthy();
    expect(screen.getByText("已暂存 1")).toBeTruthy();
    expect(container.querySelectorAll("[data-file-type-icon]")).toHaveLength(5);
    expect(
      container.querySelector('[data-file-type-icon="index.vue"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-file-type-icon="notes.md"]'),
    ).not.toBeNull();
  });

  it("renders the output files in one files panel without tabs or count statistics", () => {
    const { container } = renderDashboard({ outputFiles: ["docs/result.md"] });
    const panel = container.querySelector<HTMLElement>(
      '[data-dashboard-panel="files"]',
    )!;
    expect(container.querySelectorAll('[data-dashboard-panel="files"]')).toHaveLength(1);
    expect(panel.querySelector('[role="tablist"]')).toBeNull();
    expect(panel.querySelector(".ws-card-count")).toBeNull();
    expect(within(panel).getByText("result.md")).toBeInTheDocument();
    expect(within(panel).queryByText("输入源")).toBeNull();
  });

  it("keeps one disclosure for the output files", () => {
    renderDashboard();
    const toggle = screen.getByRole("button", { name: "产出文件" });
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("toolDisplay.js")).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByText("toolDisplay.js")).toBeInTheDocument();
  });

  it("shows the saved file opener in the file menu and launches the selected app", async () => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, editor: "cursor", locale: "zh" },
    }));
    const openFile = vi.spyOn(configApi, "openFile").mockResolvedValue();
    renderDashboard();
    fireEvent.contextMenu(screen.getByText("toolDisplay.js"));
    fireEvent.click(await screen.findByRole("menuitem", { name: "用Cursor打开" }));
    await waitFor(() => expect(openFile).toHaveBeenCalledExactlyOnceWith(
      `${environment.workspacePath}/src/views/cli_chat/utils/toolDisplay.js`,
    ));
  });

  it("opens diff and file tabs from the card rows", () => {
    renderDashboard();

    fireEvent.click(screen.getByText("BlockAsk.vue"));
    expect(
      workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs,
    ).toMatchObject([
      {
        id: "diff:src/views/cli_chat/components/blocks/BlockAsk.vue",
        kind: "diff",
      },
    ]);

    fireEvent.click(screen.getByText("toolDisplay.js"));
    expect(
      workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs,
    ).toMatchObject([
      {
        id: "diff:src/views/cli_chat/components/blocks/BlockAsk.vue",
        kind: "diff",
      },
      { id: "file:src/views/cli_chat/utils/toolDisplay.js", kind: "file" },
    ]);

  });

  it("switches git changes between tree and flat views while input files stay flat", () => {
    const { container } = renderDashboard();

    const gitCard = screen
      .getByRole("button", { name: "变更" })
      .closest(".ws-card");
    const filesCard = screen
      .getByRole("button", { name: "产出文件" })
      .closest(".ws-card");

    fireEvent.click(screen.getByRole("button", { name: "目录视图" }));
    expect(
      gitCard?.querySelector('[data-directory-path="src/views"]'),
    ).not.toBeNull();
    expect(filesCard?.querySelector(".ws-tree-folder")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "blocks" }));
    expect(screen.queryByText("BlockAsk.vue")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "平铺视图" }));
    expect(screen.getByText("BlockAsk.vue")).toBeTruthy();
    expect(gitCard?.querySelector(".ws-tree-folder")).toBeNull();
    expect(screen.getByRole("button", { name: "变更" })).toHaveAttribute("aria-expanded", "true");

    expect(container.querySelector(".ws-row-dir")).toBeNull();
    expect(screen.queryByText("src/views/chat-cli")).toBeNull();
  });

  it("collapses the changes list, keeps the header controls, and remembers the session preference", () => {
    const { unmount } = renderDashboard();
    const toggle = screen.getByRole("button", { name: "变更" });
    const card = toggle.closest(".ws-card") as HTMLElement;

    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("notes.md")).toBeInTheDocument();
    fireEvent.click(toggle);

    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("notes.md")).toBeNull();
    expect(within(card).getByText("+106")).toBeInTheDocument();
    expect(within(card).getByRole("button", { name: "平铺视图" })).toBeInTheDocument();

    unmount();
    renderDashboard();
    const restoredToggle = screen.getByRole("button", { name: "变更" });
    expect(restoredToggle).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("notes.md")).toBeNull();

    fireEvent.click(restoredToggle);
    expect(restoredToggle).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("notes.md")).toBeInTheDocument();
  });

  describe("Git header line total", () => {
    const gitHead = () =>
      screen
        .getByRole("button", { name: "变更" })
        .closest(".ws-card-head") as HTMLElement;
    const file = (path: string, additions: number, deletions: number) => ({
      path,
      status: "modified" as const,
      additions,
      deletions,
      staged: false,
      untracked: false,
    });

    it("sums the listed rows instead of trusting the environment counters", () => {
      renderDashboard();
      const head = gitHead();

      const stat = within(head).getByText("+106").closest(".ws-row-diff");
      expect(within(head).getByText("-12")).toBeInTheDocument();
      expect(stat).toHaveAttribute("title", "共变更 118 行");
      expect(within(head).queryByText("+585")).toBeNull();
    });

    it("keeps the staged count next to the total", () => {
      renderDashboard();
      const head = gitHead();

      expect(within(head).getByText("已暂存 1")).toBeInTheDocument();
      expect(within(head).getByText("+106")).toBeInTheDocument();
    });

    it("shows only the side that has changed lines", () => {
      renderDashboard({
        changedFiles: [file("docs/a.md", 3, 0), file("docs/b.md", 4, 0)],
      });
      const head = gitHead();

      expect(within(head).getByText("+7")).toBeInTheDocument();
      expect(head.querySelector(".text-danger")).toBeNull();
    });

    it("omits the total when no line changed or nothing is changed", () => {
      renderDashboard({ changedFiles: [file("bin/logo.png", 0, 0)] });
      expect(gitHead().querySelector(".ws-card-summary")).toBeNull();
      cleanup();

      renderDashboard({ changedFiles: [], dirty: false });
      expect(gitHead().querySelector(".ws-row-diff")).toBeNull();
    });
  });

  it("ignores an old per-repository collapse preference on the shared Git card", () => {
    const key = "synax:workspace:disclosure:session-1:primary:changes";
    localStorage.setItem(key, "false");
    try {
      const { container } = renderDashboard({ repositories: [{ ...environment, rootId: "primary", name: "API", role: "primary", status: "ready" }] });
      const panel = container.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
      expect(panel.querySelector(".ws-card")).toHaveAttribute("data-open", "true");
      expect(within(panel).getByText("notes.md")).toBeInTheDocument();
      expect(within(panel).getByRole("button", { name: "平铺视图" })).toBeInTheDocument();
    } finally { localStorage.removeItem(key); }
  });

  it.each([true, false])(
    "omits the repository state badge when dirty is %s",
    (dirty) => {
      const { container } = renderDashboard({ dirty });
      expect(
        container.querySelector(".ws-repo-head .ws-repo-state"),
      ).toBeNull();
      expect(
        screen.getByRole("button", { name: /切换 Git 分支/ }),
      ).toBeInTheDocument();
    },
  );

  it("shows the empty Git panel while hiding empty file and subagent sections", () => {
    renderDashboard({
      changedFiles: [],
      dirty: false,
      outputFiles: [],
      subagents: [],
    });

    expect(screen.queryByRole("button", { name: /^Subagents/ })).toBeNull();
    const panel = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    expect(within(panel).getByText("无变更")).toBeInTheDocument();
    expect(panel.querySelector(".ws-changes-viewport")).toBeNull();
    expect(screen.queryByText("暂无读取文件")).toBeNull();
    expect(screen.queryByText("还没有产出物")).toBeNull();
    expect(screen.queryByText("产出文件")).toBeNull();
    
    expect(screen.getByRole("button", { name: "Git 操作" })).toBeEnabled();
    expect(screen.getByRole("button", { name: "刷新工作区" })).toBeEnabled();
  });

  it("gives a single project the same standalone Git changes panel", () => {
    const repository = {
      ...environment,
      rootId: "primary",
      name: "Synax",
      role: "primary" as const,
      status: "ready" as const,
    };
    render(
      <WorkspaceDashboard
        sessionId="session-1"
        environment={{ ...environment, repositories: [repository] }}
      />,
    );

    expect(document.querySelectorAll('[data-dashboard-panel="changes"]')).toHaveLength(1);
    expect(document.querySelector('[data-dashboard-panel="repository"]')).toBeNull();
    const panel = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    expect(within(panel).getByRole("button", { name: "变更" })).toBeInTheDocument();
    expect(within(panel).getByText("BlockAsk.vue")).toBeInTheDocument();
    expect(panel.querySelector(".ws-changes-viewport")).not.toBeNull();
    expect(panel.querySelector(".ws-card .ws-card")).toBeNull();
  });

  it("keeps the single-project switcher row and an empty Git panel when clean", () => {
    const repository = {
      ...environment,
      rootId: "primary",
      name: "Synax",
      role: "primary" as const,
      status: "ready" as const,
      branch: "main",
      dirty: false,
      changedFiles: [],
      outputFiles: [],
    };
    const { container } = render(
      <WorkspaceDashboard
        sessionId="session-1"
        environment={{ ...environment, repositories: [repository] }}
      />,
    );
    const projects = within(screen.getByRole("region", { name: "工作区项目" }));
    expect(projects.getByRole("button", { name: /^Synax/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    const panel = container.querySelector<HTMLElement>(
      '[data-dashboard-panel="changes"]',
    )!;
    expect(within(panel).getByText("无变更")).toBeInTheDocument();
    expect(container.querySelector(".ws-changes-viewport")).toBeNull();
    expect(
      container.querySelector('[data-dashboard-panel="repository"]'),
    ).toBeNull();
  });

  it("mounts the change list in the capped viewport when dirty", () => {
    const repository = {
      ...environment,
      rootId: "primary",
      name: "Synax",
      role: "primary" as const,
      status: "ready" as const,
    };
    const { container } = render(
      <WorkspaceDashboard
        sessionId="session-1"
        environment={{ ...environment, repositories: [repository] }}
      />,
    );

    expect(container.querySelector(".ws-changes-viewport")).not.toBeNull();
    expect(container.querySelector(".ws-changes-rows")).not.toBeNull();
    expect(container.querySelector(".ws-changes-fade")).toHaveAttribute(
      "data-visible",
      "false",
    );
  });

  it("reflects the agent change status on each row", () => {
    const { container } = renderDashboard();

    const badges = [...container.querySelectorAll(".ws-badge")].map(
      (node) => node.textContent,
    );
    expect(badges).toEqual(["M", "A", "U"]);
  });

  it("reloads the snapshot from the repository card", () => {
    const reload = vi.fn();
    render(
      <WorkspaceDashboard
        sessionId="session-1"
        environment={environment}
        loading={false}
        reload={reload}
      />,
    );

    fireEvent.click(screen.getByLabelText("刷新工作区"));
    expect(reload).toHaveBeenCalledTimes(1);
    fireEvent.contextMenu(screen.getByLabelText("刷新工作区").closest(".ws-card--repo")!);
    fireEvent.click(screen.getByRole("menuitem", { name: "刷新工作区" }));
    expect(reload).toHaveBeenCalledTimes(2);
  });

  it("selects each project independently and keeps file tabs scoped to the active repository", () => {
    renderDashboard({ repositories: [
      { ...environment, rootId: "primary", name: "API", role: "primary", status: "ready" },
      { ...environment, rootId: "secondary", name: "Web", role: "reference", status: "ready", workspacePath: "/repos/web" },
    ] });
    const projects = within(screen.getByRole("region", { name: "工作区项目" }));
    expect(projects.getByRole("button", { name: /^API/ })).toHaveAttribute("aria-pressed", "true");
    expect(document.querySelectorAll('[data-dashboard-panel="changes"]')).toHaveLength(1);
    expect(document.querySelector(".ws-project-card")).toBeNull();
    const apiCard = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    fireEvent.click(within(apiCard).getByText("BlockAsk.vue"));
    fireEvent.click(screen.getAllByText("toolDisplay.js")[0]);
    fireEvent.click(projects.getByRole("button", { name: /^Web/ }));
    expect(projects.getByRole("button", { name: /^Web/ })).toHaveAttribute("aria-pressed", "true");
    const webCard = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    fireEvent.click(within(webCard).getByText("BlockAsk.vue"));
    fireEvent.click(screen.getAllByText("toolDisplay.js")[1]);
    const tabs = workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs;
    expect(tabs.map(tab => tab.rootId)).toEqual(["primary", "primary", "secondary", "secondary"]);
    expect(new Set(tabs.map(tab => tab.id)).size).toBe(4);
    expect(new Set([...document.querySelectorAll<HTMLElement>(".shadow-project-row .ws-project-folder-icon")].map(el => el.dataset.projectColor)).size).toBe(2);
  });

  it("follows the agent's checkout when it switches worktree mid-run", () => {
    renderDashboard({ repositories: [
      { ...environment, rootId: "api", name: "API", role: "primary", status: "ready", workspacePath: "/repos/api" },
      { ...environment, rootId: "web", name: "Web", role: "reference", status: "ready", workspacePath: "/repos/web" },
    ] });
    const projects = () => within(screen.getByRole("region", { name: "工作区项目" }));
    expect(projects().getByRole("button", { name: /^API/ })).toHaveAttribute("aria-pressed", "true");
    const checkout = (revision: number) => ({ id: "session-1", status: "running", activeRunId: "run", sessionMetadata: { backend: {
      executionRootId: "web", workspaceBindingRevision: revision,
      rootWorktrees: { web: { path: "/repos/web" } }, userWorktrees: { web: { path: "/repos/web" } },
    } } } as unknown as AgentSession);
    
    act(() => useAgentSessionStore.setState({ sessions: [checkout(1)] }));
    expect(projects().getByRole("button", { name: /^API/ })).toHaveAttribute("aria-pressed", "true");
    act(() => useAgentSessionStore.setState({ sessions: [checkout(2)] }));
    expect(projects().getByRole("button", { name: /^Web/ })).toHaveAttribute("aria-pressed", "true");
  });

  it("marks a missing repository and disables its write actions", () => {
    renderDashboard({ repositories: [{ ...environment, rootId: "missing", name: "Gone", role: "primary",
      status: "missing", changedFiles: [] }] });
    const goneCard = document.querySelector<HTMLElement>(
      '[data-dashboard-panel="repository"]',
    )!;
    expect(within(goneCard).getByText("目录缺失")).toBeInTheDocument();
    expect(within(goneCard).getByRole("button", { name: "Git 操作" })).toBeDisabled();
    expect(document.querySelector('[data-dashboard-panel="changes"]')).toBeNull();
  });

  it("restores the clicked Git file in its own repository in tree view", async () => {
    const restore = vi.spyOn(agentRuntimeApi, "restoreSessionFile")
      .mockResolvedValue({ rootId: "web", path: "notes.md", deleted: false });
    const confirm = vi.fn().mockReturnValue(true);
    vi.stubGlobal("confirm", confirm);
    renderDashboard({ repositories: [
      { ...environment, rootId: "api", name: "API", role: "primary", status: "ready", workspacePath: "/repos/api" },
      { ...environment, rootId: "web", name: "Web", role: "reference", status: "ready", workspacePath: "/repos/web" },
    ] });
    fireEvent.click(within(screen.getByRole("region", { name: "工作区项目" })).getByRole("button", { name: /^Web/ }));
    fireEvent.click(screen.getByRole("button", { name: "目录视图" }));
    const webCard = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    fireEvent.contextMenu(within(webCard).getByText("notes.md"));
    fireEvent.click(screen.getByRole("menuitem", { name: "回滚该文件的变更" }));
    await waitFor(() => expect(restore).toHaveBeenCalledWith("session-1", { path: "notes.md", rootId: "web" }));
    expect(confirm).toHaveBeenCalledOnce();
    restore.mockRestore();
  });

  it("keeps the active project and standalone Git panel when the workspace is reopened", () => {
    const snapshot: WorkspaceEnvironmentView = {
      ...environment,
      repositories: [
        {
          ...environment,
          rootId: "primary",
          name: "API",
          role: "primary",
          status: "ready",
        },
        {
          ...environment,
          rootId: "web",
          name: "Web",
          role: "reference",
          status: "ready",
        },
      ],
    };
    const view = render(
      <WorkspaceDashboard sessionId="session-1" environment={snapshot} />,
    );
    fireEvent.click(within(screen.getByRole("region", { name: "工作区项目" })).getByRole("button", { name: /^Web/ }));
    view.unmount();
    render(<WorkspaceDashboard sessionId="session-1" environment={snapshot} />);
    expect(within(screen.getByRole("region", { name: "工作区项目" })).getByRole("button", { name: /^Web/ })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "变更" })).toBeInTheDocument();
    expect(document.querySelector(".ws-project-card")).toBeNull();
  });

  it("opens a committed output in its owning repository without treating hand edits as outputs", () => {
    renderDashboard({
      outputFiles: ["docs/deliverable.md"],
      agentChangedFiles: [],
    });
    expect(
      screen.queryByRole("button", { name: /notes.md.*工作目录/ }),
    ).toBeNull();
    const outputRow = screen.getByRole("button", { name: "deliverable.md" });
    expect(outputRow.querySelector(".ws-row-sub")).toBeNull();
    expect(within(outputRow).queryByText("docs")).toBeNull();
    expect(within(outputRow).queryByText("Project")).toBeNull();
    fireEvent.click(outputRow);
    expect(
      workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs,
    ).toMatchObject([{ kind: "file", path: "docs/deliverable.md" }]);
  });

  it("keeps same-name outputs scoped to their owning repository", () => {
    renderDashboard({
      repositories: [
        {
          ...environment,
          rootId: "api",
          name: "API",
          role: "primary",
          status: "ready",
          outputFiles: ["result.md"],
        },
        {
          ...environment,
          rootId: "web",
          name: "Web",
          role: "reference",
          status: "ready",
          outputFiles: ["result.md"],
        },
      ],
    });
    const filesCard = screen
      .getByRole("button", { name: "产出文件" })
      .closest(".ws-card")!;
    const outputs = within(filesCard).getAllByRole("button", {
      name: /result\.md/,
    });
    fireEvent.click(outputs[0]);
    fireEvent.click(outputs[1]);
    expect(
      workspaceLayoutOf(useSessionWorkspaceStore.getState()).tabs.map((tab) => tab.rootId),
    ).toEqual(["api", "web"]);
  });

  it("no longer renders a progress panel for session todos", () => {
    useAgentSessionStore.setState({
      selectedSessionId: "session-1",
      sessionTodos: [
        { id: "todo-1", label: "Review outputs", status: "in_progress" },
      ],
    });
    const { container } = renderDashboard();
    expect(
      container.querySelector('[data-dashboard-panel="progress"]'),
    ).toBeNull();
    expect(screen.queryByText("任务进度")).toBeNull();
    expect(screen.queryByText("Progress")).toBeNull();
    expect(screen.queryByText("Review outputs")).toBeNull();
  });

  it("renders a standalone Git changes card for multiple projects with only the view controls", () => {
    renderDashboard({ repositories: [
      { ...environment, rootId: "primary", name: "API", role: "primary", status: "ready" },
      { ...environment, rootId: "second", name: "Web", role: "reference", status: "ready", branch: "web-branch", changedFiles: [] },
      { ...environment, rootId: "third", name: "Docs", role: "reference", status: "ready", branch: "docs-branch" },
    ] });
    const panel = document.querySelector<HTMLElement>('[data-dashboard-panel="changes"]')!;
    expect(document.querySelectorAll(".shadow-project-row")).toHaveLength(3);
    expect(within(panel).getByRole("button", { name: "变更" })).toBeInTheDocument();
    expect(panel.querySelector(".ws-card .ws-card")).toBeNull();
    expect(panel.querySelector(".ws-project-repository")).toBeNull();
    expect(within(panel).getByRole("button", { name: "目录视图" })).toBeInTheDocument();
    expect(within(panel).getByRole("button", { name: "平铺视图" })).toBeInTheDocument();
    expect(panel.querySelector(".ws-changes-viewport")).not.toBeNull();
    fireEvent.click(within(screen.getByRole("region", { name: "工作区项目" })).getByRole("button", { name: /^Web/ }));
    expect(within(panel).queryByText("BlockAsk.vue")).toBeNull();
    expect(panel.querySelector(".ws-empty")).not.toBeNull();
  });

  it("keeps long branch names ellipsized without losing their full value", async () => {
    const longBranch = "feature/monthly-settlement-reporting";
    const longName = "hp-finance-server-with-an-extremely-long-project-name";
    renderDashboard({
      repositories: [
        { ...environment, rootId: "primary", name: "API", role: "primary", status: "ready" },
        {
          ...environment,
          rootId: "long",
          name: longName,
          role: "reference",
          status: "ready",
          branch: longBranch,
        },
        { ...environment, rootId: "third", name: "Third", role: "reference", status: "ready" },
      ],
    });

    const rows = document.querySelectorAll(".shadow-project-row");
    expect(rows).toHaveLength(3);

    expect(rows[1]).toHaveAttribute("title", expect.stringContaining(longBranch));

    
    expect(screen.getByTitle(longName)).toBeTruthy();
  });
  it("keeps the plan card out of the drawer while the conversation has no plan", async () => {
    const listPlans = vi
      .spyOn(agentRuntimeApi, "listSessionPlans")
      .mockResolvedValue({ plans: [] });
    useAgentSessionStore.setState({ sessions: [] });

    renderDashboard();

    await waitFor(() =>
      expect(screen.getByRole("button", { name: "变更" })).toBeInTheDocument(),
    );
    expect(document.querySelector('[data-dashboard-panel="plans"]')).toBeNull();
    expect(screen.queryByRole("heading", { name: "计划" })).toBeNull();
    expect(listPlans).not.toHaveBeenCalled();
  });

  it("lists stored plan revisions and opens the clicked one as a plan tab", async () => {
    const plan = (revision: number) => ({
      id: `plan-${revision}`,
      sessionId: "session-1",
      projectId: "proj-1",
      revision,
      status: "saved" as const,
      title: `Plan v${revision}`,
      objective: "Ship it.",
      steps: [],
      acceptanceCriteria: [],
      humanAcceptanceCriteria: [],
      assumptions: [],
      risks: [],
      createdAt: "2026-11-05T06:00:00.000Z",
      updatedAt: "2026-11-05T06:30:00.000Z",
    });
    vi.spyOn(agentRuntimeApi, "listSessionPlans").mockResolvedValue({
      plans: [plan(2), plan(1)],
    });
    useAgentSessionStore.setState({
      sessions: [
        {
          id: "session-1",
          status: "waiting_input",
          sessionMetadata: { plan: plan(2) },
        } as never,
      ],
    });

    renderDashboard();

    const panel = await waitFor(() => {
      const element = document.querySelector<HTMLElement>(
        '[data-dashboard-panel="plans"]',
      );
      expect(element).not.toBeNull();
      return element!;
    });

    fireEvent.click(
      within(panel).getByRole("button", { name: "查看计划 v1: Plan v1" }),
    );

    const layout = workspaceLayoutOf(useSessionWorkspaceStore.getState());
    expect(layout.tabs).toEqual([
      expect.objectContaining({
        kind: "plan",
        title: "计划 v1",
        plan: { sessionId: "session-1", revision: 1 },
      }),
    ]);
  });
});
