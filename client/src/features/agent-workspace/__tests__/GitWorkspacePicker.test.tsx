import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";
import {
  projectApi,
  type GitWorkspaceSummary,
  type ProjectWorkspace,
} from "../../../adapters/transport/project";
import { clearStaleResourceCache } from "../../../shared/lib/staleResource";
import { GitWorkspacePicker } from "../GitWorkspacePicker";

vi.mock("../../../adapters/transport/project", () => ({
  projectApi: { listGitWorkspaces: vi.fn(), getWorkspace: vi.fn() },
}));
vi.mock("../../../shared/hooks/useLocale", () => ({ useLocale: () => ({ locale: "en" }) }));

const summary: GitWorkspaceSummary = {
  repositoryRoot: "/repo",
  defaultPath: "/repo",
  commits: [],
  branches: [
    { name: "main", head: "abc123456789", checkedOutPath: "/repo", upstream: null },
    { name: "feature/ui", head: "def123456789", checkedOutPath: null, upstream: "origin/feature/ui" },
  ],
  remoteBranches: [
    { name: "origin/feature/remote", remote: "origin", branch: "feature/remote" },
  ],
  worktrees: [
    { path: "/repo", head: "abc123456789", branch: "main", detached: false, primary: true, locked: false, prunable: false, managed: false, dirty: true, sessionCount: 1 },
    { path: "/repo/.git/synax/scratch", head: "0123456789ab", branch: null, detached: true, primary: false, locked: false, prunable: false, managed: true, dirty: false, sessionCount: 0 },
  ],
};

const reference: GitWorkspaceSummary = {
  repositoryRoot: "/customer",
  defaultPath: "/customer",
  commits: [],
  branches: [
    { name: "master", head: "f".repeat(40), checkedOutPath: "/customer", upstream: "origin/master" },
  ],
  worktrees: [
    { path: "/customer", head: "f".repeat(40), branch: "master", detached: false, primary: true, locked: false, prunable: false, managed: false, dirty: false, sessionCount: 0 },
  ],
};

const singleRoot: ProjectWorkspace = {
  roots: [{ id: "p", name: "p", path: "/repo", role: "primary", status: "available" }],
};

const twoRoots: ProjectWorkspace = {
  roots: [
    { id: "p", name: "harness", path: "/repo", role: "primary", status: "available" },
    { id: "p/ref", name: "customer", path: "/customer", role: "reference", status: "available" },
  ],
};

beforeEach(() => {
  vi.resetAllMocks();
  clearStaleResourceCache();
  vi.mocked(projectApi.listGitWorkspaces).mockResolvedValue(summary);
  vi.mocked(projectApi.getWorkspace).mockResolvedValue(singleRoot);
});

it("lists every branch of the project and reports the chosen branch with its project", async () => {
  const user = userEvent.setup(), change = vi.fn();
  const { container } = render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", undefined, "inventory"));
  await waitFor(() => expect(trigger).toHaveTextContent("main"));
  expect(trigger).toHaveAccessibleName("Git workspace · main");
  expect(trigger).toBeEnabled();
  await user.tab();
  await user.keyboard(" ");
  await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", "p"));
  const list = await screen.findByRole("listbox", { name: "Workspace options" });
  expect(container).not.toContainElement(list);
  
  expect(screen.getAllByRole("option")).toHaveLength(6);
  expect(screen.getByRole("option", { name: "main" })).toHaveTextContent("Checked out · HEAD abc12345");
  expect(screen.getByRole("option", { name: "feature/ui" })).toHaveTextContent("A managed worktree will be used");
  expect(screen.getByRole("option", { name: "feature/remote" })).toHaveTextContent("Remote branch · origin/feature/remote");
  expect(screen.getByText("01234567")).toBeInTheDocument();
  const search = screen.getByRole("combobox", { name: "Search workspaces" });
  await user.keyboard("{End}");
  await waitFor(() => expect(search).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "feature/remote" }).id));
  await user.keyboard("{Enter}");
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "branch", branch: "origin/feature/remote", rootId: "p" }, "feature/remote");
  expect(trigger).toHaveFocus();
  await user.click(trigger);
  await user.click(screen.getByRole("option", { name: "main" }));
  expect(change).toHaveBeenLastCalledWith({ kind: "branch", branch: "main", rootId: "p" });
});

it("groups branches per workspace project and keeps that project in the selection", async () => {
  const user = userEvent.setup(), change = vi.fn();
  vi.mocked(projectApi.getWorkspace).mockResolvedValue(twoRoots);
  vi.mocked(projectApi.listGitWorkspaces).mockImplementation(async (_id, rootId) =>
    rootId === "p/ref" ? reference : summary,
  );
  render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(trigger).toHaveTextContent("main"));
  await waitFor(() => expect(trigger).toHaveTextContent("harness"));
  await user.click(trigger);
  await screen.findByRole("listbox", { name: "Workspace options" });
  
  const customerGroup = await screen.findByRole("button", { name: /^customer/ });
  expect(customerGroup).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("option", { name: "customer · master" })).not.toBeInTheDocument();
  await user.click(customerGroup);
  expect(customerGroup).toHaveAttribute("aria-expanded", "true");
  expect(await screen.findByRole("option", { name: "customer · master" })).toHaveTextContent("/customer");
  await user.click(screen.getByRole("option", { name: "customer · master" }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "branch", branch: "master", rootId: "p/ref" });
});

