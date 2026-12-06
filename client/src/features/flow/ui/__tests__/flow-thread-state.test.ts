





import { describe, expect, it } from "vitest";
import { FLOW_THREAD_STATUSES, type FlowThreadStatus } from "../../../../../../packages/contracts/flow";
import { t } from "../../../../shared/lib/i18n";
import type { FlowThread } from "../../data/flow-types";
import {
  flowThreadActive,
  flowThreadBucket,
  flowThreadCounts,
  flowThreadNeedsYou,
  flowThreadAutoWakeable,
  flowThreadState,
  flowMemberLoad,
  flowMemberLoads,
  type FlowThreadBucket,
  type FlowDisplayState,
} from "../../data/flow-thread-state";
import { FLOW_STATUS_LABEL } from "../flow-bits";

interface Row {
  
  active: boolean;
  
  needsYou: boolean;
  display: FlowDisplayState;
  bucket: FlowThreadBucket;
  zh: string;
  en: string;
}

const TABLE: Record<FlowThreadStatus, Row> = {
  running: { active: true, needsYou: false, display: "run", bucket: "run", zh: "进行中", en: "Running" },
  queued: { active: true, needsYou: false, display: "queued", bucket: "run", zh: "排队中", en: "Queued" },
  waiting: { active: true, needsYou: true, display: "wait", bucket: "need", zh: "等你处理", en: "Needs you" },
  blocked: { active: true, needsYou: true, display: "blocked", bucket: "need", zh: "送达失败", en: "Delivery failed" },
  paused: { active: true, needsYou: false, display: "paused", bucket: "run", zh: "已暂停", en: "Paused" },
  completed: { active: false, needsYou: false, display: "done", bucket: "done", zh: "已完成", en: "Done" },
  failed: { active: false, needsYou: false, display: "stopped", bucket: "done", zh: "失败", en: "Failed" },
  stopped: { active: false, needsYou: false, display: "stopped", bucket: "done", zh: "已停止", en: "Stopped" },
};

function thread(id: string, status: FlowThreadStatus, ownerAgentId = "a1", updatedAt = "2026-11-12T03:00:00.000Z"): FlowThread {
  return { id, channelId: "c1", projectId: "p1", ownerAgentId, rootSessionId: `s_${id}`, title: id, brief: "", status, revision: 1, createdAt: updatedAt, updatedAt };
}

describe("thread status table", () => {
  it("has a row for every contract status, and no extra rows", () => {
    expect(Object.keys(TABLE).sort()).toEqual([...FLOW_THREAD_STATUSES].sort());
  });

  it.each(FLOW_THREAD_STATUSES)("%s: load, wording and list group agree", (status) => {
    const row = TABLE[status];
    expect(flowThreadState(status)).toEqual({ active: row.active, needsYou: row.needsYou, display: row.display, bucket: row.bucket });
    expect(flowThreadActive({ status })).toBe(row.active);
    expect(flowThreadNeedsYou({ status })).toBe(row.needsYou);
    expect(flowThreadBucket({ status })).toBe(row.bucket);
    
    const key = FLOW_STATUS_LABEL[status];
    expect(t("zh", key)).toBe(row.zh);
    expect(t("en", key)).toBe(row.en);
  });

  it("does not present a queued thread as paused or a blocked thread as stopped", () => {
    expect(flowThreadState("queued").display).not.toBe(flowThreadState("paused").display);
    expect(t("zh", FLOW_STATUS_LABEL.queued)).not.toBe(t("zh", FLOW_STATUS_LABEL.paused));
    expect(flowThreadState("blocked").display).not.toBe(flowThreadState("stopped").display);
    expect(t("zh", FLOW_STATUS_LABEL.blocked)).not.toBe(t("zh", FLOW_STATUS_LABEL.stopped));
  });

  it("counts the same statuses the server counts as 在办 and 等你处理", () => {
    
    expect(FLOW_THREAD_STATUSES.filter((s) => flowThreadState(s).active)).toEqual(["blocked", "waiting", "paused", "running", "queued"]);
    expect(FLOW_THREAD_STATUSES.filter((s) => flowThreadState(s).needsYou)).toEqual(["blocked", "waiting"]);
  });

  it("puts every status in exactly one list group, so none is double-counted or hidden", () => {
    const buckets = FLOW_THREAD_STATUSES.map((s) => flowThreadState(s).bucket);
    expect(new Set(buckets)).toEqual(new Set(["need", "run", "done"]));
    for (const status of FLOW_THREAD_STATUSES) {
      const { active, needsYou } = flowThreadState(status);
      if (needsYou) expect(active).toBe(true);
    }
    
    const counts = flowThreadCounts(FLOW_THREAD_STATUSES.map((s, i) => thread(`t${i}`, s)));
    expect(counts.needsYou + counts.running + counts.ended).toBe(FLOW_THREAD_STATUSES.length);
  });

  it("treats an absent or unknown status as still live rather than ended", () => {
    expect(flowThreadState(undefined)).toMatchObject({ active: true, needsYou: false, display: "run" });
    expect(flowThreadState("vanished" as FlowThreadStatus)).toMatchObject({ active: true, display: "run" });
  });
});

