import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectApi } from "../../adapters/transport/project";
import { ToolbarPill } from "../../app/layouts/ToolbarPill";
import { GitToolbarProvider, GitToolbarTarget } from "./GitToolbarPortal";
import { clearStaleResourceCache } from "../../shared/lib/staleResource";
import GitWorkbenchPage from "./GitWorkbenchPage";

vi.mock("../../adapters/transport/project", () => ({
  projectApi: {
    getWorkspace: vi.fn(),
    listGitWorkspaces: vi.fn(),
    gitHistory: vi.fn(),
    gitState: vi.fn(),
    gitAssociations: vi.fn(),
    gitCommitSessions: vi.fn(async () => ({ links: [] })),
    gitCommitPreview: vi.fn(async () => ({
      branch: "main",
      head: "",
      upstream: null,
      ahead: 0,
      files: [],
      truncated: false,
    })),
  },
}));

beforeEach(() => {
  vi.clearAllMocks();
  clearStaleResourceCache();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.mocked(projectApi.getWorkspace).mockResolvedValue({
    roots: [
      {
        id: "root",
        role: "primary",
        status: "available",
        name: "Synax",
        path: "/Users/developer/workspace/synax",
      },
      {
        id: "other",
        role: "reference",
        status: "available",
        name: "packages-and-runtime-helpers",
        path: "/Users/developer/workspace/synax-harness-desktop-runtime-and-packages",
      },
    ],
  } as Awaited<ReturnType<typeof projectApi.getWorkspace>>);
  vi.mocked(projectApi.listGitWorkspaces).mockResolvedValue({
    repositoryRoot: "/repo",
    branches: [],
    worktrees: [],
  } as Awaited<ReturnType<typeof projectApi.listGitWorkspaces>>);
  vi.mocked(projectApi.gitHistory).mockResolvedValue({
    commits: [],
    refs: [],
    snapshot: "s",
    nextOffset: null,
  } as Awaited<ReturnType<typeof projectApi.gitHistory>>);
  vi.mocked(projectApi.gitState).mockResolvedValue({
    head: "",
    branch: "main",
    operation: null,
    conflicts: [],
    output: "",
  } as Awaited<ReturnType<typeof projectApi.gitState>>);
  vi.mocked(projectApi.gitAssociations).mockResolvedValue({
    epics: [],
    branches: [],
    refs: [],
    sessions: [],
  } as Awaited<ReturnType<typeof projectApi.gitAssociations>>);
});

afterEach(() => vi.unstubAllGlobals());

function mount(path = "/projects/p/git") {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <GitToolbarProvider>
        <ToolbarPill visible>
          <GitToolbarTarget />
        </ToolbarPill>
        <Routes>
          <Route path="/projects/:projectId/git" element={<GitWorkbenchPage />} />
        </Routes>
      </GitToolbarProvider>
    </MemoryRouter>,
  );
}

describe("Git secondary island", () => {
  it("keeps repository selection and exposes no manual MR entry", async () => {
    const { container } = mount("/projects/p/git?view=worktrees&rootId=root");
    await screen.findByRole("table", { name: "Git 工作树列表" });
    expect(
      container.querySelector('.git-island-views [data-island-option="worktrees"]'),
    ).toHaveAttribute("aria-current", "page");
    expect(screen.queryByRole("button", { name: "新建 MR" })).toBeNull();
    expect(screen.queryByRole("button", { name: "合并请求" })).toBeNull();
    expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", "root", "inventory");
  });

  it("offers exactly history and worktrees", async () => {
    const { container } = mount();
    await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalled());
    const options = Array.from(
      container.querySelectorAll("[data-island-option]"),
    ).map((node) => node.textContent?.trim());
    expect(options).toEqual(["历史", "工作树"]);
    expect(screen.queryByRole("button", { name: "预设" })).toBeNull();
    expect(screen.queryByRole("button", { name: "新建 MR" })).toBeNull();
  });

  it("does not show keyboard hints or Fetch in the titlebar", async () => {
    const { container } = mount();
    await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalled());
    const titlebar = container.querySelector(".git-titlebar");
    expect(titlebar).not.toBeNull();
    expect(container.querySelector(".git-titlebar-hints")).toBeNull();
    expect(container.querySelector(".git-titlebar-fetch")).toBeNull();
    expect(screen.queryByRole("button", { name: /^Fetch/ })).toBeNull();
    expect(titlebar?.textContent ?? "").not.toMatch(/j\s*\/\s*k/);
    expect(titlebar?.textContent ?? "").not.toMatch(/n\s*\/\s*p/);
    expect(titlebar?.textContent ?? "").not.toMatch(/Fetch/);
  });

  it("switches roots from a titlebar popover and has no always-on project column", async () => {
    const { container } = mount();
    await waitFor(() => expect(projectApi.listGitWorkspaces).toHaveBeenCalled());
    expect(container.querySelector(".git-project-nav")).toBeNull();
    expect(screen.queryByText(/已加载/)).toBeNull();
    const trigger = await screen.findByRole("button", { name: "切换项目" });
    expect(trigger).toHaveTextContent("项目");
    expect(trigger).toHaveTextContent("Synax");
    fireEvent.click(trigger);
    const popover = screen.getByRole("dialog", { name: "切换项目" });
    expect(popover).toHaveTextContent("packages-and-runtime-helpers");
    expect(popover.textContent).toMatch(/~/);
    fireEvent.click(
      screen.getByRole("button", { name: /packages-and-runtime-helpers/ }),
    );
    await waitFor(() =>
      expect(projectApi.listGitWorkspaces).toHaveBeenCalledWith("p", "other", "inventory"),
    );
    expect(screen.queryByRole("dialog", { name: "切换项目" })).toBeNull();
  });
});
