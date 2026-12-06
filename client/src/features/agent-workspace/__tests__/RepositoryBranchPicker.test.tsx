import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MemoryRouter } from "react-router-dom";
import { ContextMenuProvider } from "../../../shared/ui/context-menu/ContextMenuProvider";
import { RepositoryBranchPicker } from "../RepositoryBranchPicker";
import { agentRuntimeApi } from "../../../adapters/transport/agentRuntime";
import { subscribeGitSync } from "../../git/gitSyncTarget";
vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listSessionBranches: vi.fn(),
    switchSessionBranch: vi.fn(),
    createSessionBranch: vi.fn(),
    mergeSessionBranch: vi.fn(),
    listSessionRemoteBranchRefs: vi.fn(),
    setSessionBranchUpstream: vi.fn(),
  },
}));
vi.mock("../../../shared/hooks/useLocale", () => ({
  useLocale: () => ({ locale: "en" }),
}));
const branches = {
  rootId: "r",
  current: "main",
  branches: [
    { name: "main", current: true, occupied: false },
    { name: "feature", current: false, occupied: false },
    { name: "occupied", current: false, occupied: true },
  ],
};
beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue(branches);
  vi.mocked(agentRuntimeApi.listSessionRemoteBranchRefs).mockResolvedValue({
    rootId: "r",
    refs: [
      { name: "origin/main", remote: "origin", branch: "main" },
      { name: "origin/feature", remote: "origin", branch: "feature" },
    ],
  });
});
afterEach(() => vi.unstubAllGlobals());
it.each(["main", "codex/streaming-commit-message"])(
  "keeps the Git icon outside the truncated label for %s",
  (branch) => {
    render(
      <RepositoryBranchPicker
        sessionId="s"
        branch={branch}
        onSwitched={vi.fn()}
      />,
    );
    const trigger = screen.getByRole("button", { name: /Switch Git branch/ });
    const icon = trigger.querySelector(".ws-branch-icon");
    const label = trigger.querySelector(".ws-branch-label");
    expect(icon?.querySelector("svg.lucide-git-branch")).not.toBeNull();
    expect(label).toHaveTextContent(branch);
    expect(label?.querySelector("svg")).toBeNull();
    expect(trigger.querySelector(".lucide-chevron-down")).toBeNull();
    expect(trigger).toHaveAttribute("title", branch);
  },
);

