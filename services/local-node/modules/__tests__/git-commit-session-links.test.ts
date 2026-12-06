import { describe, expect, it } from "vitest";
import {
  linkCommitSessions,
  repositoryPathPrefix,
} from "../git-commit-session-links.js";

describe("linkCommitSessions", () => {
  it("credits a session to the commit that carries the files it edited", () => {
    const links = linkCommitSessions(
      [
        { sha: "c3", paths: ["docs/readme.md"] },
        { sha: "c2", paths: ["src/a.ts"] },
        { sha: "c1", paths: ["src/b.ts"] },
      ],
      [
        { id: "a", title: "A", status: "idle", paths: ["src/a.ts"] },
        { id: "b", title: "B", status: "running", paths: ["src/b.ts", "docs/readme.md"] },
      ],
    );
    expect(links.get("c3")?.map((session) => session.id)).toEqual(["b"]);
    expect(links.get("c2")?.map((session) => session.id)).toEqual(["a"]);
    expect(links.get("c1")?.map((session) => session.id)).toEqual(["b"]);
  });

  it("ignores commits whose files no session edited", () => {
    const links = linkCommitSessions(
      [{ sha: "c1", paths: ["CHANGELOG.md", "src/unrelated.ts"] }],
      [
        { id: "a", title: "A", status: "idle", paths: [] },
        { id: "b", title: "B", status: "idle", paths: ["src/other.ts"] },
      ],
    );
    expect(links.size).toBe(0);
  });

  it("consumes a path once so it cannot credit older commits", () => {
    const links = linkCommitSessions(
      [
        { sha: "new", paths: ["src/a.ts"] },
        { sha: "old", paths: ["src/a.ts"] },
      ],
      [{ id: "a", title: "A", status: "idle", paths: ["src/a.ts"] }],
    );
    expect(links.get("new")?.map((session) => session.id)).toEqual(["a"]);
    expect(links.has("old")).toBe(false);
  });
});

describe("repositoryPathPrefix", () => {
  it("maps the repository root, a linked worktree and a nested workspace", () => {
    expect(repositoryPathPrefix("/repo", [], "/repo")).toBe("");
    expect(repositoryPathPrefix("/repo", ["/repo-worktrees/topic"], "/repo-worktrees/topic")).toBe("");
    expect(repositoryPathPrefix("/repo", [], "/repo/packages/app")).toBe("packages/app");
  });

  it("rejects workspaces outside the repository", () => {
    expect(repositoryPathPrefix("/repo", [], "/elsewhere")).toBeNull();
    expect(repositoryPathPrefix("/repo", [], "/repo-sibling")).toBeNull();
  });
});
