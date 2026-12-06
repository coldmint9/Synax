import { describe, expect, it } from "vitest";
import {
  acquireScopeLocks,
  attachNodesToStages,
  deriveSuperStageStatus,
  findScopeLockConflict,
  missingRequiredArtifacts,
  pruneScopeLocks,
  publishNodeArtifacts,
  scopePathsConflict,
  type SuperGraph,
  type SuperNode,
} from "../../../../../packages/contracts/super-coding.js";

const NOW = "2026-10-29T00:00:01.000Z";

function node(id: string, overrides: Partial<SuperNode> = {}): SuperNode {
  return {
    id,
    title: id,
    taskType: "implement",
    objective: id,
    deliverable: id,
    acceptance: [],
    scope: [],
    status: "queued",
    depth: 0,
    model: "model",
    effort: "high",
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function graph(nodes: SuperNode[], overrides: Partial<SuperGraph> = {}): SuperGraph {
  return {
    id: "super:s1",
    sessionId: "s1",
    rev: 1,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 3,
    nodes,
    edges: [],
    verifyNodeId: null,
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("super workflow helpers", () => {
  it("treats nested paths and a workspace-wide lock as conflicts", () => {
    expect(scopePathsConflict("services/local-node", "services/local-node/foo.ts")).toBe(
      true,
    );
    expect(scopePathsConflict("client", "services")).toBe(false);
    expect(scopePathsConflict("*", "client/src")).toBe(true);
  });

  it("finds a held lock on an overlapping scope and ignores the holder itself", () => {
    const locks = [
      {
        path: "services/local-node",
        nodeId: "a",
        childSessionId: "child-a",
        acquiredAt: NOW,
      },
    ];
    expect(findScopeLockConflict(locks, ["services/local-node/super-coding"], "b")?.nodeId).toBe(
      "a",
    );
    expect(findScopeLockConflict(locks, ["services/local-node"], "a")).toBeNull();
    expect(findScopeLockConflict(locks, ["client"], "b")).toBeNull();
  });

  it("releases locks when the holder is no longer running or waiting", () => {
    const running = graph([node("a", { status: "running", scope: ["client"] })]);
    const locked = acquireScopeLocks(running, running.nodes[0], NOW);
    expect(locked.locks).toHaveLength(1);
    const settled = pruneScopeLocks(
      {
        ...locked,
        nodes: locked.nodes.map((entry) => ({ ...entry, status: "completed" as const })),
      },
      NOW,
    );
    expect(settled.locks).toEqual([]);
  });

  it("keeps locks while a node is waiting for input", () => {
    const waiting = graph([
      node("a", { status: "waiting_input", scope: ["client"], childSessionId: "child-a" }),
    ]);
    const locked = acquireScopeLocks(waiting, waiting.nodes[0], NOW);
    expect(pruneScopeLocks(locked, NOW).locks).toHaveLength(1);
  });

  it("publishes declared artifacts, or a summary artifact when none were declared", () => {
    const declared = publishNodeArtifacts(
      graph([
        node("a", {
          status: "completed",
          summary: "did the work",
          produces: [{ id: "diff-a", kind: "diff", title: "Patch" }],
        }),
      ]),
      node("a", {
        status: "completed",
        summary: "did the work",
        produces: [{ id: "diff-a", kind: "diff", title: "Patch" }],
      }),
      NOW,
    );
    expect(declared.artifacts).toEqual([
      expect.objectContaining({
        id: "diff-a",
        kind: "diff",
        ref: "did the work",
        nodeId: "a",
      }),
    ]);

    const implicit = publishNodeArtifacts(
      graph([node("b", { status: "completed", summary: "notes" })]),
      node("b", { status: "completed", summary: "notes" }),
      NOW,
    );
    expect(implicit.artifacts?.[0]).toMatchObject({
      id: "artifact:b:summary",
      kind: "summary",
      ref: "notes",
    });
  });

  it("lists missing required artifacts", () => {
    const stored = graph([node("b")], {
      artifacts: [
        {
          id: "plan-a",
          kind: "plan",
          title: "Plan",
          nodeId: "a",
          createdAt: NOW,
        },
      ],
    });
    expect(missingRequiredArtifacts(stored, { requiresArtifacts: ["plan-a"] })).toEqual([]);
    expect(missingRequiredArtifacts(stored, { requiresArtifacts: ["plan-a", "diff-a"] })).toEqual([
      "diff-a",
    ]);
  });

  it("derives stage status from node statuses and attaches stageId nodes", () => {
    const pending = deriveSuperStageStatus(
      { nodes: [node("a"), node("b")] },
      { nodeIds: ["a", "b"] },
    );
    expect(pending).toBe("pending");
    const running = deriveSuperStageStatus(
      { nodes: [node("a", { status: "completed" }), node("b")] },
      { nodeIds: ["a", "b"] },
    );
    expect(running).toBe("running");
    const done = deriveSuperStageStatus(
      {
        nodes: [node("a", { status: "completed" }), node("b", { status: "completed" })],
      },
      { nodeIds: ["a", "b"] },
    );
    expect(done).toBe("completed");

    const attached = attachNodesToStages(
      graph([node("a", { stageId: "explore" }), node("b", { stageId: "explore" })]),
      NOW,
    );
    expect(attached.stages).toEqual([
      expect.objectContaining({
        id: "explore",
        nodeIds: ["a", "b"],
        status: "pending",
      }),
    ]);
  });
});