it("lists local branches and prevents choosing a branch used by another worktree", async () => {
  const changed = vi.fn();
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockResolvedValue({
    ...branches,
    current: "feature",
  });
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  expect(
    await screen.findByRole("option", { name: /occupied/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(screen.getByRole("option", { name: "feature" }));
  await waitFor(() => expect(changed).toHaveBeenCalledTimes(1));
  expect(agentRuntimeApi.switchSessionBranch).toHaveBeenCalledWith(
    "s",
    "feature",
    "r",
    false,
    false,
  );
});
it("confirms and transfers dirty files before switching", async () => {
  const dirtyBranches = { ...branches, dirtyFileCount: 2 };
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue(dirtyBranches);
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockResolvedValue({
    ...dirtyBranches,
    current: "feature",
    dirtyFileCount: 0,
  });
  const confirm = vi.fn().mockReturnValue(true);
  vi.stubGlobal("confirm", confirm);
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={vi.fn()}
    />,
  );
  await userEvent.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await userEvent.click(await screen.findByRole("option", { name: "feature" }));
  await waitFor(() =>
    expect(agentRuntimeApi.switchSessionBranch).toHaveBeenCalledWith(
      "s",
      "feature",
      "r",
      true,
      false,
    ),
  );
  expect(confirm).toHaveBeenCalledOnce();
});
it("shows switch failures in a dismissible dialog and refreshes the actual branch", async () => {
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockRejectedValue(
    new Error("uncommitted changes"),
  );
  const changed = vi.fn();
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  await userEvent.click(await screen.findByRole("option", { name: "feature" }));
  expect(await screen.findByRole("alertdialog", { name: "Branch action needs attention" })).toHaveTextContent(
    "uncommitted changes",
  );
  expect(document.querySelector('.ws-branch-error')).toBeNull();
  expect(changed).toHaveBeenCalledOnce();
  await userEvent.click(screen.getByRole("button", { name: "OK" }));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument());
  await userEvent.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  expect(await screen.findByRole("option", { name: "feature" })).toBeInTheDocument();
});
it("ignores a switch response after the repository component unmounts", async () => {
  let finish!: (value: typeof branches) => void;
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  const changed = vi.fn();
  const view = render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  await userEvent.click(await screen.findByRole("option", { name: "feature" }));
  view.unmount();
  await act(async () => finish(branches));
  expect(changed).not.toHaveBeenCalled();
});

it("shows full branch names in a flat list and switches with the full name", async () => {
  const flat = {
    ...branches,
    branches: [
      branches.branches[0],
      { name: "feature/ui/header", current: false, occupied: false },
      { name: "feature/api/header", current: false, occupied: false },
      { name: "fix/header", current: false, occupied: false },
    ],
  };
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue(flat);
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockResolvedValue(flat);
  const changed = vi.fn();
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  const leaf = await screen.findByRole("option", { name: "feature/ui/header" });
  expect(screen.getAllByRole("option")).toHaveLength(4);
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(screen.getByTitle("feature/ui/header")).toHaveTextContent(
    "feature/ui/header",
  );
  expect(leaf.querySelector(".lucide-git-branch")).not.toBeNull();
  await user.click(leaf);
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(agentRuntimeApi.switchSessionBranch).toHaveBeenCalledExactlyOnceWith(
    "s",
    "feature/ui/header",
    "r",
    false,
    false,
  );
});

it("searches full names case-insensitively, shows an empty result and resets on reopen", async () => {
  render(
    <RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />,
  );
  const user = userEvent.setup();
  const trigger = screen.getByRole("button", { name: /Switch Git branch/ });
  await user.click(trigger);
  await screen.findByRole("option", { name: "feature" });
  const search = screen.getByRole("combobox", { name: "Search branches" });
  await waitFor(() => expect(search).toHaveFocus());
  await user.type(search, "FEATURE");
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option", { name: "feature" })).toBeInTheDocument();
  await user.type(search, "missing");
  expect(screen.queryByRole("option")).not.toBeInTheDocument();
  expect(screen.getByRole("status")).toHaveTextContent("No matching branches");
  await user.keyboard("{Escape}");
  await waitFor(() => expect(search).not.toBeInTheDocument());
  await waitFor(() => expect(trigger).toHaveFocus());
  await user.click(trigger);
  expect(await screen.findAllByRole("option")).toHaveLength(3);
  expect(screen.getByRole("combobox")).toHaveValue("");
});

it("supports keyboard selection and preserves current and occupied branch indicators", async () => {
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockResolvedValue(branches);
  const changed = vi.fn();
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  const occupied = await screen.findByRole("option", { name: /occupied/ });
  expect(occupied).toHaveAttribute("aria-disabled", "true");
  expect(screen.getByRole("option", { name: "main" })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  expect(screen.getByLabelText("Current branch")).toBeInTheDocument();
  await user.click(occupied);
  expect(agentRuntimeApi.switchSessionBranch).not.toHaveBeenCalled();
  await user.click(screen.getByRole("combobox"));
  const search = screen.getByRole("combobox", { name: "Search branches" });
  await waitFor(() => expect(search).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "main" }).id));
  await user.keyboard("{ArrowDown}");
  await waitFor(() => expect(search).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "feature" }).id));
  await user.keyboard("{Enter}");
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(agentRuntimeApi.switchSessionBranch).toHaveBeenCalledExactlyOnceWith(
    "s",
    "feature",
    "r",
    false,
    false,
  );
});

it("does not switch when the current branch is chosen", async () => {
  render(
    <RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(await screen.findByRole("option", { name: "main" }));
  expect(agentRuntimeApi.switchSessionBranch).not.toHaveBeenCalled();
});

it("shows a loading failure without an empty list message", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockRejectedValue(
    new Error("Cannot read branches"),
  );
  render(
    <RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(
    "Cannot read branches",
  );
  expect(screen.queryByText("No branches to check out")).not.toBeInTheDocument();
});

it("honors external open requests through the actual trigger and dismisses with Escape or outside click", async () => {
  const user = userEvent.setup();
  const view = render(<RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />);
  view.rerender(<RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} openRequest={1} />);
  const search = await screen.findByRole("combobox", { name: "Search branches" });
  expect(search).toHaveFocus();
  await screen.findByRole("option", { name: "feature" });
  expect(agentRuntimeApi.listSessionBranches).toHaveBeenCalledTimes(1);
  await user.keyboard("{Escape}");
  await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
  view.rerender(<RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} openRequest={2} />);
  await screen.findByRole("option", { name: "feature" });
  expect(agentRuntimeApi.listSessionBranches).toHaveBeenCalledTimes(2);
  await user.click(document.body);
  await waitFor(() => expect(screen.queryByRole("combobox")).not.toBeInTheDocument());
  expect(agentRuntimeApi.switchSessionBranch).not.toHaveBeenCalled();
});

