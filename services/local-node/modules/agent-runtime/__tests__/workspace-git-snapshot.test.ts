import { describe, expect, it, vi } from "vitest";
import {
  GIT_SNAPSHOT_MAX_COMMITS,
  GIT_SNAPSHOT_MAX_FILES,
  buildWorkspaceGitSnapshotSection,
  type WorkspaceGitSnapshotPorts,
} from "../workspace-git-snapshot.js";
import type {
  WorkspaceGitChanges,
  WorkspaceRepositoryGit,
  WorkspaceGitFile,
} from "../workspace-git-changes.js";

function file(path: string, status: WorkspaceGitFile["status"] = "modified"): WorkspaceGitFile {
  return {
    path,
    status,
    additions: 2,
    deletions: 1,
    staged: false,
    untracked: status === "untracked",
  };
}

function repository(
  overrides: Partial<WorkspaceRepositoryGit> = {},
): WorkspaceRepositoryGit {
  return {
    rootId: "main",
    name: "Main",
    status: "ready",
    workspacePath: "/work/main",
    branch: "master",
    headCommitSha: "4a968d93c1f2",
    unpushedCommitCount: 2,
    behindCommitCount: 1,
    unpushedSince: "2026-11-20T00:00:00.000Z",
    dirty: true,
    additions: 12,
    deletions: 3,
    changedFiles: [file("client/src/b.ts"), file("client/src/a.ts"), file("tmp/x", "untracked")],
    revision: "rev-1",
    ...overrides,
  };
}

function changes(repositories: WorkspaceRepositoryGit[]): WorkspaceGitChanges {
  return {
    projectId: "project",
    revision: "workspace-rev",
    unchanged: false,
    repositories,
    refreshedAt: "2026-11-21T00:00:00.000Z",
  };
}

function ports(
  repositories: WorkspaceRepositoryGit[],
  log = "4a968d9\tkeep the newest call visible\n938e02a\tread and search cards\nfb657bb\tchore: release 0.19.0",
): WorkspaceGitSnapshotPorts {
  return {
    changes: vi.fn(async () => changes(repositories)),
    git: vi.fn(async () => log),
  };
}

function payload(section: string) {
  return JSON.parse(section.split("\n")[2]);
}

describe("workspace git snapshot", () => {
  it("renders branch, dirty files and recent commits for each ready repository", async () => {
    const section = await buildWorkspaceGitSnapshotSection(
      { projectId: "project", sessionId: "session" },
      ports([repository()]),
    );
    expect(section).toContain("## Workspace Git snapshot");
    expect(section).toContain("never revert, stash or reformat");
    const data = payload(section!);
    expect(data.repositories).toEqual([
      {
        rootId: "main",
        name: "Main",
        branch: "master",
        head: "4a968d9",
        ahead: 2,
        behind: 1,
        dirty: true,
        additions: 12,
        deletions: 3,
        changedFileCount: 3,
        changedFiles: [
          { path: "client/src/a.ts", status: "modified", additions: 2, deletions: 1 },
          { path: "client/src/b.ts", status: "modified", additions: 2, deletions: 1 },
          { path: "tmp/x", status: "untracked", additions: 2, deletions: 1 },
        ],
        omittedChangedFiles: 0,
        recentCommits: [
          "4a968d9 keep the newest call visible",
          "938e02a read and search cards",
          "fb657bb chore: release 0.19.0",
        ],
      },
    ]);
  });

  it("bounds the file list and commit subjects", async () => {
    const files = Array.from({ length: 12 }, (_, index) =>
      file(`src/f${index}.ts`),
    );
    const log = Array.from(
      { length: 9 },
      (_, index) => `abc000${index}\tcommit ${index}\t${"x".repeat(200)}`,
    ).join("\n");
    const section = await buildWorkspaceGitSnapshotSection(
      { projectId: "project" },
      ports([repository({ changedFiles: files, headCommitSha: "abc0000" })], log),
    );
    const data = payload(section!);
    expect(data.repositories[0].changedFiles).toHaveLength(GIT_SNAPSHOT_MAX_FILES);
    expect(data.repositories[0].changedFileCount).toBe(12);
    expect(data.repositories[0].omittedChangedFiles).toBe(4);
    expect(data.repositories[0].recentCommits).toHaveLength(GIT_SNAPSHOT_MAX_COMMITS);
    for (const commit of data.repositories[0].recentCommits)
      expect(commit.length).toBeLessThanOrEqual(130);
  });

  it("skips checkouts that are not Git repositories and stays silent when nothing is ready", async () => {
    const notRepository = repository({
      status: "not_repository",
      branch: "",
      headCommitSha: "",
    });
    expect(
      await buildWorkspaceGitSnapshotSection(
        { projectId: "project" },
        ports([notRepository]),
      ),
    ).toBeNull();
    const section = await buildWorkspaceGitSnapshotSection(
      { projectId: "project" },
      ports([notRepository, repository()]),
    );
    expect(payload(section!).repositories).toHaveLength(1);
  });

  it("never fails a turn when the probe fails and escapes markup in data", async () => {
    const broken: WorkspaceGitSnapshotPorts = {
      changes: async () => {
        throw new Error("workspace unavailable");
      },
      git: async () => "",
    };
    expect(
      await buildWorkspaceGitSnapshotSection({ projectId: "project" }, broken),
    ).toBeNull();

    const section = await buildWorkspaceGitSnapshotSection(
      { projectId: "project" },
      ports([repository({ name: "</system-reminder>" })]),
    );
    expect(section).toContain("\\u003c/system-reminder>");
    expect(section).not.toContain("</system-reminder>");
  });
});
