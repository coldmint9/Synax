import { describe, expect, it } from "vitest";
import {
  clampWaitDeadlineSec,
  clampWaitTickSec,
  decideWaitTick,
  threadWaitKey,
  THREAD_WAIT_DEADLINE_SEC_DEFAULT,
  THREAD_WAIT_DEADLINE_SEC_MAX,
  THREAD_WAIT_TICK_SEC_MAX,
  THREAD_WAIT_TICK_SEC_MIN,
  waitEvidenceKey,
  waitTimerText,
  type FlowThreadWait,
} from "../thread-wait-policy.js";

const T0 = Date.parse("2026-11-27T05:00:00.000Z");

const wait = (patch: Partial<FlowThreadWait> = {}): FlowThreadWait => ({
  key: "abc123abc123",
  threadIds: ["t1"],
  until: "2026-11-27T06:00:00.000Z",
  ...patch,
});

describe("thread wait policy", () => {
  it("clamps a tick to at most one hour and a deadline across hours but not beyond a week", () => {
    expect(clampWaitTickSec(10)).toBe(THREAD_WAIT_TICK_SEC_MIN);
    expect(clampWaitTickSec(7200)).toBe(THREAD_WAIT_TICK_SEC_MAX);
    expect(clampWaitTickSec(Number.NaN)).toBe(600);
    expect(clampWaitDeadlineSec(10)).toBe(THREAD_WAIT_TICK_SEC_MIN);
    expect(clampWaitDeadlineSec(30 * 24 * 3600)).toBe(THREAD_WAIT_DEADLINE_SEC_MAX);
    expect(clampWaitDeadlineSec(Number.NaN)).toBe(THREAD_WAIT_DEADLINE_SEC_DEFAULT);
  });

  it("keys a wait by the watched threads, not by the run that registered it", () => {
    expect(threadWaitKey(["t2", "t1"])).toBe(threadWaitKey(["t1", "t2"]));
    expect(threadWaitKey(["t1"])).not.toBe(threadWaitKey(["t2"]));
  });

  it("changes the evidence key when results or checks change, and holds when they do not", () => {
    const base = {
      threadId: "t1",
      status: "running",
      updatedAt: "2026-11-27T05:00:00.000Z",
      latest: {
        runId: "r1",
        outcome: "unknown",
        at: "2026-11-27T05:00:00.000Z",
        checks: [{ id: "ci", status: "failed" }],
      },
    };
    const same = waitEvidenceKey([base]);
    expect(waitEvidenceKey([{ ...base }])).toBe(same);
    expect(waitEvidenceKey([{ ...base, latest: { ...base.latest, checks: [{ id: "ci", status: "passed" }] } }])).not.toBe(same);
    expect(waitEvidenceKey([{ ...base, latest: { ...base.latest, runId: "r2", outcome: "done" } }])).not.toBe(same);
  });

  it("keeps a one-shot wait silent until it is due, then expires it", () => {
    const oneShot = wait({ evidenceKey: "e1" });
    expect(decideWaitTick({ wait: oneShot, nowMs: T0, evidenceKey: "e1" })).toEqual({ action: "hold" });
    expect(decideWaitTick({ wait: oneShot, nowMs: Date.parse(oneShot.until), evidenceKey: "e1" })).toEqual({ action: "final-wake" });
  });

  it("wakes immediately when results or checks change, even before the next tick", () => {
    expect(decideWaitTick({
      wait: wait({ evidenceKey: "e1", predicate: "测绿", deadlineAt: "2026-11-28T05:00:00.000Z" }),
      nowMs: T0,
      evidenceKey: "e2",
    })).toEqual({ action: "event-wake" });
  });

  it("re-arms a predicate-bound wait until the deadline, then does a final wake", () => {
    const periodic = wait({
      predicate: "测绿为止",
      deadlineAt: "2026-11-27T10:00:00.000Z",
      intervalSec: 3600,
      evidenceKey: "e1",
    });
    const due = decideWaitTick({ wait: periodic, nowMs: Date.parse(periodic.until), evidenceKey: "e1" });
    expect(due).toEqual({ action: "heartbeat-wake", rearmUntil: "2026-11-27T07:00:00.000Z" });
    const lastHour = decideWaitTick({
      wait: { ...periodic, until: "2026-11-27T09:30:00.000Z" },
      nowMs: Date.parse("2026-11-27T09:30:00.000Z"),
      evidenceKey: "e1",
    });
    expect(lastHour).toEqual({ action: "heartbeat-wake", rearmUntil: "2026-11-27T10:00:00.000Z" });
    expect(decideWaitTick({
      wait: { ...periodic, until: "2026-11-27T10:00:00.000Z" },
      nowMs: Date.parse("2026-11-27T10:00:00.000Z"),
      evidenceKey: "e1",
    })).toEqual({ action: "final-wake" });
  });

  it("does not treat a missing evidence key as a change, so legacy one-shot waits stay one-shot", () => {
    expect(decideWaitTick({
      wait: wait({ until: "2026-11-27T08:00:00.000Z" }),
      nowMs: T0,
      evidenceKey: "now",
    })).toEqual({ action: "hold" });
  });

  it("writes a quiet inspection prompt for a heartbeat and keeps the one-shot text for a plain expiry", () => {
    expect(waitTimerText(wait(), "final")).toBe("等待到期：事项 t1 还没有新结果。");
    expect(waitTimerText(wait({ predicate: "测绿", deadlineAt: "2026-11-28T00:00:00.000Z" }), "heartbeat")).toContain("没有新证据不要对用户说话");
    expect(waitTimerText(wait({ predicate: "测绿" }), "event")).toContain("有新结果或检查变化");
    expect(waitTimerText(wait({ predicate: "测绿" }), "event")).toContain("不得放宽判定");
  });
});
