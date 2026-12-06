import { describe, expect, it } from "vitest";
import { type SuperGraph, type SuperNode } from "../../../../../packages/contracts/super-coding.js";
import {
  SuperGraphConflictError,
  createSuperService,
  type SuperServiceDeps,
} from "../super-service.js";
import { superPlanArgsSchema } from "../super-tools.js";

const SESSION = "session-1";
const START = Date.UTC(2026, 9, 29, 0, 0, 0);

function workspaceDeps(initial: SuperGraph[] = []) {
  let stored = initial.map((graph) => structuredClone(graph));
  let tick = 0;
  const started: SuperNode[] = [];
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
    async wakeParent() {},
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
    runs: () => stored.map((graph) => structuredClone(graph)),
  };
}

describe("super plan script", () => {
  it("accepts a plan that only supplies a script", () => {
    expect(superPlanArgsSchema.safeParse({ script: 'task("impl")' }).success).toBe(
      true,
    );
  });

  it("admits compiled script nodes and starts the ready task", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      script: `
        workflow("Patch login")
        stage("build", { title: "Build" })
        task("impl", {
          title: "Implement the patch",
          type: "implement",
          scope: ["src/login.ts"],
          stage: "build",
        })
        join("done", { title: "Join", requires: ["impl"], stage: "build" })
      `,
    });
    expect(planned.ok).toBe(true);
    expect(planned.graph?.title).toBe("Patch login");
    expect(planned.graph?.nodes.find((node) => node.id === "impl")?.status).toBe(
      "running",
    );
    expect(planned.graph?.nodes.find((node) => node.id === "done")?.kind).toBe(
      "join",
    );
    expect(planned.graph?.nodes.find((node) => node.id === "done")?.status).toBe(
      "queued",
    );
    expect(fake.started.map((node) => node.id)).toEqual(["impl"]);
    expect(planned.graph?.stages?.some((stage) => stage.id === "build")).toBe(true);
  });

  it("returns a compile error instead of planning when the script is executable JavaScript", async () => {
    const fake = workspaceDeps();
    const service = createSuperService(fake.deps);
    const planned = await service.plan({
      sessionId: SESSION,
      script: `import fs from "fs"\ntask("impl")`,
    });
    expect(planned.ok).toBe(false);
    expect(planned.code).toBe("SCRIPT_UNSUPPORTED");
    expect(fake.runs()).toEqual([]);
  });
});
