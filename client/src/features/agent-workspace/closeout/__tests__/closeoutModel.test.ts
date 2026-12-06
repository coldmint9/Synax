import { describe, expect, it } from "vitest";
import type {
  AgentRun,
  AgentSession,
} from "../../../../adapters/transport/agentRuntime";
import type { CloseoutReport } from "../../../../../../packages/contracts/closeout";
import {
  closeoutFactsText,
  closeoutStatusLabel,
  selectCloseouts,
} from "../closeoutModel";

function makeReport(overrides: Partial<CloseoutReport> = {}): CloseoutReport {
  return {
    runId: "run-1",
    recap: "已完成迁移",
    ask: "要继续吗？",
    steps: [
      {
        id: "s1",
        kind: "new_session",
        label: "修复",
        title: "修复编译问题",
        prompt: "修复它。",
        primary: true,
      },
    ],
    facts: { files: 3, verifications: { passed: 1, failed: 0 } },
    createdAt: "2026-01-02T00:00:00Z",
    ...overrides,
  };
}

function makeSession(overrides: Partial<AgentSession> = {}): AgentSession {
  return {
    id: "sess-1",
    projectId: "project-1",
    parentSessionId: null,
    childSessionIds: [],
    nodeId: null,
    profileId: "synax",
    status: "completed",
    title: "会话同步迁移",
    prompt: "把迁移推到 master",
    contextSnapshotId: null,
    thinkingMode: "standard",
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    completedAt: "2026-01-02T00:00:00Z",
    resultSummary: null,
    blockedReason: null,
    skillIds: [],
    activeRunId: null,
    pendingResumeToken: null,
    model: null,
    sessionMetadata: { closeout: makeReport() },
    ...overrides,
  };
}

function makeRun(overrides: Partial<AgentRun> = {}): AgentRun {
  return {
    id: "run-1",
    sessionId: "sess-1",
    status: "completed",
    startedAt: "2026-01-02T00:00:00Z",
    completedAt: "2026-01-02T00:01:00Z",
    triggerMessageId: null,
    currentStep: 0,
    stopReason: null,
    model: null,
    metadata: {},
    ...overrides,
  };
}

describe("selectCloseouts", () => {
  it("returns the latest settled report as interactive", () => {
    const [selected] = selectCloseouts(makeSession(), [makeRun()]);
    expect(selected.report.runId).toBe("run-1");
    expect(selected.run?.id).toBe("run-1");
    expect(selected.interactive).toBe(true);
  });

  it("hides a report whose run has not settled", () => {
    expect(
      selectCloseouts(makeSession({ status: "running" }), [
        makeRun({ status: "running", completedAt: null }),
      ]),
    ).toEqual([]);
  });

  it("keeps a decided card as history after a newer run starts", () => {
    const decided = makeReport({
      decision: {
        stepId: "s1",
        kind: "new_session",
        label: "修复",
        title: "修复编译问题",
        at: "2026-01-02T00:02:00Z",
        targetSessionId: "sess-2",
      },
    });
    const newer = makeRun({
      id: "run-2",
      status: "running",
      startedAt: "2026-01-02T00:05:00Z",
      completedAt: null,
    });
    const [history] = selectCloseouts(
      makeSession({
        status: "running",
        sessionMetadata: { closeouts: { "run-1": decided } },
      }),
      [makeRun(), newer],
    );
    expect(history.report.decision?.targetSessionId).toBe("sess-2");
    expect(history.interactive).toBe(false);
  });

  it("reads history oldest first and ignores malformed entries", () => {
    const first = makeReport({
      runId: "run-0",
      createdAt: "2026-01-01T00:00:00Z",
    });
    const second = makeReport();
    const entries = selectCloseouts(
      makeSession({
        sessionMetadata: {
          closeouts: { "run-0": first, "run-1": second, bad: { runId: "x" } },
        },
      }),
      [
        makeRun({ id: "run-0", startedAt: "2026-01-01T00:00:00Z" }),
        makeRun(),
      ],
    );
    expect(entries.map((entry) => entry.report.runId)).toEqual([
      "run-0",
      "run-1",
    ]);
  });

  it("keeps a historical report whose run is outside the loaded window", () => {
    const [entry] = selectCloseouts(makeSession(), []);
    expect(entry.run).toBeNull();
    expect(entry.interactive).toBe(false);
  });

  it("ignores metadata that is not a closeout report", () => {
    expect(
      selectCloseouts(
        makeSession({ sessionMetadata: { closeout: { runId: "run-1" } } }),
        [makeRun()],
      ),
    ).toEqual([]);
  });

  it("still marks a failed run's report interactive", () => {
    const [entry] = selectCloseouts(makeSession({ status: "failed" }), [
      makeRun({ status: "failed" }),
    ]);
    expect(entry.run?.status).toBe("failed");
    expect(entry.interactive).toBe(true);
  });
});

describe("closeoutFactsText", () => {
  it("prints files and checks in both locales", () => {
    expect(
      closeoutFactsText({ files: 3, verifications: { passed: 2, failed: 1 } }, true),
    ).toBe("3 个文件 · 2 项验证通过 · 1 项检查未通过");
    expect(
      closeoutFactsText({ files: 3, verifications: { passed: 2, failed: 0 } }, false),
    ).toBe("3 files · 2 checks passed");
  });

  it("returns null when there is nothing to report", () => {
    expect(closeoutFactsText({}, true)).toBeNull();
    expect(closeoutFactsText({ files: 0 }, true)).toBeNull();
    expect(closeoutFactsText(undefined, true)).toBeNull();
  });
});

describe("closeoutStatusLabel", () => {
  it("maps settled states", () => {
    expect(closeoutStatusLabel(makeRun(), true)).toBe("已完成");
    expect(closeoutStatusLabel(makeRun({ status: "failed" }), true)).toBe("已中止");
    expect(closeoutStatusLabel(makeRun({ status: "interrupted" }), true)).toBe("已停止");
  });
});
