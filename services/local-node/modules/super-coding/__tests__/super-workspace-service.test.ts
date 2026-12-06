import { describe, expect, it } from "vitest";
import {
  createEmptySuperGraph,
  focusSuperRun,
  type SuperGraph,
  type SuperNode,
} from "../../../../../packages/contracts/super-coding.js";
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
    scope: ["services/local-node"],
    ...overrides,
  };
}

function workspaceDeps(initial: SuperGraph[] = []) {
  let stored = initial.map((graph) => structuredClone(graph));
  let tick = 0;
  const started: Array<{ node: SuperNode; brief: string }> = [];
  const stopped: string[] = [];
  const woken: Array<{ childSessionId: string; status: string }> = [];
  const deps: SuperServiceDeps = {
    async readGraph() {
      const focus = focusSuperRun({
        sessionId: SESSION,
        rev: 0,
        runs: stored,
        updatedAt: "",
      });
      return focus ? structuredClone(focus) : null;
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
    async clearRun(_sessionId, runId) {
      stored = stored.filter((run) => run.id !== runId);
    },
    publish() {},
    async startChild({ node: target, brief }) {
      started.push({ node: target, brief });
      return { childSessionId: `child-${target.id}` };
    },
    async deliverToChild() {
      return "queued";
    },
    async stopChild(childSessionId) {
      stopped.push(childSessionId);
    },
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
    stopped,
    woken,
    runs: () => stored.map((graph) => structuredClone(graph)),
  };
}

describe("multi-run workspace", () => {
  it("still refuses to add nodes to a finished run unless newRun is set", async () => {
    const done = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "done" as const,
      nodes: [node("a", { status: "completed" })],
      rev: 3,
    };
    const fake = workspaceDeps([done]);
    const service = createSuperService(fake.deps);
    const refused = await service.plan({
      sessionId: SESSION,
      nodes: [nodeInput("b")],
    });
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe("GRAPH_TERMINAL");
    expect(fake.runs()).toHaveLength(1);
  });

  it("starts a second run with newRun after the first has finished", async () => {
    const done = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "done" as const,
      title: "First",
      nodes: [node("a", { status: "completed" })],
      rev: 3,
    };
    const fake = workspaceDeps([done]);
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      newRun: true,
      title: "Second",
      nodes: [nodeInput("b")],
    });
    expect(planned.ok).toBe(true);
    const runs = await service.listRuns(SESSION);
    expect(runs.map((run) => run.id)).toEqual([
      "super:session-1",
      "super:session-1:2",
    ]);
    expect(runs[0]?.phase).toBe("done");
    expect(runs[1]?.title).toBe("Second");
    expect(runs[1]?.nodes.some((item) => item.id === "b")).toBe(true);
    expect(fake.started.map((entry) => entry.node.id)).toEqual(["b"]);
  });

  it("starts a parallel run while the first is still running", async () => {
    const running = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "running" as const,
      nodes: [node("a", { status: "running", childSessionId: "child-a" })],
      rev: 2,
    };
    const fake = workspaceDeps([running]);
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      newRun: true,
      title: "Docs",
      nodes: [nodeInput("docs", { taskType: "docs" })],
    });
    expect(planned.ok).toBe(true);
    const runs = await service.listRuns(SESSION);
    expect(runs).toHaveLength(2);
    expect(runs[0]?.nodes[0]?.status).toBe("running");
    expect(runs[1]?.id).toBe("super:session-1:2");
    expect(fake.started.map((entry) => entry.node.id)).toEqual(["docs"]);
  });

  it("settles a child and advances only the run that owns it", async () => {
    const first = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "running" as const,
      nodes: [node("a", { status: "running", childSessionId: "child-a" })],
      edges: [],
      rev: 2,
    };
    const second = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
        id: "super:session-1:2",
        title: "Review",
      }),
      phase: "running" as const,
      nodes: [
        node("review", {
          status: "running",
          childSessionId: "child-review",
          taskType: "review",
        }),
        node("next", { status: "queued", taskType: "implement" }),
      ],
      edges: [
        {
          id: "dep:review->next",
          from: "review",
          to: "next",
          kind: "dependency" as const,
          count: 1,
        },
      ],
      rev: 2,
    };
    const fake = workspaceDeps([first, second]);
    const service = createSuperService(fake.deps);
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-review",
      status: "completed",
      summary: "Looks good.",
    });
    const runs = await service.listRuns(SESSION);
    const left = runs.find((run) => run.id === first.id);
    const right = runs.find((run) => run.id === second.id);
    expect(left?.nodes[0]?.status).toBe("running");
    expect(right?.nodes.find((item) => item.id === "review")?.status).toBe(
      "completed",
    );
    expect(fake.started.map((entry) => entry.node.id)).toEqual(["next"]);
    expect(fake.woken).toHaveLength(0);
  });

  it("clears one run and leaves the other in place", async () => {
    const first = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
      }),
      phase: "done" as const,
      nodes: [node("a", { status: "completed" })],
      rev: 2,
    };
    const second = {
      ...createEmptySuperGraph({
        sessionId: SESSION,
        now: new Date(START).toISOString(),
        id: "super:session-1:2",
      }),
      phase: "running" as const,
      nodes: [node("b", { status: "running", childSessionId: "child-b" })],
      rev: 1,
    };
    const fake = workspaceDeps([first, second]);
    const service = createSuperService(fake.deps);
    const cleared = await service.clear({
      sessionId: SESSION,
      runId: first.id,
    });
    expect(cleared.ok).toBe(true);
    const runs = await service.listRuns(SESSION);
    expect(runs.map((run) => run.id)).toEqual(["super:session-1:2"]);
    expect(fake.stopped).toEqual([]);
  });
});
