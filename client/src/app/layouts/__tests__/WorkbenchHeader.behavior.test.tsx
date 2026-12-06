import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { useState, type ReactNode } from "react";
import { WorkQuickActions } from "../../../features/agent-workspace/WorkQuickActions";
import { SessionToolbarProvider } from "../../../features/agent-workspace/SessionToolbarPortal";
import { WorkbenchHeader } from "../WorkbenchHeader";
import { GitToolbarProvider } from "../../../features/git/GitToolbarPortal";
import { useTerminalStore } from "../../../features/terminal/terminalStore";
import {
  useShellStore,
  type ProjectSummary,
} from "../../../shared/state/shellStore";
import { useAgentSessionStore } from "../../../features/agent-workspace/state/agentSessionStore";
import { useApiConnectivityStore } from "../../../shared/lib/apiConnectivity";
import type { ProjectSessionBadge } from "../../../features/agent-workspace/projectSessionBadges";
import { setFlowEntryEnabled, useFlowEntryStore } from "../../../features/flow/flow-entry";

const badgeState = vi.hoisted(() => ({ badges: {} as Record<string, ProjectSessionBadge> }));
const gitState = vi.hoisted(() => ({
  snapshot: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en", t: (key: string) => key }),
}));
vi.mock("../../../features/agent-workspace/projectSessionBadges", async (importOriginal) => ({
  ...await importOriginal<typeof import("../../../features/agent-workspace/projectSessionBadges")>(),
  useProjectSessionBadges: () => ({ badges: badgeState.badges, refresh: async () => {} }),
}));
vi.mock("../../../features/agent-workspace/workspaceGitStore", () => ({
  subscribeWorkspaceGit: (listener: () => void) => {
    gitState.listeners.add(listener);
    return () => gitState.listeners.delete(listener);
  },
  getWorkspaceGitSnapshot: () => gitState.snapshot,
  loadWorkspaceGit: async () => null,
}));
vi.mock("../useIslandPresence", () => ({
  useIslandPresence: (open: boolean) => ({ ref: () => {}, present: open }),
}));
vi.mock("../IslandSelection", () => ({
  IslandSelection: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
}));
const project = {
  id: "p",
  name: "Example",
  status: "healthy",
} as ProjectSummary;
const base = {
  chromeMode: "global" as const,
  activePanel: "sessions" as const,
  onPanelToggle: vi.fn(),
  hasProject: true,
  projectName: "Example",
  currentProjectId: "p",
  projects: [project],
  onProjectSwitch: vi.fn(),
  onCreateProject: vi.fn(),
  onRemoveProject: vi.fn(async () => {}),
};
function RouteMarker() {
  const location = useLocation();
  return <output data-testid="route">{location.pathname}</output>;
}
const wrapper = ({ children }: { children: ReactNode }) => (
  <MemoryRouter>
    {children}
    <RouteMarker />
  </MemoryRouter>
);
beforeEach(() => {
  badgeState.badges = {};
  gitState.snapshot = null;
  useFlowEntryStore.setState({ enabled: false, loaded: false });
  useAgentSessionStore.setState(useAgentSessionStore.getInitialState());
  useTerminalStore.setState({ open: false });
  useApiConnectivityStore.setState({
    browserOnline: true,
    apiReachable: "reachable",
    failureCount: 0,
    lastCheckedAt: null,
  });
  useShellStore.setState((s) => ({
    preferences: { ...s.preferences, locale: "en" },
  }));
});
afterEach(() => {
  vi.clearAllMocks();
  useTerminalStore.setState(useTerminalStore.getInitialState());
  useShellStore.setState(useShellStore.getInitialState());
});
async function openRemoval(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
  await user.click(
    await screen.findByRole("button", { name: "Workspace actions: Example" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "appRemoveProject: Example" }),
  );
  return screen.findByRole("dialog", { name: "appRemoveProject" });
}

