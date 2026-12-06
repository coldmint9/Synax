import { render, screen, within, fireEvent } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import type { GitWorkspaceSummary } from "../../adapters/transport/project";
import GitHistoryTree from "./GitHistoryTree";
import { ContextMenuProvider } from "../../shared/ui/context-menu/ContextMenuProvider";
import { MemoryRouter } from "react-router-dom";

const workspace: GitWorkspaceSummary = {
  repositoryRoot: "/fixture/repo",
  defaultPath: "/fixture/repo",
  branches: [],
  worktrees: [],
  commits: [
    {
      id: "merge1",
      parents: ["left", "right"],
      subject: "Merge UI",
      author: "Alex",
      authoredAt: "2026-09-26T00:00:00Z",
      refs: ["main"],
      rebase: false,
    },
    {
      id: "left",
      parents: [],
      subject: "Improve inputs",
      author: "Casey",
      authoredAt: "2026-09-25T00:00:00Z",
      refs: [],
      rebase: false,
    },
  ],
};

describe("Git history table", () => {
  it("draws a multi-lane graph that grows with branch topology", () => {
    const commits = [
      {
        ...workspace.commits[0],
        id: "merge",
        subject: "Merge UI",
        parents: ["left", "right"],
        refs: ["main"],
      },
      {
        ...workspace.commits[0],
        id: "left",
        subject: "Improve inputs",
        parents: ["base"],
        refs: ["feature/inputs"],
      },
      {
        ...workspace.commits[0],
        id: "right",
        subject: "Branch work",
        parents: ["base"],
        refs: [],
      },
      {
        ...workspace.commits[0],
        id: "base",
        subject: "Root commit",
        parents: [],
        refs: [],
      },
    ];
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={{ ...workspace, commits }} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const rail = container.querySelector(".history-tree-rail")!;
    const width = Number(rail.getAttribute("width"));
    expect(width).toBeGreaterThan(12);
    expect(rail).toHaveAttribute("viewBox", `0 0 ${width} 180`);
    expect(container.querySelector(".history-tree-table-wrap")).toHaveStyle({
      "--history-rail-width": `${width}px`,
    });
    expect(rail.querySelectorAll("circle")).toHaveLength(4);
    expect(rail.querySelectorAll("path").length).toBeGreaterThan(1);
    const strokes = [...rail.querySelectorAll("path")].map(
      (path) => (path as SVGPathElement).style.stroke,
    );
    expect(new Set(strokes).size).toBeGreaterThan(1);
    expect(strokes.every((stroke) => stroke && stroke !== "currentColor")).toBe(true);
    expect(rail.querySelectorAll(".history-tree-omission")).toHaveLength(0);
    expect(screen.queryByText(/分支图最多显示/)).toBeNull();
    const table = screen.getByRole("table", { name: "Git 提交历史" });
    expect(within(table).getByText("Branch work")).toBeInTheDocument();
    expect(within(table).getByText("feature/inputs")).toBeInTheDocument();
  });

  it("colors branch tags from the commit lane and exposes a history pane resizer", () => {
    const commits = [
      {
        ...workspace.commits[0],
        id: "merge",
        subject: "Merge UI",
        parents: ["left", "right"],
        refs: ["refs/heads/main"],
      },
      {
        ...workspace.commits[0],
        id: "left",
        subject: "Improve inputs",
        parents: ["base"],
        refs: ["refs/remotes/origin/feature/inputs"],
      },
      {
        ...workspace.commits[0],
        id: "right",
        subject: "Branch work",
        parents: ["base"],
        refs: ["refs/tags/v1"],
      },
      {
        ...workspace.commits[0],
        id: "base",
        subject: "Root commit",
        parents: [],
        refs: [],
      },
    ];
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree
            workspace={{
              ...workspace,
              worktrees: [
                {
                  path: "/fixture/repo",
                  head: "merge",
                  branch: "main",
                  detached: false,
                  primary: true,
                  locked: false,
                  prunable: false,
                  managed: false,
                  dirty: false,
                  sessionCount: 0,
                },
              ],
              commits,
            }}
          />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const layout = container.querySelector(".git-history-layout") as HTMLElement;
    expect(layout.style.getPropertyValue("--git-history-pane")).toBe("300px");
    const resizer = container.querySelector(".git-history-resizer");
    expect(resizer).toHaveAttribute("role", "separator");
    expect(resizer).toHaveAttribute("aria-label", "调整历史栏宽度");
    const main = container.querySelector(".history-row-ref");
    expect(main).toHaveClass("is-local");
    expect(main.style.getPropertyValue("--git-ref-color")).toBe("#2E6BFF");
    expect(main.style.getPropertyValue("--git-ref-ink")).toBe("#fff");
    const remote = Array.from(container.querySelectorAll(".history-row-ref")).find(
      (node) => node.textContent === "origin/feature/inputs",
    );
    expect(remote).toHaveClass("is-remote");
    const tag = Array.from(container.querySelectorAll(".history-row-ref")).find(
      (node) => node.textContent === "v1",
    );
    expect(tag).toHaveClass("is-tag");
    expect(container.querySelector(".git-head-label")).toHaveClass("is-head");
  });

  it("keeps every commit in the list when the graph caps visible lanes", () => {
    const commits = Array.from({ length: 100 }, (_, index) => ({
      ...workspace.commits[0],
      id: `merge-${index}`,
      subject: `Merge ${index}`,
      parents: [`merge-${index + 1}`, `branch-${index}`],
    }));
    commits.push({ ...commits[0], id: "branch-0", subject: "Hidden lane commit", parents: [] });
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={{ ...workspace, commits }} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const rail = container.querySelector(".history-tree-rail")!;
    expect(Number(rail.getAttribute("width"))).toBeGreaterThan(12);
    expect(rail.querySelectorAll(".history-tree-omission").length).toBeGreaterThan(0);
    expect(screen.getByText(/分支图最多显示 10 条轨道/)).toBeInTheDocument();
    const table = screen.getByRole("table", { name: "Git 提交历史" });
    expect(within(table).getAllByRole("row", { hidden: true })).toHaveLength(102);
    expect(within(table).getByText("Hidden lane commit")).toBeInTheDocument();
  });

  it("renders a compact table including commit ID and opens commit details by keyboard", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const table = screen.getByRole("table", { name: "Git 提交历史" });
    expect(
      within(table).getAllByRole("columnheader", { hidden: true }),
    ).toHaveLength(2);
    const select = within(table).getByRole("button", {
      name: "Improve inputs",
    });
    select.focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "Improve inputs",
    );
    expect(within(table).getAllByRole("row")).toHaveLength(3);
    expect(container.querySelector(".history-tree-rail")).toHaveAttribute(
      "height",
      "90",
    );
    expect(container.querySelector(".history-tree-omission")).toBeNull();
  });

  it("filters the typographic list by search without a component-library table", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    expect(screen.queryByRole("button", { name: "合并提交" })).toBeNull();
    expect(screen.queryByRole("button", { name: "全部" })).toBeNull();
    expect(container.querySelector(".history-tree-rail")).toHaveAttribute(
      "height",
      "90",
    );
    await user.type(
      screen.getByRole("textbox", { name: "搜索提交、作者、sha" }),
      "Casey",
    );
    expect(
      screen.getByRole("button", { name: "Improve inputs" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Merge UI" }),
    ).not.toBeInTheDocument();
    expect(container.querySelector(".history-tree-rail")).toHaveAttribute(
      "height",
      "45",
    );
    await user.type(
      screen.getByRole("textbox", { name: "搜索提交、作者、sha" }),
      " no match",
    );
    expect(container.querySelector(".history-tree-rail")).toBeNull();
  });

  it("closes the inspector with Escape, restores focus, and preserves scroll", async () => {
    const user = userEvent.setup();
    const { container } = render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const viewport = container.querySelector(".history-tree-viewport")!;
    viewport.scrollTop = 180;
    const trigger = screen.getByRole("button", {
      name: "Improve inputs",
      exact: true,
    });
    await user.click(trigger);
    expect(screen.getByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "Improve inputs",
    );
    expect(viewport.scrollTop).toBe(180);
    await user.keyboard("{Escape}");
    expect(
      screen.getByRole("region", { name: "未选择提交" }),
    ).toHaveTextContent("选择一个提交查看补丁");
    expect(trigger).toHaveFocus();
    expect(viewport.scrollTop).toBe(180);
  });

  it("supports arrow navigation and does not steal slash while typing in search", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    const first = screen.getByRole("button", { name: "Merge UI", exact: true });
    first.focus();
    await user.keyboard("{ArrowDown}");
    expect(
      screen.getByRole("button", { name: "Improve inputs", exact: true }),
    ).toHaveFocus();
    await user.keyboard("{ArrowUp}");
    expect(first).toHaveFocus();
    await user.keyboard("/");
    const search = screen.getByRole("textbox", {
      name: "搜索提交、作者、sha",
    });
    expect(search).toHaveFocus();
    await user.type(search, "feature/");
    expect(search).toHaveValue("feature/");
    expect(screen.getByText("没有匹配的提交")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "清除筛选" }));
    expect(search).toHaveFocus();
    expect(search).toHaveValue("");
    expect(first).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Merge UI", exact: true }),
    ).toBeInTheDocument();
  });

  it("allows opening details from a focused row and moving through filtered commits", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    screen
      .getByRole("button", { name: "Merge UI", exact: true })
      .closest("tr")!
      .focus();
    await user.keyboard("{Enter}");
    expect(screen.getByRole("region", { name: "提交补丁" })).toHaveTextContent("Merge UI");
    expect(screen.queryByRole("button", { name: "上一个提交" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一个提交" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭提交详情" })).toBeNull();
    await user.keyboard("j");
    expect(screen.getByRole("region", { name: "提交补丁" })).toHaveTextContent(
      "Improve inputs",
    );
    await user.keyboard("k");
    expect(screen.getByRole("region", { name: "提交补丁" })).toHaveTextContent("Merge UI");
  });

  it("folds refs without removing access to local, remote and tag actions", async () => {
    const user = userEvent.setup();
    const withRefs = {
      ...workspace,
      commits: [
        {
          ...workspace.commits[0],
          refs: ["refs/heads/main", "refs/remotes/origin/main", "refs/tags/v1"],
        },
      ],
    };
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={withRefs} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    await user.click(screen.getByRole("button", { name: "Merge UI", exact: true }));
    const stage = screen.getByRole("region", { name: "提交补丁" });
    expect(
      screen.queryByRole("button", { name: "origin/main", exact: true }),
    ).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: "查看另外 2 个引用" });
    await user.click(trigger);
    expect(
      screen.getByRole("button", { name: "origin/main", exact: true }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "v1", exact: true }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
    expect(screen.queryByText("此提交的引用")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(stage).toHaveTextContent("Merge UI");
  });

  it("exposes row actions without requiring a right-click", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    await user.click(
      screen.getByRole("button", { name: "提交操作：Improve inputs" }),
    );
    expect(
      screen.getByRole("menuitem", { name: "查看提交详情" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("menuitem", { name: "Cherry-pick 到当前分支…" }),
    ).toBeInTheDocument();
    await user.keyboard("{Escape}");
  });

  it("copies the full commit ID with explicit feedback", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    await user.click(
      screen.getByRole("button", { name: "Improve inputs", exact: true }),
    );
    await user.click(screen.getByRole("button", { name: "复制 Commit ID" }));
    expect(await navigator.clipboard.readText()).toBe("left");
    expect(screen.getByText("已复制 Commit ID")).toBeInTheDocument();
  });

  it("returns focus to search if filtering removed the original detail trigger", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter>
        <ContextMenuProvider>
          <GitHistoryTree workspace={workspace} />
        </ContextMenuProvider>
      </MemoryRouter>,
    );
    await user.click(
      screen.getByRole("button", { name: "Improve inputs", exact: true }),
    );
    const search = screen.getByRole("textbox", {
      name: "搜索提交、作者、sha",
    });
    fireEvent.change(search, { target: { value: "not-found" } });
    expect(screen.queryByRole("button", { name: "关闭提交详情" })).toBeNull();
    await user.keyboard("{Escape}");
    expect(search).toHaveFocus();
  });
});
