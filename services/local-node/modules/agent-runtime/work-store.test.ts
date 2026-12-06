import { describe, expect, it } from "vitest";
import { shallowDiff } from "./work-store.js";

describe("work patch diffing", () => {
  it("keeps only the fields a tool call changed", () => {
    const previous = { id: "w", status: "active", count: 0, ledger: [{ at: 1 }] };
    const next = { id: "w", status: "active", count: 1, ledger: [{ at: 1 }] };
    expect(shallowDiff(previous, next)).toEqual({ count: 1 });
  });

  it("reports a removed field as null so the fold drops it", () => {
    const previous = { id: "w", nextAction: "run tests" };
    const next = { id: "w" };
    expect(shallowDiff(previous, next)).toEqual({ nextAction: null });
  });

  it("compares whole values, so a nested change travels in full", () => {
    const previous = { ledger: [{ at: 1 }], status: "active" };
    const next = { ledger: [{ at: 1 }, { at: 2 }], status: "active" };
    expect(shallowDiff(previous, next)).toEqual({ ledger: [{ at: 1 }, { at: 2 }] });
  });
});
