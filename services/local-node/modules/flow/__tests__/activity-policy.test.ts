import { describe, expect, it } from "vitest";
import { FLOW_ACTIVITY_TEXT_MAX, activityKind, currentActivity, projectActivity, type FlowToolCallRow } from "../activity-policy.js";

const row = (patch: Partial<FlowToolCallRow> & Pick<FlowToolCallRow, "id" | "toolId" | "category">): FlowToolCallRow => ({
  status: "completed", startedAt: `2026-11-13T10:00:0${patch.id.slice(-1)}.000Z`, ...patch,
});

describe("activity policy", () => {
  it("maps runtime categories onto coarse event kinds", () => {
    expect(activityKind(row({ id: "a1", toolId: "file.read", category: "read" }))).toBe("read");
    expect(activityKind(row({ id: "a2", toolId: "file.edit", category: "write" }))).toBe("write");
    expect(activityKind(row({ id: "a3", toolId: "bash", category: "shell" }))).toBe("exec");
    expect(activityKind(row({ id: "a4", toolId: "git.push", category: "high_risk" }))).toBe("high");
    expect(activityKind(row({ id: "a5", toolId: "mcp.docs.search", category: "mcp" }))).toBe("net");
    expect(activityKind(row({ id: "a6", toolId: "skill.load", category: "skill" }))).toBe("tool");
  });

  it("orders points by start, keeps the newest, and counts every projected call", () => {
    const rows = [
      row({ id: "c3", toolId: "bash", category: "shell", status: "running", inputRef: { command: "pnpm vitest run" } }),
      row({ id: "c1", toolId: "file.read", category: "read", inputRef: { path: "a.ts" } }),
      row({ id: "c2", toolId: "file.edit", category: "write", status: "failed", inputRef: { path: "a.ts" } }),
      row({ id: "c0", toolId: "task.update", category: "task" }),
    ];
    const { points, counts } = projectActivity(rows, 2);
    expect(points.map((p) => [p.id, p.kind, p.state, p.text])).toEqual([
      ["c2", "write", "failed", "file.edit a.ts"],
      ["c3", "exec", "running", "pnpm vitest run"],
    ]);
    expect(counts).toEqual({ all: 3, writes: 2, risky: 0, failed: 1 });
    expect(currentActivity(points)).toBe("pnpm vitest run");
  });

  it("skips skill loads so they never become live activity", () => {
    const rows = [
      row({ id: "k1", toolId: "skill.load", category: "skill", status: "running", inputRef: { skillId: "synax-builtin/code-review" } }),
      row({ id: "k2", toolId: "skill_load", category: "context", status: "running", inputRef: { skillId: "x" } }),
      row({ id: "k3", toolId: "file.read", category: "read", status: "running", inputRef: { path: "a.ts" } }),
    ];
    const { points, counts } = projectActivity(rows, 8);
    expect(points.map((p) => p.id)).toEqual(["k3"]);
    expect(counts.all).toBe(1);
    expect(currentActivity(points)).toBe("file.read a.ts");
    expect(currentActivity(projectActivity(rows.slice(0, 2), 8).points)).toBeUndefined();
  });

  it("claims no activity when nothing is in flight and nothing was recorded", () => {
    expect(projectActivity([], 8)).toEqual({ points: [], counts: { all: 0, writes: 0, risky: 0, failed: 0 } });
    expect(currentActivity(projectActivity([row({ id: "d1", toolId: "file.read", category: "read" })], 8).points)).toBeUndefined();
  });

  it("falls back to the input summary and bounds long text to one line", () => {
    const long = `echo ${"x".repeat(400)}\nnext`;
    const [point] = projectActivity([row({ id: "e1", toolId: "bash", category: "shell", inputRef: { command: long } })], 8).points;
    expect(point!.text.length).toBe(FLOW_ACTIVITY_TEXT_MAX);
    expect(point!.text).not.toContain("\n");
    const [summary] = projectActivity([row({ id: "e2", toolId: "rg", category: "read", inputSummary: "{\"query\":\"x\"}" })], 8).points;
    expect(summary!.text).toBe("rg {\"query\":\"x\"}");
  });

  it("shows the model's own title instead of the call and its arguments", () => {
    const [point] = projectActivity([
      row({
        id: "t1",
        toolId: "rg",
        category: "read",
        inputRef: { path: "src", query: "useSyncExternalStore", actionTitle: "Find the message reader" },
      }),
    ], 8).points;

    
    expect(point!.text).toBe("Find the message reader");
    expect(point!.text).not.toContain("rg ");
    expect(point!.text).not.toContain("{\"");
  });

  it("reads the title from a summary that was already truncated", () => {
    const [point] = projectActivity([
      row({
        id: "t2",
        toolId: "rg",
        category: "read",
        inputSummary: "{\"path\":\"a.ts\",\"actionTitle\":\"Find the reader\",\"query\":\"pa",
      }),
    ], 8).points;

    expect(point!.text).toBe("Find the reader");
    
    const [broken] = projectActivity([
      row({
        id: "t3",
        toolId: "rg",
        category: "read",
        inputSummary: "{\"path\":\"a.ts\",\"actionTitle\":\"Find \\\"the\\\" reader\"}",
      }),
    ], 8).points;
    expect(broken!.text).toBe("Find \"the\" reader");
    const [blank] = projectActivity([
      row({ id: "t4", toolId: "rg", category: "read", inputRef: { query: "x", actionTitle: "   " } }),
    ], 8).points;
    expect(blank!.text).toBe("rg x");
  });
});