it("renders thousands of branches in batches and grows them on scroll", async () => {
  const user = userEvent.setup(), change = vi.fn();
  const bulk: GitWorkspaceSummary = {
    repositoryRoot: "/bulk",
    defaultPath: "/bulk",
    commits: [],
    branches: Array.from({ length: 1200 }, (_, index) => ({
      name: `feature/bulk-${index}`,
      head: "a".repeat(40),
      checkedOutPath: index === 0 ? "/bulk" : null,
      upstream: null,
    })),
    remoteBranches: [],
    worktrees: [
      { path: "/bulk", head: "a".repeat(40), branch: "feature/bulk-0", detached: false, primary: true, locked: false, prunable: false, managed: false, dirty: false, sessionCount: 0 },
    ],
  };
  vi.mocked(projectApi.listGitWorkspaces).mockResolvedValue(bulk);
  render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(trigger).toHaveTextContent("feature/bulk-0"));
  await user.click(trigger);
  const list = await screen.findByRole("listbox", { name: "Workspace options" });
  
  expect(screen.getAllByRole("option")).toHaveLength(62);

  fireEvent.scroll(list);
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(122));

  
  const search = screen.getByRole("combobox", { name: "Search workspaces" });
  await user.type(search, "feature/bulk-1199");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option", { name: "feature/bulk-1199" })).toBeInTheDocument();
});

it("collapses a project group, reopens it, and keeps search results visible", async () => {
  const user = userEvent.setup(), change = vi.fn();
  vi.mocked(projectApi.getWorkspace).mockResolvedValue(twoRoots);
  vi.mocked(projectApi.listGitWorkspaces).mockImplementation(async (_id, rootId) =>
    rootId === "p/ref" ? reference : summary,
  );
  render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(trigger).toHaveTextContent("main"));
  await user.click(trigger);
  await screen.findByRole("listbox", { name: "Workspace options" });
  const primaryGroup = await screen.findByRole("button", { name: /^harness\b/ });
  const customerGroup = await screen.findByRole("button", { name: /^customer/ });
  expect(primaryGroup).toHaveAttribute("aria-expanded", "true");
  expect(customerGroup).toHaveAttribute("aria-expanded", "false");
  expect(screen.getByRole("option", { name: "harness · feature/ui" })).toBeInTheDocument();
  expect(screen.queryByRole("option", { name: "customer · master" })).not.toBeInTheDocument();

  await user.click(customerGroup);
  expect(customerGroup).toHaveAttribute("aria-expanded", "true");
  expect(screen.getByRole("option", { name: "customer · master" })).toBeInTheDocument();

  await user.click(primaryGroup);
  expect(primaryGroup).toHaveAttribute("aria-expanded", "false");
  expect(screen.queryByRole("option", { name: "harness · feature/ui" })).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();

  
  const search = screen.getByRole("combobox", { name: "Search workspaces" });
  await user.type(search, "feature/ui");
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^harness\b/ })).toHaveAttribute("aria-expanded", "true"),
  );
  expect(screen.getByRole("option", { name: "harness · feature/ui" })).toBeInTheDocument();

  await user.clear(search);
  await waitFor(() =>
    expect(screen.getByRole("button", { name: /^harness\b/ })).toHaveAttribute("aria-expanded", "false"),
  );
  expect(screen.queryByRole("option", { name: "harness · feature/ui" })).not.toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /^harness\b/ }));
  expect(screen.getByRole("option", { name: "harness · feature/ui" })).toBeInTheDocument();
});

it("shows the branch only for the default workspace label", async () => {
  const change = vi.fn();
  const view = render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(trigger).toHaveTextContent("main"));
  view.rerender(<GitWorkspacePicker projectId="p" value={{ kind: "branch", branch: "feature/ui" }} disabled={false} onChange={change} />);
  expect(trigger).toHaveTextContent("feature/ui");
  expect(trigger).not.toHaveTextContent("main");
  expect(trigger).toHaveAccessibleName("Git workspace");
});

it("does not allow selecting a workspace while disabled and hides unavailable repositories", async () => {
  const change = vi.fn();
  const view = render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled onChange={change} />);
  await userEvent.click(screen.getByRole("button", { name: /^Git workspace/ }));
  expect(screen.queryByRole("listbox")).not.toBeInTheDocument();
  expect(change).not.toHaveBeenCalled();
  vi.mocked(projectApi.listGitWorkspaces).mockRejectedValue(new Error("Not a Git repository"));
  vi.mocked(projectApi.getWorkspace).mockRejectedValue(new Error("Not a workspace"));
  view.rerender(<GitWorkspacePicker projectId="other" value={{ kind: "default" }} disabled={false} onChange={change} />);
  await userEvent.click(screen.getByRole("button", { name: /^Git workspace/ }));
  await waitFor(() => expect(screen.queryByRole("button", { name: /^Git workspace/ })).not.toBeInTheDocument());
});

it("offers a fresh detached worktree first and filters workspaces without changing selection", async () => {
  const user = userEvent.setup(), change = vi.fn();
  render(<GitWorkspacePicker projectId="p" value={{ kind: "default" }} disabled={false} onChange={change} />);
  const trigger = screen.getByRole("button", { name: /^Git workspace/ });
  await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", undefined, "inventory"));
  expect(trigger).toBeEnabled();
  await user.click(trigger);
  await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", "p"));
  const search = screen.getByRole("combobox", { name: "Search workspaces" });
  const options = await screen.findAllByRole("option");
  expect(options[0]).toHaveTextContent("Start in a new worktree");
  expect(options[0]).toHaveTextContent("HEAD");
  await user.type(search, "feature/ui");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(change).not.toHaveBeenCalled();
  await user.clear(search);
  await user.click(screen.getByRole("option", { name: /Start in a new worktree/ }));
  expect(change).toHaveBeenCalledExactlyOnceWith({ kind: "new-worktree", rootId: "p" });
});
