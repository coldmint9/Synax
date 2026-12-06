import { describe, expect, it } from "vitest";
import { createEmptySuperGraph, type SuperGraph, type SuperNode } from "../../../../../packages/contracts/super-coding.js";
import {
  SuperGraphConflictError,
  createSuperService,
  type NewSuperNodeInput,
  type SuperServiceDeps,
} from "../super-service.js";

const SESSION = "session-1";
const START = Date.UTC(2026, 9, 29, 0, 0, 0);

function node(id: string, overrides: Partial<SuperNode> = {}): SuperNode {
  return {
    id,
    title: `Task ${id}`,
    taskType: "implement",
    objective: `Objective ${id}`,
    deliverable: `Deliverable ${id}`,
    acceptance: [],
    scope: [],
    status: "queued",
    depth: 0,
    model: "model:implement",
    effort: "high",
    childSessionId: null,
    messages: 0,
    summary: null,
    error: null,
    createdAt: new Date(START).toISOString(),
    updatedAt: new Date(START).toISOString(),
    ...overrides,
  };
}

function nodeInput(
  id: string,
  overrides: Partial<NewSuperNodeInput> = {},
): NewSuperNodeInput {
  return {
    id,
    title: `Task ${id}`,
    taskType: "implement",
    objective: `Objective ${id}`,
    deliverable: `Deliverable ${id}`,
    acceptance: [`acceptance ${id}`],
    ...overrides,
  };
}

function workspaceDeps(initial: SuperGraph[] = []) {
  let stored = initial.map((graph) => structuredClone(graph));
  let tick = 0;
  const started: Array<{ node: SuperNode; brief: string }> = [];
  const woken: Array<{ childSessionId: string; status: string }> = [];
  const deps: SuperServiceDeps = {
    async readGraph() {
      return stored[0] ? structuredClone(stored[0]) : null;
    },
    async readGraphs() {
      return stored.map((graph) => structuredClone(graph));
    },
    async writeGraph(graph, expectedRev) {
      const current = stored.find((run) => run.id === graph.id);
      if ((current?.rev ?? -1) !== expectedRev)
        throw new SuperGraphConflictError(
          SESSION,
          expectedRev,
          current?.rev ?? null,
        );
      const index = stored.findIndex((run) => run.id === graph.id);
      const next = structuredClone(graph);
      if (index >= 0) stored[index] = next;
      else stored.push(next);
    },
    async clearGraph() {
      stored = [];
    },
    publish() {},
    async startChild({ node: target, brief }) {
      started.push({ node: target, brief });
      return { childSessionId: `child-${target.id}` };
    },
    async deliverToChild() {
      return "queued";
    },
    async stopChild() {},
    async wakeParent(input) {
      woken.push({ childSessionId: input.childSessionId, status: input.status });
    },
    modelFor(taskType) {
      return `model:${taskType}`;
    },
    effortFor() {
      return "high";
    },
    now() {
      tick += 1;
      return new Date(START + tick * 1_000).toISOString();
    },
  };
  return {
    deps,
    started,
    woken,
    runs: () => stored.map((graph) => structuredClone(graph)),
  };
}

describe("super workflow stages, artifacts and locks", () => {
  it("holds an overlapping scope until the first node settles, then starts the waiter", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("a", { scope: ["services/local-node"] }),
        nodeInput("b", { scope: ["services/local-node/super-coding"] }),
      ],
    });
    expect(planned.ok).toBe(true);
    const running = planned.graph!;
    expect(running.nodes.find((entry) => entry.id === "a")?.status).toBe("running");
    expect(running.nodes.find((entry) => entry.id === "b")?.status).toBe("queued");
    expect(running.locks?.map((lock) => lock.nodeId)).toEqual(["a"]);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-a",
      status: "completed",
      summary: "a done",
    });
    const after = fake.runs()[0];
    expect(after.nodes.find((entry) => entry.id === "b")?.status).toBe("running");
    expect(after.locks?.map((lock) => lock.nodeId)).toEqual(["b"]);
    expect(fake.woken).toHaveLength(0);
  });

  it("lets an empty-scope node start alongside a locked peer", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("a", { scope: ["client"] }),
        nodeInput("b", { scope: [] }),
      ],
    });
    expect(planned.graph?.nodes.find((entry) => entry.id === "a")?.status).toBe("running");
    expect(planned.graph?.nodes.find((entry) => entry.id === "b")?.status).toBe("running");
    expect(planned.graph?.locks?.map((lock) => lock.path)).toEqual(["client"]);
  });

  it("waits for required artifacts, then publishes them for the successor", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("design", {
          taskType: "design",
          scope: ["docs"],
          produces: [{ id: "plan-design", kind: "plan", title: "Design plan" }],
        }),
        nodeInput("build", {
          scope: ["services"],
          requires: ["design"],
          requiresArtifacts: ["plan-design"],
        }),
      ],
    });
    expect(planned.graph?.nodes.find((entry) => entry.id === "design")?.status).toBe("running");
    expect(planned.graph?.nodes.find((entry) => entry.id === "build")?.status).toBe("queued");

    const blocked = await service.start({ sessionId: SESSION, nodeId: "build" });
    expect(blocked.ok).toBe(false);
    expect(blocked.code).toBe("DEPS_PENDING");

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-design",
      status: "completed",
      summary: "design notes",
    });
    const after = fake.runs()[0];
    expect(after.artifacts?.some((item) => item.id === "plan-design")).toBe(true);
    expect(after.nodes.find((entry) => entry.id === "build")?.status).toBe("running");
  });

  it("records stages and moves them from pending to running to completed", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      stages: [
        { id: "explore", title: "Explore", nodeIds: ["look"] },
        { id: "build", title: "Build", nodeIds: ["write"] },
      ],
      nodes: [
        nodeInput("look", { taskType: "explore", stageId: "explore", scope: ["docs"] }),
        nodeInput("write", {
          stageId: "build",
          requires: ["look"],
          scope: ["services"],
        }),
      ],
    });
    const first = planned.graph!;
    expect(first.stages?.map((stage) => [stage.id, stage.status])).toEqual([
      ["explore", "running"],
      ["build", "pending"],
    ]);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-look",
      status: "completed",
      summary: "looked",
    });
    const mid = fake.runs()[0];
    expect(mid.stages?.map((stage) => [stage.id, stage.status])).toEqual([
      ["explore", "completed"],
      ["build", "running"],
    ]);
    expect(mid.artifacts?.some((item) => item.id === "artifact:look:summary")).toBe(true);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-write",
      status: "completed",
      summary: "wrote",
    });
    const done = fake.runs()[0];
    expect(done.stages?.every((stage) => stage.status === "completed")).toBe(true);
    expect(fake.woken).toEqual([
      { childSessionId: "child-write", status: "completed" },
    ]);
  });

  it("does not treat a locked peer as an advance failure", async () => {
    const stored = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "running" as const,
      rev: 2,
      nodes: [
        node("a", {
          status: "running",
          scope: ["pkg"],
          childSessionId: "child-a",
        }),
        node("b", { status: "queued", scope: ["pkg"] }),
      ],
      locks: [
        {
          path: "pkg",
          nodeId: "a",
          childSessionId: "child-a",
          acquiredAt: new Date(START).toISOString(),
        },
      ],
    };
    const fake = workspaceDeps([stored]);
    const service = createSuperService(fake.deps);
    const advanced = await service.advance(SESSION);
    expect(advanced.ok).toBe(true);
    expect(advanced.graph?.nodes.find((entry) => entry.id === "b")?.status).toBe("queued");
    expect(fake.started).toEqual([]);
  });
});
