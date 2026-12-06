import { describe, expect, it } from "vitest";
import { allocateVisibleCounts } from "../groupBudget";

describe("allocateVisibleCounts", () => {
  it("gives every group a row before one group takes a second", () => {
    expect(allocateVisibleCounts([20, 12, 6, 2])).toEqual([2, 2, 2, 2]);
  });

  it("does not invent rows for a group with fewer matches", () => {
    expect(allocateVisibleCounts([1, 30])).toEqual([1, 7]);
  });

  it("lets a single group use the whole budget", () => {
    expect(allocateVisibleCounts([50])).toEqual([8]);
  });

  it("returns nothing for an empty or zero budget", () => {
    expect(allocateVisibleCounts([], 10)).toEqual([]);
    expect(allocateVisibleCounts([3, 4], 0)).toEqual([0, 0]);
  });
});
