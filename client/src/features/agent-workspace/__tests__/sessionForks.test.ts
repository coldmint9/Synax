import { describe, expect, it } from "vitest";
import type { AgentSession } from "../../../adapters/transport/agentRuntime";
import {
  buildForkForest,
  flattenForkForest,
  forkedFromSessionId,
  isForkedSession,
} from "../sessionForks";

function session(overrides: Partial<AgentSession> & { id: string }): AgentSession {
  return {
    projectId: "p1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: overrides.id,
    prompt: "",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    completedAt: null,
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    sessionMetadata: null,
    ...overrides,
  };
}

const fork = (
  id: string,
  parentId: string,
  createdAt = "2026-01-02T00:00:00Z",
  metadata: Record<string, unknown> = {},
) =>
  session({
    id,
    createdAt,
    updatedAt: createdAt,
    sessionMetadata: { forkedFromSessionId: parentId, ...metadata },
  });

const options = {
  collapsed: new Set<string>(),
  selectedId: null,
  nestUnderPinned: true,
};

describe("fork lineage", () => {
  it("reads only a non-empty string as a parent", () => {
    expect(forkedFromSessionId(fork("f", "p"))).toBe("p");
    expect(forkedFromSessionId(session({ id: "s" }))).toBeNull();
    expect(
      forkedFromSessionId(
        session({ id: "s", sessionMetadata: { forkedFromSessionId: "  " } }),
      ),
    ).toBeNull();
    expect(
      forkedFromSessionId(
        session({ id: "s", sessionMetadata: { forkedFromSessionId: 42 } }),
      ),
    ).toBeNull();
    expect(isForkedSession(fork("f", "p"))).toBe(true);
    expect(isForkedSession(session({ id: "s" }))).toBe(false);
  });
});

describe("buildForkForest", () => {
  it("nests a fork under the conversation it was copied from", () => {
    const parent = session({ id: "parent", createdAt: "2026-01-05T00:00:00Z" });
    const child = fork("fork", "parent");
    const other = session({ id: "other", createdAt: "2026-01-04T00:00:00Z" });

    const forest = buildForkForest([parent, child, other], options);

    expect(forest.map((node) => node.session.id)).toEqual(["parent", "other"]);
    expect(forest[0].children.map((node) => node.session.id)).toEqual(["fork"]);
    expect(forest[0].children[0].depth).toBe(1);
    expect(forest[0].children[0].isLastChild).toBe(true);
    expect(flattenForkForest(forest).map((node) => node.session.id)).toEqual([
      "parent",
      "fork",
      "other",
    ]);
  });

  it("keeps a fork whose source is not on this page as a root", () => {
    const orphan = fork("fork", "not-loaded");
    const forest = buildForkForest([orphan], options);
    expect(forest).toHaveLength(1);
    expect(forest[0].depth).toBe(0);
    expect(forest[0].children).toEqual([]);
  });

  it("seats a pinned fork at the top instead of nesting it", () => {
    const parent = session({ id: "parent" });
    const pinnedFork = fork("fork", "parent", "2026-01-02T00:00:00Z", {
      pinned: true,
    });
    const forest = buildForkForest([parent, pinnedFork], options);
    expect(forest.map((node) => node.session.id)).toEqual(["parent", "fork"]);
    expect(forest[0].children).toEqual([]);
  });

  it("keeps a fork of a pinned session reachable in the rail", () => {
    const pinnedParent = session({
      id: "pinned",
      sessionMetadata: { pinned: true },
    });
    const child = fork("fork", "pinned");
    
    
    const rail = buildForkForest([pinnedParent, child], {
      ...options,
      nestUnderPinned: false,
    });
    expect(rail.map((node) => node.session.id)).toEqual(["pinned", "fork"]);
    expect(rail[1].depth).toBe(0);
  });

  it("nests a fork of a fork two levels deep", () => {
    const root = session({ id: "a" });
    const middle = fork("b", "a", "2026-01-02T00:00:00Z");
    const leaf = fork("c", "b", "2026-01-03T00:00:00Z");

    const forest = buildForkForest([root, middle, leaf], options);
    expect(forest).toHaveLength(1);
    const levelOne = forest[0].children[0];
    expect(levelOne.session.id).toBe("b");
    expect(levelOne.depth).toBe(1);
    expect(levelOne.children[0].session.id).toBe("c");
    expect(levelOne.children[0].depth).toBe(2);
    expect(flattenForkForest(forest).map((node) => node.session.id)).toEqual([
      "a",
      "b",
      "c",
    ]);
  });

  it("orders sibling forks newest first", () => {
    const parent = session({ id: "parent" });
    const older = fork("older", "parent", "2026-01-02T00:00:00Z");
    const newer = fork("newer", "parent", "2026-01-09T00:00:00Z");
    const forest = buildForkForest([parent, older, newer], options);
    expect(
      forest[0].children.map((node) => node.session.id),
    ).toEqual(["newer", "older"]);
  });

  it("collapses a chip without losing the fork that is open", () => {
    const parent = session({ id: "parent" });
    const child = fork("fork", "parent");
    const collapsed = new Set(["parent"]);

    const closed = buildForkForest([parent, child], {
      ...options,
      collapsed,
    });
    expect(closed[0].expanded).toBe(false);
    expect(flattenForkForest(closed).map((node) => node.session.id)).toEqual([
      "parent",
    ]);

    const open = buildForkForest([parent, child], {
      ...options,
      collapsed,
      selectedId: "fork",
    });
    expect(open[0].expanded).toBe(true);
    expect(open[0].descendantSelected).toBe(true);
    expect(flattenForkForest(open).map((node) => node.session.id)).toEqual([
      "parent",
      "fork",
    ]);
  });

  it("keeps every session of a corrupted lineage loop at the top level", () => {
    const a = fork("a", "b");
    const b = fork("b", "a");
    const forest = buildForkForest([a, b], options);
    expect(forest.map((node) => node.session.id)).toEqual(["a", "b"]);
    expect(forest.every((node) => node.children.length === 0)).toBe(true);
  });

  it("ignores a session that points at itself", () => {
    const self = fork("self", "self");
    const forest = buildForkForest([self], options);
    expect(forest).toHaveLength(1);
    expect(forest[0].children).toEqual([]);
  });
});
