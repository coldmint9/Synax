import { describe, expect, it } from "vitest";
import {
  buildTopology,
  connectionMaxX,
  laneColor,
  laneX,
  GRAPH_STROKE_WIDTH,
  LANE_PAD,
  LANE_PALETTE,
  RAIL_TEXT_GAP,
  railWidthFor,
} from "./GitHistoryTree";
import type { GitCommitSummary } from "../../adapters/transport/project";

const commit = (id: string, parents: string[] = []): GitCommitSummary => ({
  id,
  parents,
  subject: id,
  author: "tester",
  authoredAt: "2026-09-26T00:00:00Z",
  refs: [],
  rebase: false,
});

describe("Git history topology", () => {
  it("keeps pending parent lanes unchanged when another page is appended", () => {
    const first = [commit("merge", ["left", "right"]), commit("left", ["base"])];
    const partial = buildTopology(first);
    const complete = buildTopology([...first, commit("right", ["base"]), commit("base")]);
    expect(complete.slice(0, first.length)).toEqual(partial);
    expect(partial[1].connections).toContainEqual({ from: 1, to: 1, merge: false });
  });
  it("keeps a merge to two parents without growing stale lanes", () => {
    const commits = [
      commit("merge", ["left", "right"]),
      commit("left", ["base"]),
      commit("right", ["base"]),
      commit("base"),
    ];
    const rows = buildTopology(commits);

    expect(rows[0].connections).toEqual([
      { from: 0, to: 0, merge: true },
      { from: 0, to: 1, merge: true },
    ]);
    expect(Math.max(...rows.map((row) => row.nodeLane))).toBe(1);
    const width = railWidthFor(rows);
    expect(width).toBeGreaterThan(
      connectionMaxX(0, 1) + GRAPH_STROKE_WIDTH / 2,
    );
    expect(width).toBe(
      Math.ceil(laneX(1) + 5 + GRAPH_STROKE_WIDTH / 2 + RAIL_TEXT_GAP),
    );
  });
  it("hugs a single spine instead of reserving unused lanes", () => {
    const rows = buildTopology([commit("only")]);
    const one = railWidthFor(rows);
    const many = buildTopology(
      Array.from({ length: 4 }, (_, index) =>
        commit(`c${index}`, index === 3 ? [] : [`c${index + 1}`, `side-${index}`]),
      ),
    );
    expect(one).toBeLessThan(railWidthFor(many));
    expect(one).toBe(
      Math.ceil(LANE_PAD + 5 + GRAPH_STROKE_WIDTH / 2 + RAIL_TEXT_GAP),
    );
  });
  it("assigns a distinct vivid color to each lane and grows the rail with lanes", () => {
    const colors = LANE_PALETTE.map((_, index) => laneColor(index));
    expect(new Set(colors).size).toBe(LANE_PALETTE.length);
    expect(colors.every((color) => /^#[0-9A-Fa-f]{6}$/.test(color))).toBe(true);
    expect(laneColor(LANE_PALETTE.length)).toBe(laneColor(0));
    const many = Array.from({ length: 12 }, (_, index) =>
      commit(`c${index}`, index === 11 ? [] : [`c${index + 1}`, `side-${index}`]),
    );
    const rows = buildTopology(many);
    const maxLane = Math.max(
      ...rows.flatMap((row) => [
        row.nodeLane,
        ...row.connections.flatMap((edge) => [edge.from, edge.to]),
      ]),
    );
    expect(maxLane).toBeGreaterThan(9);
    const width = railWidthFor(rows);
    expect(width).toBeGreaterThan(
      connectionMaxX(0, 9) + GRAPH_STROKE_WIDTH / 2,
    );
    expect(width).toBe(
      Math.ceil(connectionMaxX(0, 9) + GRAPH_STROKE_WIDTH / 2 + RAIL_TEXT_GAP),
    );
  });
});
