import { useState } from "react";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Bug } from "lucide-react";
import { useShellStore } from "../../../../shared/state/shellStore";
import { useFlowEntryStore } from "../../../../features/flow/flow-entry";
import { ToolbarBadge } from "../ToolbarBadge";
import { ToolbarIconButton } from "../ToolbarIconButton";
import { WorkbenchActions } from "../WorkbenchActions";
import { WorkbenchNav } from "../WorkbenchNav";
import type { WorkspaceRepositoryGit } from "../../../../adapters/transport/agentRuntime";

const gitState = vi.hoisted(() => ({
  snapshot: null as unknown,
  listeners: new Set<() => void>(),
}));

vi.mock("../../../../features/agent-workspace/workspaceGitStore", () => ({
  subscribeWorkspaceGit: (listener: () => void) => {
    gitState.listeners.add(listener);
    return () => gitState.listeners.delete(listener);
  },
  getWorkspaceGitSnapshot: () => gitState.snapshot,
  loadWorkspaceGit: async () => null,
}));

function setRepositories(repositories: Partial<WorkspaceRepositoryGit>[]) {
  gitState.snapshot =
    repositories.length > 0
      ? {
          projectId: "p",
          revision: "rev",
          refreshedAt: new Date(0).toISOString(),
          repositories,
        }
      : null;
  for (const listener of gitState.listeners) listener();
}

beforeEach(() => {
  gitState.snapshot = null;
  gitState.listeners.clear();
  useFlowEntryStore.setState({ enabled: false, loaded: false });
  useShellStore.setState((state) => ({
    preferences: { ...state.preferences, locale: "en" },
  }));
});

describe("workbench toolbar", () => {
  it("derives Work and Git availability from the current workspace", () => {
    const onPanelToggle = vi.fn();
    const view = render(
      <WorkbenchNav activePanel={null} hasProject={false} projectId={null} onPanelToggle={onPanelToggle} />,
    );
    expect(screen.getByRole("button", { name: "Work" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Git" })).not.toBeInTheDocument();
    view.rerender(
      <WorkbenchNav activePanel="sessions" hasProject projectId="p" onPanelToggle={onPanelToggle} />,
    );
    expect(screen.getByRole("button", { name: "Work" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Git" })).toBeEnabled();
  });

  it("does not offer a Flow mode switch, even when the experimental entry is on", () => {
    useFlowEntryStore.setState({ enabled: true, loaded: true });
    render(
      <WorkbenchNav
        activePanel="flow"
        hasProject={false}
        projectId={null}
        onPanelToggle={vi.fn()}
      />,
    );
    expect(screen.queryByRole("button", { name: "Flow" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Work" })).toBeDisabled();
  });

  it("moves focus across switches with arrows, Home and End", async () => {
    const user = userEvent.setup();
    render(
      <WorkbenchNav activePanel="sessions" hasProject projectId="p" onPanelToggle={() => {}} />,
    );
    const work = screen.getByRole("button", { name: "Work" });
    const git = screen.getByRole("button", { name: "Git" });
    await user.tab();
    expect(work).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(git).toHaveFocus();
    await user.keyboard("{ArrowRight}");
    expect(work).toHaveFocus();
    await user.keyboard("{End}");
    expect(git).toHaveFocus();
    await user.keyboard("{Home}");
    expect(work).toHaveFocus();
    await user.keyboard("{ArrowLeft}");
    expect(git).toHaveFocus();
  });

  it("keeps the unpushed count on the Git switch and reveals the time on the badge", async () => {
    const user = userEvent.setup();
    const onPanelToggle = vi.fn();
    render(
      <WorkbenchNav
        activePanel="sessions"
        hasProject
        projectId="p"
        onPanelToggle={onPanelToggle}
      />,
    );
    const git = screen.getByRole("button", { name: "Git" });
    expect(git.querySelector(".wh-tab__badge")).toBeNull();

    act(() => setRepositories([
      {
        role: "primary",
        status: "ready",
        revision: "rev-1",
        unpushedCommitCount: 3,
        unpushedSince: "2026-10-31T14:32:00+08:00",
      },
    ]));
    await waitFor(() =>
      expect(git.querySelector(".wh-tab__badge")).toHaveTextContent("3"),
    );
    expect(git).toHaveAccessibleDescription(
      /^3 unpushed commits · oldest /,
    );

    const badge = git.querySelector<HTMLElement>(".wh-tab__badge")!;
    await user.hover(badge);
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      /^3 unpushed commits · oldest /,
    );
    await user.click(badge);
    expect(onPanelToggle).not.toHaveBeenCalled();
  });

  it("hides the unpushed badge when the workspace has nothing ahead", async () => {
    render(
      <WorkbenchNav
        activePanel={null}
        hasProject
        projectId="p"
        onPanelToggle={() => {}}
      />,
    );
    setRepositories([{ role: "primary", status: "ready", revision: "rev-0", unpushedCommitCount: 0 }]);
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Git" })).not.toHaveAttribute(
        "aria-describedby",
      ),
    );
    expect(screen.getByRole("button", { name: "Git" }).querySelector(".wh-tab__badge")).toBeNull();
  });

  it("announces an open disclosure panel on its icon control", async () => {
    const user = userEvent.setup();
    function Probe() {
      const [open, setOpen] = useState(false);
      return (
        <ToolbarIconButton
          icon={Bug}
          label="Feedback"
          expanded={open}
          onClick={() => setOpen((value) => !value)}
        />
      );
    }
    render(<Probe />);
    const trigger = screen.getByRole("button", { name: "Feedback" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    await user.click(trigger);
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(trigger).toHaveClass("active");
  });

  it("keeps the settings gear last in the action cluster", () => {
    render(<WorkbenchActions activePanel={null} onPanelToggle={() => {}} />);
    const settings = screen.getByRole("button", { name: "Settings" });
    expect(settings.querySelector("svg.lucide-settings")).not.toBeNull();
    expect(settings.querySelector("svg.lucide-settings-2")).toBeNull();
    expect(screen.getAllByRole("button").at(-1)).toBe(settings);
  });

  it("renders badges as decoration, hides empty ones and caps large counts", () => {
    const view = render(<ToolbarBadge count={0} />);
    expect(view.container.firstChild).toBeNull();
    view.rerender(<ToolbarBadge count={3} />);
    expect(view.container.querySelector(".wh-badge")).toHaveTextContent("3");
    expect(view.container.querySelector(".wh-badge")).toHaveAttribute("aria-hidden", "true");
    view.rerender(<ToolbarBadge count={120} />);
    expect(view.container.querySelector(".wh-badge")).toHaveTextContent("99+");
    view.rerender(<ToolbarBadge count={2} tone="attention" />);
    expect(view.container.querySelector(".wh-badge")).toHaveClass("wh-badge--attention");
    view.rerender(<ToolbarBadge dot status="offline" />);
    expect(view.container.querySelector(".wh-badge")).toHaveClass("wh-badge--dot");
    expect(view.container.querySelector(".wh-badge")).toHaveAttribute("data-status", "offline");
  });

  it("spells the switch names in the locale in use", () => {
    useShellStore.setState((state) => ({
      preferences: { ...state.preferences, locale: "zh" },
    }));
    render(
      <WorkbenchNav
        activePanel="sessions"
        hasProject
        projectId="p"
        onPanelToggle={() => {}}
      />,
    );
    expect(screen.getByRole("button", { name: "工作" })).toBeEnabled();
    
    expect(screen.getByRole("button", { name: "Git" })).toBeEnabled();
  });
});
