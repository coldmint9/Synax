import { describe, expect, it } from "vitest";
import { type SuperGraph, type SuperNode } from "../../../../../packages/contracts/super-coding.js";
import {
  SuperGraphConflictError,
  createSuperService,
  type NewSuperNodeInput,
  type SuperServiceDeps,
} from "../super-service.js";
import { superPlanArgsSchema } from "../super-tools.js";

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

describe("super resume and templates", () => {
  it("accepts a plan that only names a saved template", () => {
    expect(superPlanArgsSchema.safeParse({}).success).toBe(false);
    expect(superPlanArgsSchema.safeParse({ fromTemplate: "patch-login" }).success).toBe(
      true,
    );
  });

  it("resumes an identical node in a later run without starting a new child", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const first = await service.plan({
      sessionId: SESSION,
      nodes: [nodeInput("impl", { scope: ["src/login.ts"] })],
    });
    expect(first.ok).toBe(true);
    expect(fake.started.map((node) => node.id)).toEqual(["impl"]);

    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-impl",
      status: "completed",
      summary: "login patched",
    });
    expect(fake.runs()[0].resumeCache?.some((entry) => entry.nodeId === "impl")).toBe(
      true,
    );

    const replayed = await service.plan({
      sessionId: SESSION,
      newRun: true,
      title: "Replay",
      nodes: [nodeInput("impl", { scope: ["src/login.ts"] })],
    });
    expect(replayed.ok).toBe(true);
    const node = replayed.graph?.nodes.find((item) => item.id === "impl");
    expect(node?.status).toBe("completed");
    expect(node?.summary).toBe("login patched");
    expect(node?.childSessionId).toBeNull();
    expect(fake.started.map((node) => node.id)).toEqual(["impl"]);
    expect(fake.runs()).toHaveLength(2);
  });

  it("delivers the run when its verification is resumed from an earlier one", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    await service.plan({ sessionId: SESSION, nodes: [nodeInput("impl")] });
    await service.advance(SESSION);
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-impl",
      status: "completed",
      summary: "login patched",
    });
    await service.close({ sessionId: SESSION });
    await service.advance(SESSION);
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-verify",
      status: "completed",
      summary: "verified",
    });
    expect(fake.runs()[0].phase).toBe("done");

    
    
    
    
    await service.plan({
      sessionId: SESSION,
      newRun: true,
      title: "Replay",
      nodes: [nodeInput("impl-two")],
    });
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-impl-two",
      status: "completed",
      summary: "patched again",
    });
    const closed = await service.close({ sessionId: SESSION });

    const verify = closed.graph?.nodes.find((entry) => entry.id === "verify");
    expect(verify).toMatchObject({
      status: "completed",
      childSessionId: null,
      summary: "verified",
    });
    expect(closed.graph?.phase).toBe("done");
    expect(
      fake.started.filter((node) => node.taskType === "verify"),
    ).toHaveLength(1);
  });

  it("saves a template and admits its nodes on a later plan", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      nodes: [
        nodeInput("impl", { scope: ["src/a.ts"] }),
        nodeInput("review", { taskType: "review", requires: ["impl"] }),
      ],
    });
    expect(planned.ok).toBe(true);
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-impl",
      status: "completed",
      summary: "done",
    });
    await service.onChildSettled({
      parentSessionId: SESSION,
      childSessionId: "child-review",
      status: "completed",
      summary: "looks good",
    });
    const closed = await service.close({
      sessionId: SESSION,
      saveAs: "Patch login",
    });
    expect(closed.ok).toBe(true);
    const template = closed.graph?.savedTemplates?.find(
      (entry) => entry.id === "patch-login",
    );
    expect(template?.nodes.map((node) => node.id)).toEqual(["impl", "review"]);
    expect(template?.nodes.some((node) => node.id === closed.graph?.verifyNodeId)).toBe(
      false,
    );

    const replayed = await service.plan({
      sessionId: SESSION,
      newRun: true,
      fromTemplate: "Patch login",
    });
    expect(replayed.ok).toBe(true);
    expect(replayed.graph?.title).toBe("Patch login");
    expect(
      replayed.graph?.nodes
        .filter((node) => node.id !== replayed.graph?.verifyNodeId)
        .map((node) => node.id)
        .sort(),
    ).toEqual(["impl", "review"]);
    
    expect(
      replayed.graph?.nodes.find((node) => node.id === "impl")?.status,
    ).toBe("completed");
    expect(
      replayed.graph?.nodes.find((node) => node.id === "review")?.status,
    ).toBe("completed");
    expect(fake.started.filter((node) => node.id === "impl")).toHaveLength(1);
    expect(fake.started.filter((node) => node.id === "review")).toHaveLength(1);
  });
});