describe("flowThreadCounts", () => {
  it("counts one thread per status the way the headers and stats read them", () => {
    const counts = flowThreadCounts(FLOW_THREAD_STATUSES.map((s, i) => thread(`t${i}`, s)));
    expect(counts).toEqual({
      active: 5,
      needsYou: 2,
      running: 3,
      ended: 3,
      completed: 1,
    });
  });
});

describe("flowMemberLoad", () => {
  it("counts a member's 在办 threads and ignores finished ones", () => {
    const load = flowMemberLoad(
      [thread("t1", "running"), thread("t2", "queued"), thread("t3", "completed"), thread("t4", "stopped"), thread("t5", "running", "a2")],
      "a1",
    );
    expect(load).toMatchObject({ active: 2, needsYou: 0, running: 1 });
    expect(load.focus?.id).toBe("t1");
  });

  it("names the thread waiting on the user even when an in-flight one is newer", () => {
    const load = flowMemberLoad(
      [thread("t1", "running", "a1", "2026-11-12T05:00:00.000Z"), thread("t2", "blocked", "a1", "2026-11-12T01:00:00.000Z")],
      "a1",
    );
    expect(load).toMatchObject({ active: 2, needsYou: 1 });
    expect(load.focus?.id).toBe("t2");
  });

  it("takes the newest thread inside one rank, whichever order they arrive in", () => {
    const older = thread("t1", "queued", "a1", "2026-11-12T01:00:00.000Z");
    const newer = thread("t2", "paused", "a1", "2026-11-12T06:00:00.000Z");
    expect(flowMemberLoad([older, newer], "a1").focus?.id).toBe("t2");
    expect(flowMemberLoad([newer, older], "a1").focus?.id).toBe("t2");
  });

  it("reports no focus for a member holding nothing in flight, which is what makes the row idle", () => {
    const load = flowMemberLoad([thread("t1", "failed"), thread("t2", "completed")], "a1");
    expect(load).toEqual({ active: 0, needsYou: 0, running: 0 });
    expect(load.focus).toBeUndefined();
  });

  it("splits one channel's threads so per-member loads add up to the channel's 在办", () => {
    const threads = [
      thread("t1", "running", "a1"),
      thread("t2", "waiting", "a2"),
      thread("t3", "queued", "a2"),
      thread("t4", "completed", "a1"),
      thread("t5", "blocked", "a3"),
    ];
    const loads = flowMemberLoads(threads);
    const perMember = Object.values(loads).reduce((n, load) => n + load.active, 0);
    expect(perMember).toBe(flowThreadCounts(threads).active);
    expect(loads.a1).toMatchObject({ active: 1 });
    expect(loads.a2).toMatchObject({ active: 2, needsYou: 1 });
    expect(loads.a3).toMatchObject({ active: 1, needsYou: 1 });
  });
});

describe("flowThreadAutoWakeable", () => {
  it("marks only a completed thread that still has background work", () => {
    expect(flowThreadAutoWakeable("completed", true)).toBe(true);
    expect(flowThreadAutoWakeable("completed", false)).toBe(false);
  });

  it("does not treat a live or failed thread as auto-wakeable background work", () => {
    for (const status of FLOW_THREAD_STATUSES) {
      if (status === "completed") continue;
      expect(flowThreadAutoWakeable(status, true)).toBe(false);
      expect(flowThreadAutoWakeable(status, false)).toBe(false);
    }
    expect(flowThreadAutoWakeable(undefined, true)).toBe(false);
  });
});

