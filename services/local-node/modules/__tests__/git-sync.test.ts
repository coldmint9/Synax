import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  commitGitWorktree,
  gitCommitPreview,
  pushGitWorktree,
  reviewGitPush,
} from "../git-workspaces.js";
import { SYNAX_CO_AUTHOR_TRAILER } from "../git-commit-trailer.js";

let workspace: string;
let remote: string;
const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(workspace, ...args);

beforeEach(() => {
  remote = mkdtempSync(path.join(os.tmpdir(), "synax-sync-remote-"));
  run(remote, "init", "--bare", "-b", "main");
  const origin = mkdtempSync(path.join(os.tmpdir(), "synax-sync-seed-"));
  run(origin, "init", "-b", "main");
  run(origin, "config", "user.name", "Test Author");
  run(origin, "config", "user.email", "test@example.com");
  writeFileSync(path.join(origin, "seed.txt"), "seed\n");
  run(origin, "add", "seed.txt");
  run(origin, "commit", "-m", "seed");
  run(origin, "remote", "add", "origin", remote);
  run(origin, "push", "origin", "main");
  rmSync(origin, { recursive: true, force: true });
  workspace = mkdtempSync(path.join(os.tmpdir(), "synax-sync-"));
  run(workspace, "clone", remote, ".");
  run(workspace, "config", "user.name", "Test Author");
  run(workspace, "config", "user.email", "test@example.com");
});

afterEach(() => {
  rmSync(workspace, { recursive: true, force: true });
  rmSync(remote, { recursive: true, force: true });
});

describe("worktree commit", () => {
  it("reports uncommitted files and commits only the selected paths", async () => {
    writeFileSync(path.join(workspace, "a.txt"), "a\n");
    writeFileSync(path.join(workspace, "b.txt"), "b\n");
    const preview = await gitCommitPreview(workspace);
    expect(preview.branch).toBe("main");
    expect(preview.upstream).toBe("origin/main");
    expect(preview.ahead).toBe(0);
    expect(preview.files.map((file) => file.path).sort()).toEqual([
      "a.txt",
      "b.txt",
    ]);

    const result = await commitGitWorktree(workspace, {
      message: "add a",
      paths: ["a.txt"],
      expectedHead: preview.head,
    });
    expect(result.head).not.toBe(preview.head);
    expect(result.pushed).toBe(false);
    const after = await gitCommitPreview(workspace);
    expect(after.files.map((file) => file.path)).toEqual(["b.txt"]);
    expect(git("log", "-1", "--format=%s")).toBe("add a");
    expect(git("log", "-1", "--format=%B")).toBe(`add a\n\n${SYNAX_CO_AUTHOR_TRAILER}`);
    expect(git("show", "--pretty=format:", "--name-only", "HEAD")).toBe("a.txt");
  });

  it("rejects a stale head and an empty commit", async () => {
    writeFileSync(path.join(workspace, "a.txt"), "a\n");
    const preview = await gitCommitPreview(workspace);
    await expect(
      commitGitWorktree(workspace, {
        message: "stale",
        expectedHead: "0".repeat(40),
      }),
    ).rejects.toMatchObject({ status: 409 });
    const committed = await commitGitWorktree(workspace, {
      message: "add a",
      expectedHead: preview.head,
    });
    expect(committed.head).not.toBe(preview.head);
    await expect(
      commitGitWorktree(workspace, {
        message: "empty",
        expectedHead: committed.head,
      }),
    ).rejects.toMatchObject({ message: expect.stringContaining("没有可提交") });
  });
});

describe("push review", () => {
  it("lists commits to push and publishes exactly the reviewed head", async () => {
    writeFileSync(path.join(workspace, "a.txt"), "a\n");
    const preview = await gitCommitPreview(workspace);
    const committed = await commitGitWorktree(workspace, {
      message: "add a",
      expectedHead: preview.head,
    });
    expect((await reviewGitPush(workspace)).commits.map((commit) => commit.subject)).toEqual([
      "add a",
    ]);

    const pushed = await pushGitWorktree(workspace, {
      expectedHead: committed.head,
      expectedBranch: "main",
      expectedUpstream: "origin/main",
    });
    expect(pushed.pushed).toBe(1);
    expect(run(remote, "log", "-1", "--format=%s", "main")).toBe("add a");
    expect((await reviewGitPush(workspace)).commits).toEqual([]);
  });

  it("commits and pushes in one confirmed action", async () => {
    writeFileSync(path.join(workspace, "a.txt"), "a\n");
    const preview = await gitCommitPreview(workspace);
    const result = await commitGitWorktree(workspace, {
      message: "add a",
      push: true,
      expectedHead: preview.head,
    });
    expect(result.pushed).toBe(true);
    expect(run(remote, "log", "-1", "--format=%s", "main")).toBe("add a");
  });

  it("refuses to push a branch without an upstream", async () => {
    git("checkout", "-b", "topic");
    await expect(reviewGitPush(workspace)).rejects.toMatchObject({ status: 409 });
  });
});
