import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { projectApi } from "../../adapters/transport/project";
import { GitSyncDialog } from "./GitSyncDialog";

vi.mock("../../adapters/transport/project", () => ({
  projectApi: {
    gitSyncPreview: vi.fn(),
    gitSync: vi.fn(),
  },
}));
vi.mock("../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    previewSessionGitSync: vi.fn(),
    pullSessionBranch: vi.fn(),
  },
}));

const head = "a".repeat(40);

function preview(overrides: Record<string, unknown> = {}) {
  return {
    branch: "feature/login",
    upstream: "origin/feature/login",
    behind: 2,
    ahead: 0,
    head,
    dirtyFiles: [] as string[],
    commits: [
      {
        id: "c41d2e9000000000000000000000000000000000",
        subject: "feat(ui): Git 面板支持键盘导航",
        author: "陈昱",
        authoredAt: "2026-11-05T02:12:00.000Z",
      },
    ],
    ...overrides,
  };
}

function result(overrides: Record<string, unknown> = {}) {
  return {
    status: "fast-forward",
    upstream: "origin/feature/login",
    behind: 0,
    ahead: 0,
    head: "b".repeat(40),
    files: [] as string[],
    ...overrides,
  };
}

const target = { kind: "project" as const, projectId: "p", rootId: "root" };

afterEach(() => {
  vi.clearAllMocks();
});

describe("GitSyncDialog", () => {
  it("lists incoming commits and pulls only after confirmation", async () => {
    vi.mocked(projectApi.gitSyncPreview).mockResolvedValue(
      preview() as Awaited<ReturnType<typeof projectApi.gitSyncPreview>>,
    );
    vi.mocked(projectApi.gitSync).mockResolvedValue(
      result() as Awaited<ReturnType<typeof projectApi.gitSync>>,
    );

    render(<GitSyncDialog target={target} onClose={() => {}} />);

    expect(
      await screen.findByRole("heading", { name: "远端有 2 个新提交" }),
    ).toBeInTheDocument();
    expect(screen.getByText("feat(ui): Git 面板支持键盘导航")).toBeInTheDocument();
    expect(projectApi.gitSync).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: /快进更新/ }));

    await waitFor(() =>
      expect(projectApi.gitSync).toHaveBeenCalledWith("p", {
        expectedHead: head,
        strategy: "ff-only",
        rootId: "root",
      }),
    );
    expect(
      await screen.findByRole("heading", { name: /已更新到/ }),
    ).toBeInTheDocument();
  });

  it("blocks the pull while the checkout has uncommitted changes", async () => {
    vi.mocked(projectApi.gitSyncPreview).mockResolvedValue(
      preview({ dirtyFiles: ["client/a.ts"] }) as Awaited<
        ReturnType<typeof projectApi.gitSyncPreview>
      >,
    );

    render(<GitSyncDialog target={target} onClose={() => {}} />);

    expect(
      await screen.findByText(/有 1 个未提交文件/),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /快进更新/ })).toBeDisabled();
  });

  it("asks for a merge when the branch diverged", async () => {
    vi.mocked(projectApi.gitSyncPreview).mockResolvedValue(
      preview({ behind: 2, ahead: 3 }) as Awaited<
        ReturnType<typeof projectApi.gitSyncPreview>
      >,
    );
    vi.mocked(projectApi.gitSync).mockResolvedValue(
      result({ status: "merged" }) as Awaited<
        ReturnType<typeof projectApi.gitSync>
      >,
    );

    render(<GitSyncDialog target={target} onClose={() => {}} />);

    fireEvent.click(
      await screen.findByRole("button", { name: /合并远端并更新/ }),
    );

    await waitFor(() =>
      expect(projectApi.gitSync).toHaveBeenCalledWith("p", {
        expectedHead: head,
        strategy: "merge",
        rootId: "root",
      }),
    );
  });
});
