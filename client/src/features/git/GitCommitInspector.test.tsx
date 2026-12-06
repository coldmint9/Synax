import { fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type {
  GitCommitDetail,
  GitCommitSummary,
} from "../../adapters/transport/project";
import { GitCommitInspector } from "./GitCommitInspector";

const commit: GitCommitSummary = {
  id: "d485da23f115190d37ab6405815af1866e361297",
  parents: ["032e39d9a1b2c3d4e5f6a7b8c9d0e1f2a3b4c5d6"],
  subject: "fix(git): 归类待处理文件",
  author: "alex",
  authoredAt: "2026-11-09T14:26:52.000Z",
  refs: ["refs/heads/main"],
  rebase: false,
};

const firstPath =
  "services/local-node/modules/git-workspaces.test.ts";
const secondPath =
  "services/local-node/modules/git-session-index.ts";
const addedPath = "src/new-file.ts";
const binaryPath = "assets/logo.png";

const diff = `diff --git a/${firstPath} b/${firstPath}
index 1111111..2222222 100644
--- a/${firstPath}
+++ b/${firstPath}
@@ -10,2 +10,3 @@
 const before = true;
+const added = 1;
-const removed = 2;
 const after = true;
diff --git a/${secondPath} b/${secondPath}
index 3333333..4444444 100644
--- a/${secondPath}
+++ b/${secondPath}
@@ -1 +1 @@
-export const parent = null;
+export const parent = "requirement";
diff --git a/${addedPath} b/${addedPath}
new file mode 100644
index 0000000..5555555
--- /dev/null
+++ b/${addedPath}
@@ -0,0 +1 @@
+export const created = true;
diff --git a/${binaryPath} b/${binaryPath}
index 6666666..7777777 100644
Binary files a/${binaryPath} and b/${binaryPath} differ
`;

const detail: GitCommitDetail = {
  ...commit,
  authorEmail: "alex@example.test",
  committer: "alex",
  committerEmail: "alex@example.test",
  committedAt: "2026-11-09T14:26:52.000Z",
  message:
    "fix(git): 归类待处理文件\n\n将待处理文件按目录分组，便于合并前检查。",
  files: [
    { status: "M", path: firstPath },
    { status: "M", path: secondPath },
    { status: "A", path: addedPath },
    { status: "M", path: binaryPath },
  ],
  diff,
};

function mount() {
  return render(
    <GitCommitInspector
      commit={commit}
      detail={detail}
      error=""
      loading={false}
      refs={null}
      onClose={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
}

describe("commit inspector", () => {
  it("leads with the subject and commit size, without a second copy of the message", () => {
    mount();

    expect(screen.getByRole("heading", { level: 3 })).toHaveTextContent(
      "fix(git): 归类待处理文件",
    );
    const stats = screen.getByLabelText("改动统计");
    expect(stats).toHaveTextContent("4 个文件");
    expect(stats).toHaveTextContent("+3");
    expect(stats).toHaveTextContent("−2");
    expect(screen.queryByText(commit.subject, { selector: ".git-commit-details p" })).toBeNull();
    expect(screen.getByText(/将待处理文件按目录分组/)).toBeInTheDocument();
    expect(screen.queryByText("提交者")).toBeNull();
    expect(screen.getByLabelText("Commit ID d485da23f115190d37ab6405815af1866e361297"))
      .toHaveTextContent("d485da23");
  });

  it("shows the whole patch as soon as a commit is selected", () => {
    mount();

    expect(screen.getByLabelText("全部文件差异")).toBeInTheDocument();
    expect(screen.getByText("const added = 1;")).toBeInTheDocument();
    expect(screen.getByText("export const created = true;")).toBeInTheDocument();
    expect(screen.getByText("二进制文件，没有可显示的文本差异")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "全部补丁" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: `查看 ${firstPath} 的差异` }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "上一个提交" })).toBeNull();
    expect(screen.queryByRole("button", { name: "下一个提交" })).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭提交详情" })).toBeNull();
  });

  it("puts author, date, sha and the message body in a typographic details region", () => {
    const { container } = mount();

    const details = container.querySelector(".git-commit-details");
    expect(details).not.toBeNull();
    expect(details).toHaveTextContent("alex");
    expect(details).toHaveTextContent("alex@example.test");
    expect(details).toHaveTextContent("d485da23");
    expect(details).toHaveTextContent("父提交");
    expect(details).toHaveTextContent("4 个文件");
    expect(details).toHaveTextContent(/将待处理文件按目录分组/);
    expect(container.querySelector(".git-commit-hero")).toBeNull();
    expect(container.querySelector(".git-project__dot")).toBeNull();
  });

  it("collapses a file patch in place instead of opening a single-file view", async () => {
    const user = userEvent.setup();
    mount();

    const first = screen.getByRole("button", { name: `折叠 ${firstPath}` });
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("const added = 1;")).toBeInTheDocument();
    expect(screen.getByText("export const created = true;")).toBeInTheDocument();

    await user.click(first);

    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(first).toHaveAccessibleName(`展开 ${firstPath}`);
    expect(screen.queryByText("const added = 1;")).toBeNull();
    expect(screen.getByText("export const created = true;")).toBeInTheDocument();
    expect(screen.getByLabelText("全部文件差异")).toBeInTheDocument();
    expect(screen.queryByLabelText(`${firstPath} 的差异`)).toBeNull();
    expect(screen.queryByRole("button", { name: "关闭文件差异" })).toBeNull();

    await user.click(first);
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("const added = 1;")).toBeInTheDocument();
  });

  it("jumps between files in the same list with n and p", async () => {
    const user = userEvent.setup();
    const { container } = mount();

    const first = screen.getByRole("button", { name: `折叠 ${firstPath}` });
    await user.click(first);
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("const added = 1;")).toBeNull();

    fireEvent.keyDown(document, { key: "n" });
    expect(first).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("const added = 1;")).toBeNull();
    expect(container.querySelector(`[data-path="${secondPath}"]`)).toHaveAttribute(
      "data-focused",
      "true",
    );
    expect(screen.getByText("export const parent = \"requirement\";")).toBeInTheDocument();
    expect(screen.getByLabelText("全部文件差异")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "p" });
    expect(first).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("const added = 1;")).toBeInTheDocument();
    expect(container.querySelector(`[data-path="${firstPath}"]`)).toHaveAttribute(
      "data-focused",
      "true",
    );
    expect(screen.getByText("export const parent = \"requirement\";")).toBeInTheDocument();
  });
});
