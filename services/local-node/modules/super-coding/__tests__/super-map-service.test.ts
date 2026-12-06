import { describe, expect, it } from "vitest";
import { type SuperGraph, type SuperNode } from "../../../../../packages/contracts/super-coding.js";
import {
  SuperGraphConflictError,
  createSuperService,
  type NewSuperNodeInput,
  type SuperServiceDeps,
} from "../super-service.js";

const SESSION = "session-1";
const START = Date.UTC(2026, 9, 29, 0, 0, 0);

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
  const started: SuperNode[] = [];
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
    async startChild({ node: target }) {
      started.push(target);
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

describe("super map, join and repeat", () => {
  it("expands a map into item nodes and completes the map after every item finishes", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("fan", {
          kind: "map",
          map: {
            items: ["src/a.ts", "src/b.ts"],
            title: "Edit {{item}}",
            scope: ["{{item}}"],
          },
        }),
        nodeInput("join", { kind: "join", requires: ["fan"] }),
      ],
    });
    expect(planned.ok).toBe(true);
    const first = planned.graph!;
    const map = first.nodes.find((node) => node.id === "fan");
    expect(map?.status).toBe("running");
    expect(map?.childSessionId).toBeNull();
    expect(map?.mapItemIds).toEqual(["fan__item_1", "fan__item_2"]);
    expect(first.nodes.find((node) => node.id === "fan__item_1")?.title).toBe(
      "Edit src/a.ts",
    );
    expect(first.nodes.find((node) => node.id === "fan__item_1")?.status).toBe("running");
    expect(first.nodes.find((node) => node.id === "fan__item_2")?.status).toBe("running");
    expect(first.nodes.find((node) => node.id === "join")?.status).toBe("queued");
    expect(fake.started.map((node) => node.id)).toEqual([
      "fan__item_1",
      "fan__item_2",
    ]);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-fan__item_1",
      status: "completed",
      summary: "edited a",
    });
    expect(fake.runs()[0].nodes.find((node) => node.id === "fan")?.status).toBe(
      "running",
    );
    expect(fake.runs()[0].nodes.find((node) => node.id === "join")?.status).toBe(
      "queued",
    );

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-fan__item_2",
      status: "completed",
      summary: "edited b",
    });
    const done = fake.runs()[0];
    expect(done.nodes.find((node) => node.id === "fan")?.status).toBe("completed");
    expect(done.nodes.find((node) => node.id === "join")?.status).toBe("completed");
    
    expect(fake.woken).toEqual([
      { childSessionId: "child-fan__item_2", status: "completed" },
    ]);
  });

  it("fails the map when a mapped item fails", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("fan", {
          kind: "map",
          map: { items: ["one", "two"], scope: ["{{item}}"] },
        }),
      ],
    });
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-fan__item_1",
      status: "failed",
      summary: "boom",
    });
    const graph = fake.runs()[0];
    expect(graph.phase).toBe("failed");
    expect(graph.nodes.find((node) => node.id === "fan")?.status).toBe("failed");
  });

  it("requeues a node until the acceptance artifact appears or the round cap is hit", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("try", {
          scope: ["src"],
          repeat: { maxRounds: 3, untilArtifact: "accept-try" },
        }),
      ],
    });
    expect(fake.started).toHaveLength(1);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-try",
      status: "completed",
      summary: "not yet",
    });
    expect(fake.runs()[0].nodes.find((node) => node.id === "try")?.status).toBe(
      "running",
    );
    expect(fake.runs()[0].nodes.find((node) => node.id === "try")?.repeatRound).toBe(
      2,
    );
    expect(fake.started).toHaveLength(2);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-try",
      status: "completed",
      summary: "still not",
    });
    expect(fake.started).toHaveLength(3);
    expect(fake.runs()[0].nodes.find((node) => node.id === "try")?.repeatRound).toBe(
      3,
    );

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-try",
      status: "completed",
      summary: "gave up",
    });
    const last = fake.runs()[0].nodes.find((node) => node.id === "try");
    expect(last?.status).toBe("completed");
    expect(last?.repeatRound).toBe(3);
    expect(fake.started).toHaveLength(3);
  });
});
