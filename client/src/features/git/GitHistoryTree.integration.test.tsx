import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { StrictMode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { projectApi, type GitWorkspaceSummary } from "../../adapters/transport/project";
import { ContextMenuProvider } from "../../shared/ui/context-menu/ContextMenuProvider";
import { useApiConnectivityStore } from "../../shared/lib/apiConnectivity";
import GitHistoryTree from "./GitHistoryTree";
vi.mock("../../adapters/transport/project", () => ({
  projectApi: {
    gitHistory: vi.fn(),
    gitCommit: vi.fn(),
    gitState: vi.fn(),
    gitAssociations: vi.fn(),
    gitCommitSessions: vi.fn(),
    gitAction: vi.fn(),
    gitCommitPreview: vi.fn(),
    gitCommitWorktree: vi.fn(),
    gitPushReview: vi.fn(),
    gitPushWorktree: vi.fn(),
  },
}));
const sha = "a".repeat(40),
  older = "b".repeat(40);
const commit = {
  id: sha,
  parents: [older],
  subject: "New feature",
  author: "Author",
  authoredAt: "2026-09-29T10:00:00Z",
  refs: ["refs/remotes/origin/topic"],
  rebase: false,
};
const workspace: GitWorkspaceSummary = {
  repositoryRoot: "/fixture",
  defaultPath: "/fixture",
  commits: [],
  branches: [],
  worktrees: [],
};
const state = {
  head: sha,
  branch: "main",
  operation: null,
  conflicts: [],
  output: "",
};
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.removeItem("synax-git-history-selection");
  vi.mocked(projectApi.gitHistory).mockImplementation(async (_id, input) => ({
    commits: input?.offset
      ? [
          {
            ...commit,
            id: older,
            subject: "Older feature",
            refs: [],
            parents: [],
          },
        ]
      : [commit],
    refs: [],
    snapshot: "snapshot",
    nextOffset: input?.offset ? null : 1,
  }));
  vi.mocked(projectApi.gitState).mockResolvedValue(state);
  vi.mocked(projectApi.gitCommitSessions).mockResolvedValue({
    links: [{ sha, sessions: [{ id: "s1", title: "Active work", status: "idle" }] }],
  });
  vi.mocked(projectApi.gitAssociations).mockResolvedValue({
    epics: [],
    refs: [],
    sessions: [{ id: "s1", title: "Active work", status: "idle" }],
    branches: [
      {
        ref: "refs/remotes/origin/topic",
        sessions: [{ id: "s1", title: "Active work", status: "idle" }],
        epicIds: [],
      },
    ],
  });
  vi.mocked(projectApi.gitCommit).mockResolvedValue({
    ...commit,
    authorEmail: "author@example.com",
    committer: "Committer",
    committerEmail: "committer@example.com",
    committedAt: commit.authoredAt,
    message: "New feature\n\nFull message",
    files: [{ path: "src/example.ts", status: "M" }],
    diff: "+added",
  });
  vi.mocked(projectApi.gitAction).mockResolvedValue({
    ...state,
    output: "Done",
  });
  vi.mocked(projectApi.gitCommitPreview).mockResolvedValue({
    branch: "main",
    head: sha,
    upstream: "origin/main",
    ahead: 0,
    files: [],
    truncated: false,
  });
});
function mount(focusCommitId?: string) {
  return render(
    <MemoryRouter>
      <ContextMenuProvider>
        <GitHistoryTree workspace={workspace} projectId="p" rootId="r" focusCommitId={focusCommitId} />
      </ContextMenuProvider>
    </MemoryRouter>,
  );
}
describe("history API interactions", () => {
  it("opens the newest commit on entry when nothing was opened before", async () => {
    mount();
    expect(await screen.findByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "New feature",
    );
    await waitFor(() =>
      expect(projectApi.gitCommit).toHaveBeenCalledWith("p", sha, "r"),
    );
  });
  it("restores the commit opened on a previous visit even when it is off the first page", async () => {
    localStorage.setItem(
      "synax-git-history-selection",
      JSON.stringify({ "p:r": older }),
    );
    vi.mocked(projectApi.gitCommit).mockImplementation(async (_id, commitId) => ({
      ...commit,
      id: commitId,
      subject: commitId === older ? "Older feature" : "New feature",
      authorEmail: "author@example.com",
      committer: "Committer",
      committerEmail: "committer@example.com",
      committedAt: commit.authoredAt,
      message: "message",
      files: [],
      diff: "",
    }));
    mount();
    expect(await screen.findByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "Older feature",
    );
    expect(projectApi.gitCommit).toHaveBeenCalledWith("p", older, "r");
  });
  it("keeps the restored commit when effects replay under StrictMode", async () => {
    localStorage.setItem(
      "synax-git-history-selection",
      JSON.stringify({ "p:r": older }),
    );
    vi.mocked(projectApi.gitCommit).mockImplementation(async (_id, commitId) => ({
      ...commit,
      id: commitId,
      subject: commitId === older ? "Older feature" : "New feature",
      authorEmail: "author@example.com",
      committer: "Committer",
      committerEmail: "committer@example.com",
      committedAt: commit.authoredAt,
      message: "message",
      files: [],
      diff: "",
    }));
    render(
      <StrictMode>
        <MemoryRouter>
          <ContextMenuProvider>
            <GitHistoryTree workspace={workspace} projectId="p" rootId="r" />
          </ContextMenuProvider>
        </MemoryRouter>
      </StrictMode>,
    );
    expect(await screen.findByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "Older feature",
    );
  });
  it("remembers the commit a user opens for the next visit", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "New feature" }),
    );
    expect(
      JSON.parse(localStorage.getItem("synax-git-history-selection") ?? "{}"),
    ).toMatchObject({ "p:r": sha });
  });
  it("opens a worktree HEAD even when its commit is outside the first history page", async () => {
    vi.mocked(projectApi.gitCommit).mockResolvedValue({ ...await projectApi.gitCommit("p", older, "r"), id: older, subject: "Older worktree HEAD" });
    vi.mocked(projectApi.gitCommit).mockClear();
    mount(older);
    await screen.findByText("Older worktree HEAD");
    expect(projectApi.gitCommit).toHaveBeenCalledWith("p", older, "r");
    expect(screen.getByRole("table", { name: "Git 提交历史" })).toBeInTheDocument();
  });
  it("deduplicates overlapping pages and ignores scrolls after the final cursor", async () => {
    vi.mocked(projectApi.gitHistory).mockImplementation(async (_id, input) => ({
      commits: input?.offset
        ? [
            commit,
            {
              ...commit,
              id: older,
              subject: "Older feature",
              refs: [],
              parents: [],
            },
          ]
        : [commit],
      refs: [],
      snapshot: "snapshot",
      nextOffset: input?.offset ? null : 1,
    }));
    const user = userEvent.setup();
    const { container } = mount();
    await screen.findByRole("button", { name: "New feature" });
    await user.click(screen.getByRole("button", { name: "加载更多提交" }));
    await screen.findByRole("button", { name: "Older feature" });
    expect(screen.getAllByRole("button", { name: "New feature" })).toHaveLength(
      1,
    );
    expect(container.querySelectorAll("tbody tr")).toHaveLength(2);
    fireEvent.scroll(container.querySelector(".history-tree-viewport")!);
    await waitFor(() => expect(projectApi.gitHistory).toHaveBeenCalledTimes(2));
  });
  it("appends pages with a snapshot and loads full commit metadata", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("button", { name: "New feature" });
    await user.click(screen.getByRole("button", { name: "加载更多提交" }));
    await screen.findByRole("button", { name: "Older feature" });
    expect(projectApi.gitHistory).toHaveBeenLastCalledWith(
      "p",
      expect.objectContaining({ rootId: "r", offset: 1, snapshot: "snapshot" }),
    );
    await user.click(screen.getByRole("button", { name: "New feature" }));
    await screen.findByText(/Full message/);
    expect(screen.getByLabelText("全部文件差异")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "src/example.ts" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "查看 src/example.ts 的差异" })).toBeNull();
    expect(screen.getByText(/author@example.com/)).toBeInTheDocument();
  });
  it("opens the sessions whose files a commit carries", async () => {
    const user = userEvent.setup();
    mount();
    await screen.findByRole("button", { name: "New feature" });
    await user.click(
      await screen.findByTitle("该提交包含 1 个会话的变更"),
    );
    expect(projectApi.gitCommitSessions).toHaveBeenCalledWith(
      "p",
      expect.objectContaining({ rootId: "r", shas: expect.arrayContaining([sha]) }),
    );
    expect(screen.getByRole("link", { name: "Active work" })).toHaveAttribute(
      "href",
      expect.stringContaining("s1"),
    );
  });
  it("ignores branch sessions that no commit carries", async () => {
    vi.mocked(projectApi.gitCommitSessions).mockResolvedValue({
      links: [{ sha, sessions: [] }],
    });
    mount();
    await screen.findByRole("button", { name: "New feature" });
    await waitFor(() => expect(projectApi.gitCommitSessions).toHaveBeenCalled());
    expect(
      screen.queryByTitle(/该提交包含 \d+ 个会话的变更/),
    ).not.toBeInTheDocument();
  });
  it("reloads the page for the selected branch scope", async () => {
    vi.mocked(projectApi.gitHistory).mockImplementation(async (_id, input) => ({
      commits: [
        input?.ref === "master"
          ? { ...commit, id: "c".repeat(40), subject: "Master merge", refs: ["master"] }
          : commit,
      ],
      refs: [],
      snapshot: input?.ref ?? "all",
      nextOffset: null,
    }));
    const scoped: GitWorkspaceSummary = {
      ...workspace,
      branches: [
        { name: "feature/vibe", head: sha, upstream: null, checkedOutPath: "/fixture" },
        { name: "master", head: "c".repeat(40), upstream: "origin/master", checkedOutPath: null },
      ],
    };
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={scoped} projectId="p" rootId="r" />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    await screen.findByRole("button", { name: "New feature" });
    await user.selectOptions(
      screen.getByRole("combobox", { name: "历史范围" }),
      "master",
    );
    await screen.findByRole("button", { name: "Master merge" });
    expect(projectApi.gitHistory).toHaveBeenLastCalledWith(
      "p",
      expect.objectContaining({ rootId: "r", ref: "master" }),
    );
    expect(
      screen.queryByRole("button", { name: "New feature" }),
    ).not.toBeInTheDocument();
  });
  it("sends the selected commit and expected HEAD after confirming a context action", async () => {
    const user = userEvent.setup();
    mount();
    const title = await screen.findByRole("button", { name: "New feature" });
    fireEvent.contextMenu(title.closest("tr")!);
    await user.click(
      await screen.findByRole("menuitem", { name: "Cherry-pick 到当前分支…" }),
    );
    expect(screen.getByRole("dialog")).toHaveTextContent("/fixture");
    await user.click(screen.getByRole("button", { name: "确认执行" }));
    await waitFor(() =>
      expect(projectApi.gitAction).toHaveBeenCalledWith(
        "p",
        expect.objectContaining({
          rootId: "r",
          action: "cherry-pick",
          target: sha,
          expectedHead: sha,
          confirmed: true,
        }),
      ),
    );
  });
  it("hides empty Epic UI and removes the Epic creation entry", async () => {
    vi.mocked(projectApi.gitCommitSessions).mockResolvedValue({ links: [] });
    vi.mocked(projectApi.gitAssociations).mockResolvedValue({
      epics: [],
      refs: [],
      branches: [],
      sessions: [],
    });
    mount();
    await screen.findByRole("button", { name: "New feature" });
    expect(
      screen.queryByTitle(/该提交包含 \d+ 个会话的变更/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Epics · 0")).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "新建 Epic" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
  it("retries failed details without replacing the history list", async () => {
    vi.mocked(projectApi.gitCommit).mockRejectedValueOnce(
      new Error("详情暂时不可用"),
    );
    const user = userEvent.setup();
    const { container } = mount();
    await user.click(
      await screen.findByRole("button", { name: "New feature" }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "详情暂时不可用",
    );
    await user.click(screen.getByRole("button", { name: "重试详情" }));
    await screen.findByText(/Full message/);
    expect(container.querySelectorAll("tbody tr")).toHaveLength(1);
    expect(projectApi.gitCommit).toHaveBeenCalledTimes(2);
  });
  it("does not auto-load unrelated pages while filtering the loaded history", async () => {
    const user = userEvent.setup();
    const { container } = mount();
    await screen.findByRole("button", { name: "New feature" });
    await user.type(
      screen.getByRole("textbox", { name: "搜索提交、作者、sha" }),
      "New",
    );
    fireEvent.scroll(container.querySelector(".history-tree-viewport")!);
    expect(projectApi.gitHistory).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "加载更多提交" }));
    await waitFor(() => expect(projectApi.gitHistory).toHaveBeenCalledTimes(2));
  });
  it("offers commit and push from the row menu while work is pending", async () => {
    vi.mocked(projectApi.gitCommitPreview).mockResolvedValue({
      branch: "main",
      head: sha,
      upstream: "origin/main",
      ahead: 2,
      files: [{ path: "src/example.ts", code: "M", staged: false }],
      truncated: false,
    });
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "提交操作：New feature" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "提交更改…" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    expect(
      screen.getByRole("menuitem", { name: "推送提交…" }),
    ).not.toHaveAttribute("aria-disabled", "true");
    await user.click(screen.getByRole("menuitem", { name: "提交更改…" }));
    expect(await screen.findByRole("dialog")).toHaveTextContent("提交当前分支");
    expect(
      within(
        await screen.findByRole("list", { name: "待提交文件" }),
      ).getByText("src/example.ts"),
    ).toBeInTheDocument();
  });
  it("keeps commit and push disabled when nothing is pending", async () => {
    const user = userEvent.setup();
    mount();
    await user.click(
      await screen.findByRole("button", { name: "提交操作：New feature" }),
    );
    await waitFor(() =>
      expect(
        screen.getByRole("menuitem", { name: "提交更改…" }),
      ).toHaveAttribute("aria-disabled", "true"),
    );
    expect(
      screen.getByRole("menuitem", { name: "推送提交…" }),
    ).toHaveAttribute("aria-disabled", "true");
  });
});

describe("cold start recovery", () => {
  it("reloads the history once the local API answers again", async () => {
    const history = vi.mocked(projectApi.gitHistory);
    history.mockRejectedValueOnce(new Error("runtime is not up yet"));
    mount();

    await waitFor(() => expect(history).toHaveBeenCalledTimes(1));
    await screen.findByText(/runtime is not up yet/);

    act(() => {
      useApiConnectivityStore.getState().markFailure(true);
      useApiConnectivityStore.getState().markSuccess();
    });

    await waitFor(() => expect(history).toHaveBeenCalledTimes(2));
    expect(await screen.findByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "New feature",
    );
  });
});