describe("workbench action state", () => {
  it("hosts the widget toggle beside the global actions and removes it outside sessions", async () => {
    const user = userEvent.setup();
    function Harness({ panel }: { panel: "sessions" | "git" }) {
      const [expanded, setExpanded] = useState(true);
      return <SessionToolbarProvider>
        <WorkbenchHeader {...base} activePanel={panel} />
        <WorkQuickActions expanded={expanded} onToggle={() => setExpanded(value => !value)} controlsId="widgets" />
      </SessionToolbarProvider>;
    }
    const view = render(<Harness panel="sessions" />, { wrapper });
    const header = screen.getByRole("banner", { name: "Workspace toolbar" });
    const button = within(header).getByRole("button", { name: "Collapse work widgets" });
    expect(button.closest(".workbench-header__actions")).not.toBeNull();
    expect(button).toHaveAttribute("aria-controls", "widgets");
    expect(button.querySelector("svg.lucide-menu")).not.toBeNull();
    expect(button.querySelector(".lucide-panel-right-close, .lucide-panel-right-open")).toBeNull();
    const actions = header.querySelector(".workbench-header__actions") as HTMLElement;
    const buttons = within(actions).getAllByRole("button");
    const settings = within(actions).getByRole("button", { name: "appSettings" });
    expect(buttons[buttons.indexOf(settings) + 1]).toBe(button);
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(button).toHaveAccessibleName("Expand work widgets");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    await user.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    view.rerender(<Harness panel="git" />);
    expect(screen.queryByRole("button", { name: "Collapse work widgets" })).not.toBeInTheDocument();
    view.rerender(<Harness panel="sessions" />);
    expect(within(header).getByRole("button", { name: "Collapse work widgets" })).toHaveAttribute("aria-expanded", "true");
  });

  it("shows running sessions elsewhere and updates the count when switching workspaces or sessions finish", () => {
    badgeState.badges = {
      p: { waitingInput: 0, unreadFailed: 0, running: 4, unreadCompleted: 0, total: 4 },
      other: { waitingInput: 0, unreadFailed: 0, running: 2, unreadCompleted: 3, total: 5 },
      third: { waitingInput: 0, unreadFailed: 0, running: 1, unreadCompleted: 0, total: 1 },
      removed: { waitingInput: 10, unreadFailed: 10, running: 20, unreadCompleted: 0, total: 40 },
    };
    const props = {
      ...base,
      projects: [project, { ...project, id: "other", name: "Other" }, { ...project, id: "third", name: "Third" }],
    };
    const view = render(<WorkbenchHeader {...props} />, { wrapper });
    const trigger = screen.getByRole("button", { name: "appSwitchProject" });
    expect(trigger).toHaveTextContent("Example3");
    expect(trigger).toHaveAccessibleDescription("Active sessions in other workspaces: 3");

    view.rerender(<WorkbenchHeader {...props} currentProjectId="other" projectName="Other" />);
    expect(trigger).toHaveTextContent("Other5");
    expect(trigger).toHaveAccessibleDescription("Active sessions in other workspaces: 5");

    badgeState.badges = {
      p: { waitingInput: 0, unreadFailed: 0, running: 0, unreadCompleted: 4, total: 4 },
      other: { waitingInput: 2, unreadFailed: 3, running: 2, unreadCompleted: 3, total: 10 },
      third: { waitingInput: 0, unreadFailed: 0, running: 0, unreadCompleted: 1, total: 1 },
    };
    view.rerender(<WorkbenchHeader {...props} currentProjectId="other" projectName="Other" />);
    expect(trigger).toHaveTextContent("Other5");
    expect(trigger).toHaveAccessibleDescription("Unread completed sessions in other workspaces: 5");
    expect(trigger.querySelector(".workspace-activity")).toHaveAttribute("data-status", "unread");

    badgeState.badges.p = { waitingInput: 0, unreadFailed: 0, running: 0, unreadCompleted: 0, total: 0 };
    badgeState.badges.third = { ...badgeState.badges.p };
    view.rerender(<WorkbenchHeader {...props} currentProjectId="other" projectName="Other" />);
    expect(trigger).toHaveTextContent(/^Other$/);
    expect(trigger).not.toHaveAttribute("aria-describedby");
    expect(screen.getByText("No sessions need attention in other workspaces")).toHaveAttribute("role", "status");
  });

  it("prioritizes waiting over failed, running and unread completion in both trigger and workspace rows", async () => {
    const user = userEvent.setup();
    const props = { ...base, projects: [project, { ...project, id: "other", name: "Other" }] };
    badgeState.badges.other = { waitingInput: 1, unreadFailed: 2, running: 3, unreadCompleted: 4, total: 10 };
    const view = render(<WorkbenchHeader {...props} />, { wrapper });
    const trigger = screen.getByRole("button", { name: "appSwitchProject" });
    const activity = () => trigger.querySelector(".workspace-activity");
    expect(activity()).toHaveAttribute("data-status", "waiting");
    expect(activity()).toHaveTextContent("1");
    expect(trigger).toHaveAccessibleDescription("Sessions waiting on you in other workspaces: 1");
    await user.click(trigger);
    const list = await screen.findByRole("group", { name: "Workspaces" });
    expect(list.querySelector('.project-session-badge__dot')).toHaveAttribute("data-status", "waiting");
    expect(list.querySelector('.project-session-badge__count')).toHaveTextContent("1");
    await user.keyboard("{Escape}");

    badgeState.badges.other = { ...badgeState.badges.other, waitingInput: 0, total: 9 };
    view.rerender(<WorkbenchHeader {...props} />);
    expect(activity()).toHaveAttribute("data-status", "failed");
    expect(activity()).toHaveTextContent("2");
    expect(trigger).toHaveAccessibleDescription("Unread failed sessions in other workspaces: 2");

    badgeState.badges.other = { ...badgeState.badges.other, unreadFailed: 0, total: 7 };
    view.rerender(<WorkbenchHeader {...props} />);
    expect(activity()).toHaveAttribute("data-status", "running");
    expect(activity()).toHaveTextContent("3");

    badgeState.badges.other = { ...badgeState.badges.other, running: 0, total: 4 };
    view.rerender(<WorkbenchHeader {...props} />);
    expect(activity()).toHaveAttribute("data-status", "unread");
    expect(activity()).toHaveTextContent("4");
  });

  it("clears the selected workspace row immediately when switching", async () => {
    const user = userEvent.setup();
    const props = { ...base, projects: [project, { ...project, id: "other", name: "Other" }] };
    badgeState.badges = {
      p: { waitingInput: 0, unreadFailed: 0, running: 0, unreadCompleted: 8, total: 8 },
      other: { waitingInput: 1, unreadFailed: 2, running: 3, unreadCompleted: 4, total: 10 },
    };
    const view = render(<WorkbenchHeader {...props} />, { wrapper });
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    const list = await screen.findByRole("group", { name: "Workspaces" });
    expect(list.querySelector('[data-current="true"] .project-session-badge')).toBeNull();
    expect(list.querySelectorAll('.project-session-badge')).toHaveLength(1);

    await user.click(within(list).getByRole("button", { name: /^Other/ }));
    expect(base.onProjectSwitch).toHaveBeenCalledWith("other");
    view.rerender(<WorkbenchHeader {...props} currentProjectId="other" projectName="Other" />);
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    const reopened = await screen.findByRole("group", { name: "Workspaces" });
    expect(reopened.querySelector('[data-current="true"] .project-session-badge')).toBeNull();
  });

  it("keeps the workspace menu and navigation in the same header when entering a viewer", async () => {
    const user = userEvent.setup();
    const view = render(<WorkbenchHeader {...base} />, { wrapper });
    const header = screen.getByRole("banner", { name: "Workspace toolbar" });
    const switcher = screen.getByRole("button", { name: "appSwitchProject" });
    await user.click(switcher);
    const search = await screen.findByRole("textbox", { name: "Search workspaces" });
    await user.type(search, "Exam");
    view.rerender(<WorkbenchHeader {...base} chromeMode="workspaceFocus" />);
    expect(screen.getByRole("banner", { name: "Workspace toolbar" })).toBe(header);
    expect(screen.getByRole("button", { name: "appSwitchProject" })).toBe(switcher);
    expect(screen.getByRole("textbox", { name: "Search workspaces" })).toHaveValue("Exam");
    expect(within(header).getByRole("button", { name: "Work" })).toHaveTextContent("Work");
    expect(within(header).getByRole("button", { name: "Git" })).toHaveTextContent("Git");
  });

  it("filters workspaces and keeps the list behind the row actions", async () => {
    const user = userEvent.setup();
    render(
      <WorkbenchHeader
        {...base}
        projects={[project, { ...project, id: "other", name: "Other" }]}
      />,
      { wrapper },
    );
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    const search = await screen.findByRole("textbox", {
      name: "Search workspaces",
    });
    await user.type(search, "Other");
    expect(
      screen.queryByRole("button", { name: "Workspace actions: Example" }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole("button", { name: "Workspace actions: Other" }),
    );
    expect(await screen.findByRole("menu")).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Manage workspace" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Rename workspace" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "appRemoveProject: Other" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("textbox", { name: "Search workspaces" }),
    ).toHaveValue("Other");
    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(screen.queryByRole("menu")).not.toBeInTheDocument(),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Workspace actions: Other" }),
      ).toHaveFocus(),
    );
    expect(
      screen.getByRole("textbox", { name: "Search workspaces" }),
    ).toHaveValue("Other");
    await user.click(
      screen.getByRole("button", { name: "Other", exact: true }),
    );
    expect(base.onProjectSwitch).toHaveBeenCalledWith("other");
    expect(
      screen.queryByRole("textbox", { name: "Search workspaces" }),
    ).not.toBeInTheDocument();
  });
  it("keeps creation available when workspace search has no results", async () => {
    const user = userEvent.setup();
    render(<WorkbenchHeader {...base} />, { wrapper });
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    await user.type(
      await screen.findByRole("textbox", { name: "Search workspaces" }),
      "not found",
    );
    expect(screen.getByText("No matching workspaces")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Create workspace" }));
    expect(base.onCreateProject).toHaveBeenCalledOnce();
  });
  it("opens settings directly from the island button", async () => {
    const user = userEvent.setup();
    render(<WorkbenchHeader {...base} />, { wrapper });
    await user.click(screen.getByRole("button", { name: "appSettings" }));
    expect(base.onPanelToggle).toHaveBeenCalledWith("settings");
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Rearrange widgets" }),
    ).not.toBeInTheDocument();
  });
  it("keeps the unpushed reminder on the Git switch, not in a separate menu", async () => {
    const user = userEvent.setup();
    render(<WorkbenchHeader {...base} />, { wrapper });
    expect(screen.queryByRole("button", { name: "Git actions" })).not.toBeInTheDocument();

    gitState.snapshot = {
      projectId: "p",
      revision: "rev",
      refreshedAt: new Date(0).toISOString(),
      repositories: [
        {
          role: "primary",
          status: "ready",
          revision: "rev-1",
          unpushedCommitCount: 2,
          unpushedSince: "2026-10-31T14:32:00+08:00",
        },
      ],
    };
    for (const listener of gitState.listeners) listener();

    const git = screen.getByRole("button", { name: "Git" });
    await waitFor(() =>
      expect(git).toHaveAccessibleDescription(/^2 unpushed commits · oldest /),
    );
    expect(git.querySelector(".wh-tab__badge")).toHaveTextContent("2");

    const badge = git.querySelector(".wh-tab__badge") as HTMLElement;
    await user.hover(badge);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      /^2 unpushed commits · oldest /,
    );
    
    await user.click(badge);
    expect(base.onPanelToggle).not.toHaveBeenCalled();
  });
  it("opens management from the row actions without switching the current workspace", async () => {
    const user = userEvent.setup();
    render(
      <WorkbenchHeader
        {...base}
        projects={[project, { ...project, id: "other", name: "Other" }]}
      />,
      { wrapper },
    );
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    await user.click(
      await screen.findByRole("button", { name: "Workspace actions: Other" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Manage workspace" }));
    expect(screen.getByTestId("route")).toHaveTextContent(
      "/workspaces/other/manage",
    );
    expect(base.onProjectSwitch).not.toHaveBeenCalled();
  });
  it("renames a workspace from its row actions without switching", async () => {
    const user = userEvent.setup();
    render(
      <WorkbenchHeader
        {...base}
        projects={[project, { ...project, id: "other", name: "Other" }]}
      />,
      { wrapper },
    );
    await user.click(screen.getByRole("button", { name: "appSwitchProject" }));
    await user.click(
      await screen.findByRole("button", { name: "Workspace actions: Other" }),
    );
    await user.click(screen.getByRole("menuitem", { name: "Rename workspace" }));
    expect(
      await screen.findByRole("dialog", { name: "Rename workspace" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("textbox", { name: "Workspace name" })).toHaveValue(
      "Other",
    );
    expect(base.onProjectSwitch).not.toHaveBeenCalled();
  });
  it("keeps Settings selection independent from Terminal", () => {
    useTerminalStore.setState({ open: true });
    const view = render(<WorkbenchHeader {...base} />, { wrapper });
    expect(screen.getByRole("button", { name: "appSettings" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    act(() => useTerminalStore.setState({ open: false }));
    view.rerender(<WorkbenchHeader {...base} activePanel="settings" />);
    expect(screen.getByRole("button", { name: "appSettings" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: "Terminal" })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });
  it("shows one red disconnected indicator in the menu when the backend is unreachable", () => {
    useApiConnectivityStore.setState({ apiReachable: "unreachable" });
    render(<WorkbenchHeader {...base} />, { wrapper });

    expect(
      screen.getByRole("img", { name: "Backend disconnected" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "Backend disconnected" }),
    ).toHaveClass("text-danger");
  });
  it("protects a pending removal from Escape and outside click until it settles", async () => {
    const user = userEvent.setup();
    let resolve!: () => void;
    const remove = vi.fn(
      () =>
        new Promise<void>((r) => {
          resolve = r;
        }),
    );
    render(<WorkbenchHeader {...base} onRemoveProject={remove} />, { wrapper });
    const dialog = await openRemoval(user);
    await user.click(
      within(dialog).getByRole("button", { name: "appConfirmRemove" }),
    );
    expect(remove).toHaveBeenCalledExactlyOnceWith("p");
    await user.keyboard("{Escape}");
    expect(screen.getByRole("dialog")).toBe(dialog);
    await user.click(
      dialog.querySelector(".ui-dialog-viewport") as HTMLElement,
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByRole("button", { name: "appCancel" }),
    ).toBeDisabled();
    await act(async () => resolve());
    await waitFor(() =>
      expect(screen.queryByRole("dialog")).not.toBeInTheDocument(),
    );
  });
  it("retains the confirmation and reports a rejected removal without an unhandled promise", async () => {
    const user = userEvent.setup();
    const remove = vi.fn().mockRejectedValue(new Error("Removal failed"));
    render(<WorkbenchHeader {...base} onRemoveProject={remove} />, { wrapper });
    const dialog = await openRemoval(user);
    await user.click(
      within(dialog).getByRole("button", { name: "appConfirmRemove" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Removal failed",
    );
    expect(screen.getByRole("dialog")).toBe(dialog);
    expect(
      within(dialog).getByRole("button", { name: "appConfirmRemove" }),
    ).toBeEnabled();
  });
});


describe("session toolbar on workbench views", () => {
  function renderAt(path: string, panel: "sessions" | "git" = "sessions") {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <SessionToolbarProvider>
          <WorkbenchHeader {...base} activePanel={panel} />
          <WorkQuickActions expanded onToggle={() => {}} controlsId="widgets" />
        </SessionToolbarProvider>
      </MemoryRouter>,
    );
  }

  it("keeps session actions on a session conversation, including an old ?view=board link, and hides them on Flow", () => {
    const sessionView = renderAt("/projects/p/sessions?session=s1");
    expect(
      screen.getByRole("button", { name: "Collapse work widgets" }),
    ).toBeInTheDocument();
    sessionView.unmount();

    const flowView = renderAt("/flow?channel=g1");
    expect(
      screen.queryByRole("button", { name: "Collapse work widgets" }),
    ).not.toBeInTheDocument();
    flowView.unmount();

    renderAt("/projects/p/sessions?session=s1&view=board");
    expect(
      screen.getByRole("button", { name: "Collapse work widgets" }),
    ).toBeInTheDocument();
  });
});

describe("Git page project switcher", () => {
  function renderAt(path: string) {
    return render(
      <MemoryRouter initialEntries={[path]}>
        <GitToolbarProvider>
          <WorkbenchHeader {...base} activePanel="git" />
        </GitToolbarProvider>
      </MemoryRouter>,
    );
  }

  it("leaves project switching to the Git workbench's own left column", () => {
    renderAt("/projects/p/git?view=branches&rootId=root");
    expect(
      screen.queryByRole("button", { name: "appSwitchProject" }),
    ).toBeNull();
  });

  it("keeps the header switcher outside the Git workbench", () => {
    renderAt("/projects/p/sessions");
    expect(
      screen.getByRole("button", { name: "appSwitchProject" }),
    ).toBeInTheDocument();
  });
});

describe("shell-owned workspace list", () => {
  it("drops the header trigger once the rail lists the workspaces", () => {
    render(<WorkbenchHeader {...base} showWorkspaceSwitcher={false} />, {
      wrapper,
    });

    expect(screen.queryByRole("button", { name: "appSwitchProject" })).toBeNull();
  });
});

describe("macOS toolbar placement", () => {
  function stubDesktopWindow(state: { fullscreen: boolean; zoomFactor?: number }) {
    Object.defineProperty(window, "electronAPI", {
      configurable: true,
      value: {
        platform: "darwin",
        getWindowState: async () => ({ maximized: false, ...state }),
        onWindowStateChanged: () => () => {},
      },
    });
  }

  function headerInset(container: HTMLElement) {
    const header = container.querySelector("header.workbench-header");
    return (header as HTMLElement).style.getPropertyValue("--mac-toolbar-inset");
  }

  afterEach(() => Reflect.deleteProperty(window, "electronAPI"));

  it("moves to the content edge when fullscreen hides the traffic lights", async () => {
    stubDesktopWindow({ fullscreen: true, zoomFactor: 1 });
    const { container } = render(<WorkbenchHeader {...base} />, { wrapper });
    await waitFor(() => expect(headerInset(container)).toBe("6px"));
  });

  it("keeps the visual clearance for the native lights under page zoom", async () => {
    stubDesktopWindow({ fullscreen: false, zoomFactor: 2 });
    const { container } = render(<WorkbenchHeader {...base} />, { wrapper });
    await waitFor(() => expect(headerInset(container)).toBe("44px"));
  });

  it("leaves browser builds without an inline inset", () => {
    const { container } = render(<WorkbenchHeader {...base} />, { wrapper });
    expect(headerInset(container)).toBe("");
  });
});

describe("toolbar grouping", () => {
  it("keeps the global search entry inside the sidebar pill", () => {
    const view = render(<WorkbenchHeader {...base} activePanel="sessions" />, {
      wrapper,
    });
    const pill = screen.getByRole("group", { name: "sidebarActions" });
    expect(
      within(pill).getByRole("button", { name: "Search (⌘F)" }),
    ).toBeInTheDocument();

    
    view.rerender(<WorkbenchHeader {...base} activePanel="git" />);
    expect(
      within(screen.getByRole("group", { name: "sidebarActions" })).getByRole(
        "button",
        { name: "Search (⌘F)" },
      ),
    ).toBeInTheDocument();
  });
});

describe("experimental flow entry", () => {
  it("no longer offers a Flow mode switch in the toolbar", () => {
    useFlowEntryStore.setState({ enabled: false, loaded: true });
    render(<WorkbenchHeader {...base} />, { wrapper });
    expect(screen.queryByRole("button", { name: "Flow" })).toBeNull();

    act(() => setFlowEntryEnabled(true));
    expect(screen.queryByRole("button", { name: "Flow" })).toBeNull();
  });
});
