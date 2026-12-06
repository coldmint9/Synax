import { describe, expect, it } from "vitest";
import type { SuperGraph, SuperNode } from "../../../../../packages/contracts/super-coding";
import {
  boardColumns,
  formatElapsed,
  nextUpLabel,
  runCanStop,
  runHasLiveNodes,
  runMatrix,
  runTitle,
  stageCounts,
} from "./superWorkflowBoardModel";

const START = Date.parse("2026-11-19T00:00:00.000Z");

const baseNode: SuperNode = {
  id: "impl",
  title: "实现补丁",
  taskType: "implement",
  objective: "实现",
  deliverable: "改动",
  acceptance: [],
  scope: [],
  status: "running",
  depth: 0,
  model: "",
  effort: "high",
  childSessionId: null,
  messages: 0,
  summary: null,
  error: null,
  createdAt: "2026-11-19T00:00:00.000Z",
  updatedAt: "2026-11-19T00:00:00.000Z",
};

function graph(overrides: Partial<SuperGraph> = {}, nodes: SuperNode[] = [baseNode]): SuperGraph {
  return {
    id: "super:s1",
    sessionId: "s1",
    rev: 1,
    phase: "running",
    maxNodes: 8,
    maxConcurrent: 5,
    nodes,
    edges: [],
    verifyNodeId: null,
    createdAt: "2026-11-19T00:00:00.000Z",
    updatedAt: "2026-11-19T00:10:00.000Z",
    ...overrides,
  };
}

describe("superWorkflowBoard helpers", () => {
  it("formats elapsed time for a live clock", () => {
    expect(formatElapsed("2026-11-19T00:00:00.000Z", START + 13_000, "zh")).toBe("13秒");
    expect(formatElapsed("2026-11-19T00:00:00.000Z", START + 63_000, "en")).toBe("1m 03s");
    expect(formatElapsed("2026-11-19T00:00:00.000Z", START + 3_720_000, "zh")).toBe("1小时2分");
  });

  it("uses the workflow title when present", () => {
    const live = graph({ id: "a", title: "parallel-fixes" });
    expect(runTitle(live)).toBe("parallel-fixes");
  });

  it("keeps a terminal run live while it still owns a child", () => {
    const windingDown = graph(
      { id: "failed", phase: "failed" },
      [{ ...baseNode, status: "running" }],
    );
    const finished = graph(
      { id: "done", phase: "done" },
      [{ ...baseNode, status: "completed" }],
    );
    expect(runHasLiveNodes(windingDown)).toBe(true);
    expect(runCanStop(windingDown)).toBe(true);
    expect(runCanStop(finished)).toBe(false);
    
    expect(runCanStop(graph({ phase: "planning" }, []))).toBe(true);
  });

  it("builds stage columns and reports the next stage", () => {
    const run = graph(
      {
        title: "gateway",
        stages: [
          { id: "build", title: "Build", nodeIds: ["impl"], status: "running" },
          { id: "verify", title: "Verify", nodeIds: ["verify"], status: "pending" },
        ],
      },
      [
        baseNode,
        {
          ...baseNode,
          id: "verify",
          title: "验证",
          taskType: "verify",
          status: "queued",
          stageId: "verify",
        },
      ],
    );
    const columns = boardColumns(run, "en");
    expect(columns.map((column) => column.id)).toEqual(["build", "verify"]);
    expect(columns[0]?.nodes.map((item) => item.node.id)).toEqual(["impl"]);
    expect(stageCounts(run.stages![0], run)).toEqual({
      done: 0,
      running: 1,
      total: 1,
    });
    expect(nextUpLabel(run)).toBe("Verify");
  });

  it("nests map items under the map node instead of as sibling columns", () => {
    const run = graph({}, [
      {
        ...baseNode,
        id: "fan",
        title: "Edit files",
        kind: "map",
        status: "running",
        mapItemIds: ["fan__item_1", "fan__item_2"],
      },
      { ...baseNode, id: "fan__item_1", title: "a.ts", mapParentId: "fan", status: "completed" },
      { ...baseNode, id: "fan__item_2", title: "b.ts", mapParentId: "fan", status: "running" },
    ]);
    const columns = boardColumns(run, "en");
    expect(columns.find((column) => column.id === "active")?.nodes).toHaveLength(1);
    expect(columns.find((column) => column.id === "active")?.nodes[0]?.items.map((item) => item.id)).toEqual([
      "fan__item_1",
      "fan__item_2",
    ]);
  });

  it("builds a rounded-square matrix from stages, expanding map items into cells", () => {
    const run = graph(
      {
        title: "gateway",
        stages: [
          { id: "build", title: "Build", nodeIds: ["fan"], status: "running" },
          { id: "verify", title: "Verify", nodeIds: ["verify"], status: "pending" },
        ],
      },
      [
        {
          ...baseNode,
          id: "fan",
          title: "Edit files",
          kind: "map",
          status: "running",
          mapItemIds: ["fan__item_1", "fan__item_2"],
        },
        { ...baseNode, id: "fan__item_1", title: "a.ts", mapParentId: "fan", status: "completed" },
        { ...baseNode, id: "fan__item_2", title: "b.ts", mapParentId: "fan", status: "running" },
        {
          ...baseNode,
          id: "verify",
          title: "验证",
          taskType: "verify",
          status: "queued",
          stageId: "verify",
        },
      ],
    );
    const rows = runMatrix(run);
    expect(rows.map((row) => row.id)).toEqual(["build", "verify"]);
    expect(rows[0]?.cells.map((cell) => cell.id)).toEqual(["fan__item_1", "fan__item_2"]);
    expect(rows[0]?.cells.map((cell) => cell.status)).toEqual(["completed", "running"]);
    expect(rows[1]?.cells).toEqual([{ id: "verify", status: "queued" }]);
  });
});
