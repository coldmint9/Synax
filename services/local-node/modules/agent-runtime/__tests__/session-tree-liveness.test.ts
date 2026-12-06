import { describe, expect, it } from "vitest";
import { hasLiveDescendantSessions } from "../session-tree-liveness.js";

const root = (status: string, activeRunId: string | null = null) => ({
  id: "root",
  status,
  activeRunId,
});
const child = (
  id: string,
  status: string,
  activeRunId: string | null = null,
) => ({ id, status, activeRunId });

describe("hasLiveDescendantSessions", () => {
  it("is false for a lone session", () => {
    expect(hasLiveDescendantSessions([root("running")], "root")).toBe(false);
  });

  it("is false once every descendant settled", () => {
    expect(
      hasLiveDescendantSessions(
        [
          root("completed"),
          child("a", "completed"),
          child("b", "failed"),
          child("c", "archived"),
        ],
        "root",
      ),
    ).toBe(false);
  });

  it.each([
    "queued",
    "running",
    "waiting_input",
    "waiting_permission",
    "paused",
  ])("is true while a descendant is %s", (status) => {
    expect(
      hasLiveDescendantSessions(
        [root("completed"), child("a", status)],
        "root",
      ),
    ).toBe(true);
  });

  it("counts an unclosed run even under a settled status", () => {
    expect(
      hasLiveDescendantSessions(
        [root("completed"), child("a", "completed", "run-1")],
        "root",
      ),
    ).toBe(true);
  });

  it("counts a live grandchild in a flattened tree", () => {
    expect(
      hasLiveDescendantSessions(
        [root("completed"), child("a", "completed"), child("b", "running")],
        "root",
      ),
    ).toBe(true);
  });
});
