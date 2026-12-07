import { describe, expect, it } from "vitest";
import {
  SUPER_DEFAULT_MAX_CONCURRENT,
  SUPER_MIN_CONCURRENT,
  normalizeSuperConcurrency,
  workspaceFromMetadata,
  createEmptySuperGraph,
  liveNodeCount,
  superConcurrencyLimit,
  type SuperEdge,
  type SuperGraph,
  type SuperNode,
} from "../../../../../packages/contracts/super-coding.js";
import {
  addMessageCount,
  appendNodeMessage,
  admitNode,
  archiveNode,
  buildDependencyIndex,
  closeGraph,
  createsCycle,
  finalizeVerifiedRun,
  graphStall,
  markPhase,
  markUnhandledFailure,
  missedFailure,
  planReadyRound,
  setNodeStatus,
  stallGraph,
  upsertEdge,
  upsertNode,
} from "../super-graph.js";

const NOW = "2026-10-29T00:00:00.000Z";

function node(id: string, overrides: Partial<SuperNode> = {}): SuperNode {
  return {
    id,
    title: id,
    taskType: "implement",
    objective: `objective ${id}`,
    deliverable: `deliverable ${id}`,
    acceptance: [],
    scope: [],
    status: "queued",
    depth: 0,
    model: "model-implement",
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

function graph(overrides: Partial<SuperGraph> = {}): SuperGraph {
  return { ...createEmptySuperGraph({ sessionId: "session-1", now: NOW }), ...overrides };
}

function dependency(from: string, to: string): SuperEdge {
  return { id: `dep:${from}->${to}`, from, to, kind: "dependency", count: 1 };
}

describe("stored Super graphs", () => {
  it("normalizes legacy paused nodes as cancelled without mutating stored metadata", () => {
    const stored = graph({ nodes: [node("a"), node("b", { status: "completed" })] });
    Reflect.set(stored.nodes[0], "status", "paused");
    const workspace = workspaceFromMetadata("session-1", { superGraph: stored }, NOW);
    expect(workspace.runs[0]?.nodes.map((entry) => entry.status)).toEqual(["cancelled", "completed"]);
    expect(stored.nodes[0]?.status).toBe("paused");
  });
});

describe("admitNode", () => {
  it("admits a node while the budget lasts", () => {
    expect(admitNode(graph(), node("a"), [])).toEqual({ ok: true });
  });

  it("rejects a duplicate id with one action", () => {
    const graphWithNode = upsertNode(graph(), node("a"), NOW);
    const rejection = admitNode(graphWithNode, node("a"), []);
    expect(rejection.ok).toBe(false);
    if (rejection.ok) return;
    expect(rejection.code).toBe("DUP_ID");
    expect(rejection.action).toContain("a");
  });

  it("rejects a node whose parent is missing or not yet planned", () => {
    const noParent = admitNode(graph(), node("child", { depth: 1 }), []);
    expect(noParent.ok).toBe(false);
    if (!noParent.ok) expect(noParent.code).toBe("NO_PARENT");

    const missingParent = admitNode(graph(), node("child", { depth: 1 }), ["ghost"]);
    expect(missingParent.ok).toBe(false);
    if (!missingParent.ok) expect(missingParent.code).toBe("NO_PARENT");

    const partialParent = admitNode(
      upsertNode(graph(), node("a"), NOW),
      node("child", { depth: 1 }),
      ["a", "ghost"],
    );
    expect(partialParent.ok).toBe(false);
    if (!partialParent.ok) {
      expect(partialParent.code).toBe("NO_PARENT");
      expect(partialParent.message).toContain("ghost");
    }
  });

  it("rejects a self dependency as a cycle", () => {
    const rejection = admitNode(graph(), node("a"), ["a"]);
    expect(rejection.ok).toBe(false);
    if (!rejection.ok) {
      expect(rejection.code).toBe("CYCLE");
      expect(rejection.action).toContain("back-edge");
    }
  });

  it("rejects the node that would exceed maxNodes - 1 and keeps the verify slot", () => {
    let limited = graph({ maxNodes: 4 });
    for (const id of ["a", "b", "c"])
      limited = upsertNode(limited, node(id), NOW);
    const rejection = admitNode(limited, node("d"), []);
    expect(rejection.ok).toBe(false);
    if (!rejection.ok) {
      expect(rejection.code).toBe("BUDGET");
      expect(rejection.message).toContain("3/3");
    }
    expect(liveNodeCount(limited)).toBe(3);
  });

  it("frees the slot of a failed node instead of blocking the graph", () => {
    let limited = graph({ maxNodes: 4 });
    for (const id of ["a", "b", "c"])
      limited = upsertNode(limited, node(id), NOW);
    expect(admitNode(limited, node("d"), []).ok).toBe(false);

    const failed = setNodeStatus(
      limited,
      "c",
      { status: "failed", error: "child session failed to start." },
      NOW,
    );
    
    expect(failed.nodes.find((entry) => entry.id === "c")?.error).toBe(
      "child session failed to start.",
    );
    expect(liveNodeCount(failed)).toBe(2);
    expect(admitNode(failed, node("d"), []).ok).toBe(true);
  });
});

describe("createsCycle", () => {
  it("detects a back-edge into an existing chain", () => {
    const chain = graph({
      nodes: [node("a"), node("b", { depth: 1 }), node("c", { depth: 2 })],
      edges: [dependency("a", "b"), dependency("b", "c")],
    });
    expect(createsCycle(chain, "a", ["c"])).toBe(true);
    expect(createsCycle(chain, "c", ["a"])).toBe(false);
    expect(createsCycle(chain, "d", ["b"])).toBe(false);
  });

  it("ignores message edges", () => {
    const messaging = graph({
      nodes: [node("a"), node("b")],
      edges: [{ id: "msg:b->a", from: "b", to: "a", kind: "message", count: 2 }],
    });
    expect(createsCycle(messaging, "a", ["b"])).toBe(false);
  });
});

describe("archiveNode", () => {
  it("archives completed and failed nodes only", () => {
    for (const status of ["queued", "running", "waiting_input", "archived"] as const) {
      const unchanged = graph({ nodes: [node("a", { status })] });
      expect(archiveNode(unchanged, "a", NOW)).toBe(unchanged);
    }
    for (const status of ["completed", "failed"] as const) {
      const before = graph({ nodes: [node("a", { status })], rev: 4 });
      const archived = archiveNode(before, "a", NOW);
      expect(archived.nodes[0]?.status).toBe("archived");
      expect(archived.rev).toBe(5);
      expect(before.nodes[0]?.status).toBe(status);
      expect(liveNodeCount(archived)).toBe(0);
    }
  });
});

describe("closeGraph", () => {
  it("archives finished nodes, adds one verify node and stays idempotent", () => {
    const before = graph({
      rev: 2,
      nodes: [
        node("a", { status: "completed" }),
        node("b", { status: "failed" }),
        node("c", { status: "running", childSessionId: "child-c" }),
      ],
    });
    const verify = node("verify", { taskType: "verify" });
    const closed = closeGraph(before, { now: NOW, verifyNode: verify });
    expect(closed.rev).toBe(3);
    expect(closed.phase).toBe("running");
    expect(closed.verifyNodeId).toBe("verify");
    expect(closed.nodes.map((entry) => entry.status)).toEqual([
      "archived",
      "archived",
      "running",
      "queued",
    ]);
    expect(closed.nodes.filter((entry) => entry.id === "verify")).toHaveLength(1);

    const again = closeGraph(closed, { now: NOW, verifyNode: verify });
    expect(again.verifyNodeId).toBe("verify");
    expect(again.nodes).toHaveLength(closed.nodes.length);
    expect(again.nodes.filter((entry) => entry.id === "verify")).toHaveLength(1);
    expect(again.rev).toBe(4);
  });

  it("fits the verify node into a full budget without tripping admission", () => {
    let full = graph({ maxNodes: 4 });
    for (const id of ["a", "b", "c"])
      full = upsertNode(full, node(id, { status: "completed" }), NOW);
    const closed = closeGraph(full, { now: NOW, verifyNode: node("verify") });
    expect(closed.nodes).toHaveLength(4);
    expect(closed.phase).toBe("running");
  });

  it("reports done when the verify node already completed and never archives it", () => {
    const running = graph({
      nodes: [node("a", { status: "completed" })],
    });
    const closed = closeGraph(running, { now: NOW, verifyNode: node("verify") });
    const settled = {
      ...closed,
      nodes: closed.nodes.map((entry) =>
        entry.id === "verify" ? { ...entry, status: "completed" as const } : entry,
      ),
    };
    const done = closeGraph(settled, { now: NOW, verifyNode: node("verify") });
    expect(done.phase).toBe("done");
    expect(done.nodes.find((entry) => entry.id === "verify")?.status).toBe("completed");
    expect(done.nodes.filter((entry) => entry.id === "verify")).toHaveLength(1);
  });
});

describe("mutators", () => {
  it.each(["completed", "failed", "archived"] as const)(
    "does not overwrite or revive a %s node",
    (status) => {
      const before = graph({
        rev: 5,
        nodes: [node("a", { status, summary: "original" })],
      });
      for (const nextStatus of ["queued", "running", "waiting_permission", "waiting_input", "completed", "failed"] as const) {
        expect(setNodeStatus(before, "a", {
          status: nextStatus, summary: "late", childSessionId: "late-child",
        }, NOW)).toBe(before);
      }
    },
  );

  it("bumps rev once per change and never mutates the input", () => {
    const base = graph();
    const snapshot = structuredClone(base);

    const withNode = upsertNode(base, node("a"), NOW);
    expect(withNode.rev).toBe(1);

    const withEdge = upsertEdge(withNode, dependency("a", "b"), NOW);
    expect(withEdge.rev).toBe(2);

    const running = setNodeStatus(
      withEdge,
      "a",
      { status: "running", childSessionId: "child-a" },
      NOW,
    );
    expect(running.rev).toBe(3);
    expect(running.nodes[0]?.childSessionId).toBe("child-a");

    const messaged = addMessageCount(running, "a", NOW);
    expect(messaged.rev).toBe(4);
    expect(messaged.nodes[0]?.messages).toBe(1);

    const finallyRunning = markPhase(messaged, "running", NOW);
    expect(finallyRunning.rev).toBe(5);

    expect(base).toEqual(snapshot);
    expect(base.nodes).toHaveLength(0);
    expect(base.edges).toHaveLength(0);
  });

  it("replaces an existing node instead of duplicating it", () => {
    const base = upsertNode(graph(), node("a"), NOW);
    const replaced = upsertNode(base, node("a", { status: "completed" }), NOW);
    expect(replaced.nodes).toHaveLength(1);
    expect(replaced.nodes[0]?.status).toBe("completed");
    expect(replaced.rev).toBe(base.rev + 1);
  });

  it("keeps the graph untouched for unknown ids", () => {
    const base = upsertNode(graph(), node("a"), NOW);
    expect(setNodeStatus(base, "ghost", { status: "completed" }, NOW)).toBe(base);
    expect(addMessageCount(base, "ghost", NOW)).toBe(base);
    expect(archiveNode(base, "ghost", NOW)).toBe(base);
  });

  it("keeps a bounded per-node message log and bumps the revision", () => {
    let graph = createEmptySuperGraph({ sessionId: "s1", now: NOW, maxNodes: 8 });
    graph = upsertNode(
      graph,
      node("impl", { depth: 0, status: "running", childSessionId: "child-1" }),
      NOW,
    );
    for (let index = 0; index < 8; index += 1) {
      graph = appendNodeMessage(
        graph,
        "impl",
        { from: "user", text: `m${index}`, at: NOW, delivery: "queued" },
        NOW,
      );
    }
    const target = graph.nodes.find((item) => item.id === "impl")!;
    expect(target.messages).toBe(8);
    expect(target.messageLog).toHaveLength(6);
    expect(target.messageLog?.map((item) => item.text)).toEqual([
      "m2",
      "m3",
      "m4",
      "m5",
      "m6",
      "m7",
    ]);
    expect(graph.rev).toBe(9);
  });
});

describe("createEmptySuperGraph", () => {
  it("keeps a requested concurrency above the default instead of capping it", () => {
    const created = createEmptySuperGraph({
      sessionId: "session-1",
      now: NOW,
      maxNodes: 12,
      maxConcurrent: 9,
    });

    expect(created.maxConcurrent).toBe(9);
  });

  it("raises a requested concurrency that is below one child", () => {
    const created = createEmptySuperGraph({
      sessionId: "session-1",
      now: NOW,
      maxConcurrent: 0,
    });

    expect(created.maxConcurrent).toBe(SUPER_MIN_CONCURRENT);
    expect(created.maxConcurrent).toBe(1);
  });

  it("defaults a new graph to twenty nodes and twelve children", () => {
    const created = createEmptySuperGraph({ sessionId: "session-1", now: NOW });

    expect(created.maxNodes).toBe(20);
    expect(created.maxConcurrent).toBe(SUPER_DEFAULT_MAX_CONCURRENT);
    expect(created.maxConcurrent).toBe(12);
  });
});

describe("graphStall", () => {
  it("is not a stall while any node still owns a live child", () => {
    expect(
      graphStall(
        graph({ nodes: [node("a", { status: "running" }), node("b")] }),
      ),
    ).toBeNull();
  });

  it("is not a stall while nothing is left to run", () => {
    expect(
      graphStall(graph({ nodes: [node("a", { status: "completed" })] })),
    ).toBeNull();
  });

  it("names the failed node and keeps every dependency reason", () => {
    const stall = graphStall(
      graph({
        nodes: [
          node("a", { status: "failed", error: "model missing" }),
          node("b"),
        ],
      }),
    );
    expect(stall?.failedNodeId).toBe("a");
    expect(stall?.reason).toContain("model missing");
  });

  it("reports queued work that can never start without a failed node", () => {
    const stall = graphStall(graph({ nodes: [node("a"), node("b")] }));
    expect(stall?.failedNodeId).toBeNull();
    expect(stall?.reason).toContain("a, b");
  });

  it("freezes the graph with one reason on every node that never ran", () => {
    const stalled = stallGraph(
      graph({
        nodes: [
          node("a", { status: "failed", error: "model missing" }),
          node("b", { status: "queued" }),
          node("c", { status: "completed" }),
        ],
      }),
      { reason: "no progress possible", now: "2026-10-29T00:01:00.000Z" },
    );
    expect(stalled.phase).toBe("failed");
    expect(stalled.phaseError).toBe("no progress possible");
    expect(stalled.nodes.map((entry) => entry.status)).toEqual([
      "failed",
      "failed",
      "completed",
    ]);
    expect(stalled.nodes[1]?.error).toBe("no progress possible");
    expect(stalled.rev).toBe(1);
  });
});

describe("missedFailure", () => {
  it("never calls a freshly planned graph a failure", () => {
    expect(
      missedFailure(graph({ nodes: [node("a"), node("b")] })),
    ).toBeNull();
  });

  it("settles a failed node that still has queued work", () => {
    const stall = missedFailure(
      graph({
        nodes: [
          node("a", { status: "failed", error: "model missing" }),
          node("b"),
        ],
      }),
    );
    expect(stall?.failedNodeId).toBe("a");
    expect(stall?.reason).toContain("model missing");
  });

  it("leaves the history a replacement plan was admitted on alone", () => {
    expect(
      missedFailure(
        graph({
          nodes: [
            node("a", { status: "failed", error: "boom" }),
            node("b", { status: "completed" }),
          ],
        }),
      ),
    ).toBeNull();
  });

  it("ends a graph carrying an unhandled start failure", () => {
    const marked = markUnhandledFailure(
      graph({ nodes: [node("a", { status: "failed", error: "boom" })] }),
      "Node a failed to start: boom",
      "2026-10-29T00:01:00.000Z",
    );
    const stall = missedFailure(marked);
    expect(stall?.failedNodeId).toBe("a");
    expect(stall?.reason).toContain("boom");
    expect(stall?.reason).toContain("no node is left running");
  });
});

describe("concurrency bounds", () => {
  it("publishes one child as the only bound and twelve as the default", () => {
    expect(SUPER_MIN_CONCURRENT).toBe(1);
    expect(SUPER_DEFAULT_MAX_CONCURRENT).toBe(12);
  });

  it("keeps a persisted graph limit above the default as written", () => {
    expect(superConcurrencyLimit({ maxConcurrent: 9 })).toBe(9);
    expect(superConcurrencyLimit({ maxConcurrent: 12 })).toBe(12);
  });

  it("clamps a persisted graph limit below one to a single child", () => {
    expect(superConcurrencyLimit({ maxConcurrent: 0 })).toBe(1);
    expect(superConcurrencyLimit({ maxConcurrent: -3 })).toBe(1);
  });

  it("truncates a fractional limit and treats an unreadable one as the default", () => {
    expect(normalizeSuperConcurrency(2.7)).toBe(2);
    expect(normalizeSuperConcurrency(Number.NaN)).toBe(
      SUPER_DEFAULT_MAX_CONCURRENT,
    );
  });
});

describe("planReadyRound", () => {
  it("starts three independent nodes in one round when three slots are free", () => {
    const scheduled = graph({
      maxConcurrent: 3,
      nodes: [node("a"), node("b", { depth: 1 }), node("c", { depth: 2 })],
    });

    const round = planReadyRound(scheduled);

    expect(round.limit).toBe(3);
    expect(round.slots).toBe(3);
    expect(round.ready.map((entry) => entry.id)).toEqual(["a", "b", "c"]);
    expect(round.blocked).toEqual([]);
  });

  it("never fills more slots than the limit allows", () => {
    const scheduled = graph({
      maxConcurrent: 2,
      nodes: [node("a"), node("b"), node("c"), node("d")],
    });

    const round = planReadyRound(scheduled);

    expect(round.ready.map((entry) => entry.id)).toEqual(["a", "b"]);
    expect(round.slots).toBe(2);
  });

  it("gates a node whose prerequisite has not completed", () => {
    const scheduled = graph({
      maxConcurrent: 5,
      nodes: [node("a"), node("b", { depth: 1 })],
      edges: [dependency("a", "b")],
    });

    const round = planReadyRound(scheduled);

    expect(round.ready.map((entry) => entry.id)).toEqual(["a"]);
    expect(round.blocked).toEqual([]);

    const unblocked = planReadyRound(
      graph({
        maxConcurrent: 5,
        nodes: [node("a", { status: "completed" }), node("b", { depth: 1 })],
        edges: [dependency("a", "b")],
      }),
    );
    expect(unblocked.ready.map((entry) => entry.id)).toEqual(["b"]);
  });

  it("never starts a node downstream of a failed prerequisite", () => {
    const scheduled = graph({
      maxConcurrent: 5,
      nodes: [
        node("a", { status: "failed", error: "boom" }),
        node("b", { depth: 1 }),
        node("c", { depth: 2 }),
      ],
      edges: [dependency("a", "b"), dependency("b", "c")],
    });

    const round = planReadyRound(scheduled);

    expect(round.ready).toEqual([]);
    expect(round.blocked).toEqual(["b"]);
  });

  it("lists a node once even when two prerequisites point at it", () => {
    const scheduled = graph({
      maxConcurrent: 5,
      nodes: [
        node("a", { status: "completed" }),
        node("b", { status: "completed" }),
        node("c", { depth: 1 }),
      ],
      edges: [dependency("a", "c"), dependency("b", "c")],
    });

    const index = buildDependencyIndex(scheduled);
    expect(index.requires.get("c")).toEqual(["a", "b"]);
    const round = planReadyRound(scheduled, index);

    expect(round.ready.map((entry) => entry.id)).toEqual(["c"]);
    expect(new Set(round.ready.map((entry) => entry.id)).size).toBe(1);
  });

  it("drains a backlog in admission order without starving a late node", () => {
    let scheduled = graph({
      maxConcurrent: 2,
      nodes: [node("a"), node("b"), node("c"), node("d"), node("e")],
    });

    const first = planReadyRound(scheduled);
    expect(first.ready.map((entry) => entry.id)).toEqual(["a", "b"]);

    const started: string[] = [];
    for (let pass = 0; pass < 10; pass += 1) {
      const round = planReadyRound(scheduled);
      if (round.ready.length === 0) break;
      for (const next of round.ready) {
        started.push(next.id);
        scheduled = setNodeStatus(
          scheduled,
          next.id,
          { status: "running", childSessionId: `child-${next.id}` },
          NOW,
        );
      }
      
      const settled = scheduled.nodes.find((entry) => entry.status === "running");
      if (!settled) break;
      scheduled = setNodeStatus(
        scheduled,
        settled.id,
        { status: "completed", summary: "done" },
        NOW,
      );
    }

    expect(started).toEqual(["a", "b", "c", "d", "e"]);
  });

  it("only starts the verification node once close reserved it", () => {
    const scheduled = graph({
      maxConcurrent: 5,
      verifyNodeId: "verify",
      nodes: [node("work"), node("verify", { status: "queued" })],
    });

    const round = planReadyRound(scheduled);

    expect(round.ready.map((entry) => entry.id)).toEqual(["verify"]);
  });

  it("schedules 500 nodes and 1000 edges in one index build inside 250ms", () => {
    const seeds = Array.from({ length: 10 }, (_unused, index) =>
      node(`n${index}`, { status: "completed" }),
    );
    const queued = Array.from({ length: 490 }, (_unused, index) =>
      node(`n${index + 10}`, { depth: 1 }),
    );
    const edges: SuperEdge[] = [];
    for (let index = 0; edges.length < 1000; index += 1) {
      const target = `n${10 + (index % queued.length)}`;
      const source = `n${(index + Math.floor(index / queued.length)) % seeds.length}`;
      edges.push(dependency(source, target));
    }
    const scheduled = graph({ maxConcurrent: 5, nodes: [...seeds, ...queued], edges });

    const startedAt = performance.now();
    const round = planReadyRound(scheduled);
    const elapsed = performance.now() - startedAt;

    expect(round.ready).toHaveLength(5);
    expect(round.ready.map((entry) => entry.id)).toEqual([
      "n10",
      "n11",
      "n12",
      "n13",
      "n14",
    ]);
    expect(elapsed).toBeLessThan(250);
  });
});

describe("finalizeVerifiedRun", () => {
  it("delivers a run whose verification completed with nothing left to run", () => {
    const closed = graph({
      phase: "running",
      verifyNodeId: "verify",
      nodes: [
        node("a", { status: "archived", summary: "shipped" }),
        node("verify", { taskType: "verify", status: "completed" }),
      ],
    });

    const settled = finalizeVerifiedRun(closed, NOW);

    expect(settled.phase).toBe("done");
    expect(settled.rev).toBe(closed.rev + 1);
  });

  it("leaves a run open while any node can still run", () => {
    const open = graph({
      phase: "running",
      verifyNodeId: "verify",
      nodes: [
        node("a", { status: "running" }),
        node("verify", { taskType: "verify", status: "completed" }),
      ],
    });

    expect(finalizeVerifiedRun(open, NOW)).toBe(open);
  });

  it("waits for a verification that has not settled or is missing", () => {
    const running = graph({
      phase: "running",
      verifyNodeId: "verify",
      nodes: [
        node("a", { status: "archived" }),
        node("verify", { taskType: "verify", status: "running" }),
      ],
    });
    const unverified = graph({
      phase: "running",
      nodes: [node("a", { status: "archived" })],
    });

    expect(finalizeVerifiedRun(running, NOW)).toBe(running);
    expect(finalizeVerifiedRun(unverified, NOW)).toBe(unverified);
  });
});
