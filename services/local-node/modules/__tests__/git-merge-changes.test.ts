






import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mergeSessionChangesInto } from "../git-workspaces.js";

let workspace: string;
let worktrees: string[];

const run = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const git = (...args: string[]) => run(workspace, ...args);
const at = (dir: string, ...args: string[]) => run(dir, ...args);

const write = (cwd: string, name: string, body: string) =>
  writeFileSync(path.join(cwd, name), body);

const head = (cwd: string) => at(cwd, "rev-parse", "HEAD");


function worktree(branch: string): string {
  const dir = mkdtempSync(path.join(os.tmpdir(), "synax-merge-wt-"));
  worktrees.push(dir);
  git("worktree", "add", "-b", branch, dir, "HEAD");
  return dir;
}

beforeEach(() => {
  worktrees = [];
  workspace = mkdtempSync(path.join(os.tmpdir(), "synax-merge-main-"));
  run(workspace, "init", "-b", "main");
  run(workspace, "config", "user.name", "Test Author");
  run(workspace, "config", "user.email", "test@example.com");
  write(workspace, "seed.txt", "seed\n");
  run(workspace, "add", "seed.txt");
  run(workspace, "commit", "-m", "seed");
});

afterEach(() => {
  for (const dir of worktrees) rmSync(dir, { recursive: true, force: true });
  rmSync(workspace, { recursive: true, force: true });
});


describe("merge session changes", { timeout: 30_000 }, () => {
  it("commits only the listed paths in the session's own checkout", async () => {
    write(workspace, "a.txt", "a\n");
    write(workspace, "b.txt", "b\n");

    const result = await mergeSessionChangesInto({
      workDir: workspace,
      target: workspace,
      paths: ["a.txt"],
      message: "flow: add a",
    });

    expect(result.merged).toBe(false);
    expect(result.commit).toBe(head(workspace));
    expect(git("log", "-1", "--pretty=%s")).toBe("flow: add a");
    expect(git("show", "--pretty=format:", "--name-only", "HEAD").split("\n")).toEqual(["a.txt"]);
    
    expect(git("status", "--porcelain")).toContain("?? b.txt");
  });

  it("replays as a success without a second commit", async () => {
    write(workspace, "a.txt", "a\n");
    const first = await mergeSessionChangesInto({
      workDir: workspace,
      target: workspace,
      paths: ["a.txt"],
      message: "flow: add a",
    });

    const replay = await mergeSessionChangesInto({
      workDir: workspace,
      target: workspace,
      paths: ["a.txt"],
      message: "flow: add a",
    });

    expect(first.commit).toBeDefined();
    expect(replay).toEqual({ merged: false });
    expect(head(workspace)).toBe(first.commit);
  });

  it("commits in the session's worktree, then fast-forwards the main checkout", async () => {
    const tree = worktree("flow/login");
    write(tree, "w.txt", "worktree work\n");

    const result = await mergeSessionChangesInto({
      workDir: tree,
      target: workspace,
      paths: ["w.txt"],
      message: "flow: add w",
    });

    expect(result.merged).toBe(true);
    expect(result.commit).toBe(head(workspace));
    expect(readFileSync(path.join(workspace, "w.txt"), "utf8")).toBe("worktree work\n");
    
    expect(git("rev-list", "-n", "1", "--count", "--merges", "HEAD")).toBe("0");
    expect(at(tree, "rev-parse", "flow/login")).toBe(head(workspace));
  });

  it("does not merge the worktree branch twice", async () => {
    const tree = worktree("flow/login");
    write(tree, "w.txt", "worktree work\n");
    const first = await mergeSessionChangesInto({
      workDir: tree,
      target: workspace,
      paths: ["w.txt"],
      message: "flow: add w",
    });

    const replay = await mergeSessionChangesInto({
      workDir: tree,
      target: workspace,
      paths: ["w.txt"],
      message: "flow: add w",
    });

    expect(first.merged).toBe(true);
    expect(replay.merged).toBe(false);
    expect(head(workspace)).toBe(first.commit);
  });

  it("aborts a conflicting merge and leaves the checkout where it was", async () => {
    const tree = worktree("flow/login");
    write(tree, "conflict.txt", "from the worktree\n");
    at(tree, "add", "conflict.txt");
    at(tree, "commit", "-m", "worktree side");

    write(workspace, "conflict.txt", "from main\n");
    git("add", "conflict.txt");
    git("commit", "-m", "main side");
    const before = head(workspace);

    const failure = await mergeSessionChangesInto({
      workDir: tree,
      target: workspace,
      paths: ["conflict.txt"],
      message: "flow: merge",
    }).catch((error: unknown) => error);

    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toContain("conflicts in conflict.txt");
    expect(head(workspace)).toBe(before);
    expect(git("status", "--porcelain")).toBe("");
    expect(existsSync(path.join(workspace, ".git", "MERGE_HEAD"))).toBe(false);
    expect(readFileSync(path.join(workspace, "conflict.txt"), "utf8")).toBe("from main\n");
  });

  it("refuses to merge between two different repositories", async () => {
    const other = mkdtempSync(path.join(os.tmpdir(), "synax-merge-other-"));
    try {
      run(other, "init", "-b", "main");
      write(other, "o.txt", "other\n");
      await expect(
        mergeSessionChangesInto({
          workDir: other,
          target: workspace,
          paths: ["o.txt"],
          message: "flow: merge",
        }),
      ).rejects.toThrow(/different repositories/);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it("merges a committed worktree branch even when no paths are pending", async () => {
    
    const tree = worktree("flow/committed");
    write(tree, "done.txt", "already committed\n");
    at(tree, "add", "done.txt");
    at(tree, "commit", "-m", "session committed its own work");

    const result = await mergeSessionChangesInto({
      workDir: tree,
      target: workspace,
      paths: [],
      message: "flow: land",
    });

    expect(result.merged).toBe(true);
    expect(readFileSync(path.join(workspace, "done.txt"), "utf8")).toBe(
      "already committed\n",
    );
  });

  it("refuses an empty path list when the session already works in the checkout", async () => {
    await expect(
      mergeSessionChangesInto({
        workDir: workspace,
        target: workspace,
        paths: [],
        message: "flow: land",
      }),
    ).rejects.toThrow(/no changes left to land/);
  });
});
