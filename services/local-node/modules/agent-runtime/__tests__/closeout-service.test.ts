import { afterEach, describe, expect, it } from "vitest";
import {
  buildCloseoutReport,
  factsFromToolCalls,
  normalizeCloseoutSteps,
  readCloseoutReports,
  setCloseoutToolCallReader,
} from "../closeout-service.js";

describe("normalizeCloseoutSteps", () => {
  it("keeps only startable steps and caps at the two-choice limit", () => {
    const steps = normalizeCloseoutSteps([
      { kind: "new_session", label: "修复", title: "修复编译问题", prompt: "修复它。" },
      { kind: "continue", label: "空", title: "没有提示词" },
      { kind: "navigate", label: "查看", title: "查看 MR", destination: "https://gitlab.example/mr/1" },
      { kind: "navigate", label: "坏", title: "坏目标", destination: "javascript:alert(1)" },
      { kind: "unknown", label: "X", title: "X", prompt: "X" },
      { kind: "new_session", label: "第三", title: "第三个", prompt: "第三" },
    ]);
    expect(steps).toHaveLength(2);
    expect(steps.map((step) => step.label)).toEqual(["修复", "查看"]);
    expect(steps.map((step) => step.id)).toEqual(["s1", "s2"]);
  });

  it("guarantees exactly one primary", () => {
    const none = normalizeCloseoutSteps([
      { kind: "continue", label: "继续", title: "继续", prompt: "继续" },
      { kind: "continue", label: "重跑", title: "重跑", prompt: "重跑" },
    ]);
    expect(none.map((step) => step.primary)).toEqual([true, false]);

    const many = normalizeCloseoutSteps([
      { kind: "continue", label: "一", title: "一", prompt: "一", primary: true },
      { kind: "continue", label: "二", title: "二", prompt: "二", primary: true },
    ]);
    expect(many.map((step) => step.primary)).toEqual([true, false]);
  });

  it("trims labels and drops empty destinations", () => {
    const steps = normalizeCloseoutSteps([
      { kind: "navigate", label: "  查看  ", title: " 查看结果 ", destination: "  /projects/p/sessions  " },
      { kind: "navigate", label: "空", title: "空目标", destination: "   " },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0]).toMatchObject({
      label: "查看",
      title: "查看结果",
      destination: "/projects/p/sessions",
      primary: true,
    });
  });
});

describe("factsFromToolCalls", () => {
  it("counts written files and verification outcomes", () => {
    const facts = factsFromToolCalls([
      { toolId: "file.write", status: "completed", inputRef: { path: "a.ts" }, outputRef: { path: "a.ts" } },
      { toolId: "file.edit", status: "completed", inputRef: { file_path: "b.ts" }, outputRef: { path: "b.ts" } },
      { toolId: "file.multi_edit", status: "completed", inputRef: { file_path: "c.ts" }, outputRef: { path: "c.ts" } },
      { toolId: "verification.run", status: "completed", inputRef: {}, outputRef: { exitCode: 0 } },
      { toolId: "verification.run", status: "completed", inputRef: {}, outputRef: { exitCode: 1 } },
      { toolId: "file.write", status: "failed", inputRef: { path: "ignored.ts" }, outputRef: null },
    ]);
    expect(facts).toEqual({ files: 3, verifications: { passed: 1, failed: 1 } });
  });

  it("omits empty fact groups", () => {
    expect(factsFromToolCalls([])).toEqual({});
  });
});

describe("readCloseoutReports", () => {
  const report = (runId: string, createdAt: string) => ({
    runId,
    recap: "完成",
    steps: [
      {
        id: "s1",
        kind: "continue" as const,
        label: "继续",
        title: "继续",
        prompt: "继续",
        primary: true,
      },
    ],
    createdAt,
  });

  it("reads the history map and the latest fallback once, oldest first", () => {
    const first = report("run-1", "2026-01-01T00:00:00Z");
    const second = report("run-2", "2026-01-02T00:00:00Z");
    expect(
      readCloseoutReports({
        closeouts: { "run-1": first },
        closeout: second,
      }).map((item) => item.runId),
    ).toEqual(["run-1", "run-2"]);
    expect(
      readCloseoutReports({
        closeouts: { "run-1": first, "run-2": second },
        closeout: second,
      }).map((item) => item.runId),
    ).toEqual(["run-1", "run-2"]);
  });

  it("joins a legacy recap written as separate lines", () => {
    const [legacy] = readCloseoutReports({
      closeout: {
        ...report("run-1", "2026-01-01T00:00:00Z"),
        recap: ["第一段", "第二段"],
      },
    });
    expect(legacy.recap).toBe("第一段 第二段");
  });

  it("ignores malformed history entries", () => {
    expect(
      readCloseoutReports({
        closeouts: { bad: { runId: "run-x" }, "run-1": report("run-1", "2026-01-01T00:00:00Z") },
      }).map((item) => item.runId),
    ).toEqual(["run-1"]);
    expect(readCloseoutReports(null)).toEqual([]);
  });
});

describe("buildCloseoutReport", () => {
  afterEach(() => {
    setCloseoutToolCallReader(() => []);
  });

  it("trims the recap paragraph and attaches runtime facts", () => {
    setCloseoutToolCallReader(() => [
      { toolId: "file.write", status: "completed", inputRef: { path: "a.ts" }, outputRef: { path: "a.ts" } },
    ]);
    const report = buildCloseoutReport({
      runId: "run-1",
      recap: "  已完成，验证通过。\n仍有一个遗留项。  ",
      ask: "已处理完。要继续吗？后面的说明不用展示。",
      steps: [
        { id: "s1", kind: "continue", label: "继续", title: "继续", prompt: "继续", primary: true },
      ],
    });
    expect(report.runId).toBe("run-1");
    expect(report.recap).toBe("已完成，验证通过。 仍有一个遗留项。");
    expect(report.ask).toBe("要继续吗？");
    expect(report.facts).toEqual({ files: 1 });
    expect(report.createdAt).toBeTruthy();
  });
});