it("shows the current checkout's true dirty count and prioritizes main", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue({
    ...branches,
    current: "feature",
    dirtyFileCount: 214,
    branches: [
      { name: "feature", current: true, occupied: false },
      { name: "main", current: false, occupied: false },
    ],
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker sessionId="s" branch="feature" onSwitched={vi.fn()} />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  await userEvent.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  expect((await screen.findAllByRole("option")).map((option) => option.getAttribute("aria-label"))).toEqual(["main", "feature"]);
  expect(screen.getByText("Uncommitted: 214 files")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "main branch actions" })).toBeEnabled();
});

it("creates and checks out a branch from the branch picked in the list", async () => {
  const changed = vi.fn();
  vi.mocked(agentRuntimeApi.createSessionBranch).mockResolvedValue({
    ...branches,
    current: "feature/new-ui",
    dirtyFileCount: 0,
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={changed}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(
    await screen.findByRole("button", { name: "feature branch actions" }),
  );
  await user.click(
    await screen.findByRole("menuitem", {
      name: "Create from feature and check out…",
    }),
  );
  expect(
    await screen.findByRole("dialog", { name: "New branch from feature" }),
  ).toBeInTheDocument();
  await user.type(
    screen.getByRole("textbox", { name: "Branch name" }),
    "feature/new-ui",
  );
  await user.click(screen.getByRole("button", { name: "Create and check out" }));
  await waitFor(() =>
    expect(
      agentRuntimeApi.createSessionBranch,
    ).toHaveBeenCalledExactlyOnceWith("s", "feature/new-ui", "r", "feature"),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(screen.queryByText("New branch from feature")).not.toBeInTheDocument(),
  );
});

it("keeps a failed creation open with its message and the typed name", async () => {
  vi.mocked(agentRuntimeApi.createSessionBranch).mockRejectedValue(
    new Error("Please commit first"),
  );
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={vi.fn()}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(
    await screen.findByRole("button", { name: "main branch actions" }),
  );
  await user.click(
    await screen.findByRole("menuitem", {
      name: "Create from main and check out…",
    }),
  );
  const input = await screen.findByRole("textbox", { name: "Branch name" });
  await user.type(input, "feature/new-ui");
  await user.click(screen.getByRole("button", { name: "Create and check out" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Please commit first");
  expect(input).toHaveValue("feature/new-ui");
  expect(screen.getByText("New branch from main")).toBeInTheDocument();
});

const remoteBranches = {
  rootId: "r",
  current: "main",
  dirtyFileCount: 0,
  branches: [{ name: "main", current: true, occupied: false }],
  remoteBranches: [
    { name: "origin/feature/login", remote: "origin", branch: "feature/login" },
    { name: "upstream/fix/login-timeout", remote: "upstream", branch: "fix/login-timeout" },
  ],
};

it("groups local and remote branches and checks a remote ref out as a local branch", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue(remoteBranches);
  vi.mocked(agentRuntimeApi.switchSessionBranch).mockResolvedValue({
    ...remoteBranches,
    current: "feature/login",
    branches: [
      { name: "main", current: false, occupied: false },
      { name: "feature/login", current: true, occupied: false },
    ],
    remoteBranches: [remoteBranches.remoteBranches[1]],
  });
  const changed = vi.fn();
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={changed}
    />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  expect(await screen.findByRole("group", { name: "Local" })).toHaveTextContent(
    "main",
  );
  expect(screen.getByRole("group", { name: "Remote" })).toHaveTextContent(
    "origin/feature/login",
  );
  await user.click(screen.getByRole("option", { name: "origin/feature/login" }));
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  expect(agentRuntimeApi.switchSessionBranch).toHaveBeenCalledExactlyOnceWith(
    "s",
    "origin/feature/login",
    "r",
    false,
    true,
  );
});

it("filters local and remote branches with the same search field", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue(remoteBranches);
  render(
    <RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  const search = await screen.findByRole("combobox", { name: "Search branches" });
  await user.type(search, "login");
  expect(
    screen.queryByRole("group", { name: "Local" }),
  ).not.toBeInTheDocument();
  expect(
    screen.getAllByRole("option").map((option) => option.getAttribute("aria-label")),
  ).toEqual(["origin/feature/login", "upstream/fix/login-timeout"]);
  await user.clear(search);
  await user.type(search, "main");
  expect(screen.getByRole("group", { name: "Local" })).toHaveTextContent(
    "main",
  );
  expect(
    screen.queryByRole("group", { name: "Remote" }),
  ).not.toBeInTheDocument();
});

it("renders thousands of branches in batches and grows them on scroll", async () => {
  const many = 1200;
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue({
    rootId: "r",
    current: "main",
    dirtyFileCount: 0,
    branches: [
      { name: "main", current: true, occupied: false },
      ...Array.from({ length: many }, (_, index) => ({
        name: `feature/bulk-${index}`,
        current: false,
        occupied: false,
      })),
    ],
    remoteBranches: [],
  });
  render(
    <RepositoryBranchPicker sessionId="s" branch="main" onSwitched={vi.fn()} />,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  const list = await screen.findByRole("listbox", { name: "Git branches" });
  
  expect(screen.getAllByRole("option")).toHaveLength(60);

  fireEvent.scroll(list);
  await waitFor(() => expect(screen.getAllByRole("option")).toHaveLength(120));

  
  const search = await screen.findByRole("combobox", { name: "Search branches" });
  await user.type(search, "feature/bulk-1199");
  expect(
    screen.getAllByRole("option").map((option) => option.getAttribute("aria-label")),
  ).toEqual(["feature/bulk-1199"]);
});

it("merges a branch into the checked-out branch from its right-click menu", async () => {
  const changed = vi.fn();
  vi.mocked(agentRuntimeApi.mergeSessionBranch).mockResolvedValue({
    ...branches,
    dirtyFileCount: 0,
    merged: { status: "merged" },
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={changed}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  fireEvent.contextMenu(await screen.findByRole("option", { name: "feature" }), {
    clientX: 10,
    clientY: 12,
  });
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Merge into main" }),
  );
  await waitFor(() =>
    expect(agentRuntimeApi.mergeSessionBranch).toHaveBeenCalledWith(
      "s",
      "feature",
      "r",
    ),
  );
  expect(await screen.findByText("Merged feature into main")).toBeVisible();
  expect(changed).toHaveBeenCalled();
});

it("still merges a branch that another worktree has checked out", async () => {
  vi.mocked(agentRuntimeApi.mergeSessionBranch).mockResolvedValue({
    ...branches,
    dirtyFileCount: 0,
    merged: { status: "merged" },
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={vi.fn()}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  fireEvent.contextMenu(await screen.findByRole("option", { name: /occupied/ }), {
    clientX: 10,
    clientY: 12,
  });
  expect(
    await screen.findByRole("menuitem", { name: /Check out branch/ }),
  ).toHaveAttribute("aria-disabled", "true");
  await userEvent.click(
    await screen.findByRole("menuitem", { name: "Merge into main" }),
  );
  await waitFor(() =>
    expect(agentRuntimeApi.mergeSessionBranch).toHaveBeenCalledWith(
      "s",
      "occupied",
      "r",
    ),
  );
});

it("shows each local branch's tracked remote branch as its subtitle", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue({
    ...branches,
    branches: [
      { name: "main", current: true, occupied: false, upstream: "origin/main" },
      {
        name: "feature",
        current: false,
        occupied: false,
        upstream: "origin/feature",
      },
      { name: "local-only", current: false, occupied: false, upstream: null },
    ],
  });
  render(
    <RepositoryBranchPicker
      sessionId="s"
      rootId="r"
      branch="main"
      onSwitched={vi.fn()}
    />,
  );
  await userEvent.click(
    screen.getByRole("button", { name: /Switch Git branch/ }),
  );
  const main = await screen.findByRole("option", { name: "main" });
  const tracked = main.querySelector(".ws-branch-upstream");
  expect(tracked).toHaveTextContent("origin/main");
  expect(tracked).toHaveAttribute("title", "origin/main");
  expect(main).toHaveAttribute("aria-description", "Tracks origin/main");
  expect(
    screen
      .getByRole("option", { name: "feature" })
      .querySelector(".ws-branch-upstream"),
  ).toHaveTextContent("origin/feature");
  expect(
    screen
      .getByRole("option", { name: "local-only" })
      .querySelector(".ws-branch-upstream"),
  ).toBeNull();
});

it("offers pull, push and commit beside the trigger", async () => {
  const user = userEvent.setup();
  render(
    <RepositoryBranchPicker
      sessionId="s"
      projectId="p"
      rootId="r"
      branch="main"
      onSwitched={vi.fn()}
    />,
  );
  await user.click(screen.getByRole("button", { name: "Git actions" }));
  expect(await screen.findByRole("menuitem", { name: "Pull…" })).toBeEnabled();
  expect(screen.getByRole("menuitem", { name: "Push…" })).toBeEnabled();
  expect(screen.getByRole("menuitem", { name: "Commit…" })).toBeEnabled();
  
  expect(
    screen.queryByRole("menuitem", { name: /^Create branch from/ }),
  ).toBeNull();
});

it("pulls the checkout named by the branch row", async () => {
  const requested: unknown[] = [];
  const stop = subscribeGitSync((target) => requested.push(target));
  try {
    const user = userEvent.setup();
    render(
      <RepositoryBranchPicker
        sessionId="s"
        projectId="p"
        rootId="r"
        branch="main"
        onSwitched={vi.fn()}
      />,
    );
    await user.click(screen.getByRole("button", { name: "Git actions" }));
    await user.click(await screen.findByRole("menuitem", { name: "Pull…" }));
    expect(requested).toEqual([
      { kind: "session", sessionId: "s", projectId: "p", rootId: "r" },
    ]);
  } finally {
    stop();
  }
});

it("offers linking a remote branch only for branches without one", async () => {
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={vi.fn()}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(
    await screen.findByRole("button", { name: "main branch actions" }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "Link a remote branch…" }),
  ).toBeInTheDocument();
});

it("hides the remote link for a branch that already tracks one", async () => {
  vi.mocked(agentRuntimeApi.listSessionBranches).mockResolvedValue({
    ...branches,
    branches: [
      { name: "main", current: true, occupied: false, upstream: "origin/main" },
      { name: "feature", current: false, occupied: false },
    ],
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r2"
          branch="main"
          onSwitched={vi.fn()}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(
    await screen.findByRole("button", { name: "main branch actions" }),
  );
  expect(
    await screen.findByRole("menuitem", { name: "Check out branch" }),
  ).toHaveAttribute("aria-disabled", "true");
  expect(
    screen.queryByRole("menuitem", { name: "Link a remote branch…" }),
  ).toBeNull();
});

it("links the branch to the remote ref the user confirms", async () => {
  const changed = vi.fn();
  vi.mocked(agentRuntimeApi.setSessionBranchUpstream).mockResolvedValue({
    ...branches,
    branches: [
      { name: "main", current: true, occupied: false, upstream: "origin/main" },
      { name: "feature", current: false, occupied: false },
    ],
  });
  render(
    <MemoryRouter>
      <ContextMenuProvider>
        <RepositoryBranchPicker
          sessionId="s"
          rootId="r"
          branch="main"
          onSwitched={changed}
        />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
  const user = userEvent.setup();
  await user.click(screen.getByRole("button", { name: /Switch Git branch/ }));
  await user.click(
    await screen.findByRole("button", { name: "main branch actions" }),
  );
  await user.click(
    await screen.findByRole("menuitem", { name: "Link a remote branch…" }),
  );
  expect(
    await screen.findByRole("dialog", { name: "Link main to a remote" }),
  ).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: "Link" }));
  await waitFor(() =>
    expect(agentRuntimeApi.setSessionBranchUpstream).toHaveBeenCalledExactlyOnceWith(
      "s",
      "main",
      "origin/main",
      "r",
    ),
  );
  await waitFor(() => expect(changed).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(screen.queryByText("Link main to a remote")).not.toBeInTheDocument(),
  );
});
