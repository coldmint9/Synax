import { describe, expect, it } from "vitest";
import { FLOW_THREAD_STATUSES } from "../../../../../packages/contracts/flow.js";
import {
  countRunSlots,
  FlowRunGate,
  occupiesRunSlot,
  resolveRunCeiling,
  type FlowRunSlot,
} from "../run-gate-policy.js";
import { deriveThreadStatus, isSettledThreadStatus, type FlowSessionState, type FlowThreadStatusInput } from "../thread-status-policy.js";

const base: FlowThreadStatusInput = { blocked: false, session: "completed", inflight: false, hasPending: false, gateFull: false };
const at = (patch: Partial<FlowThreadStatusInput>) => deriveThreadStatus({ ...base, ...patch });

describe("deriveThreadStatus (design §4.1)", () => {
  it.each<[FlowSessionState, string]>([
    ["failed", "failed"],
    ["waiting_permission", "waiting"],
    ["waiting_input", "waiting"],
    ["paused", "paused"],
    ["cancelled", "stopped"],
    ["interrupted", "stopped"],
    ["queued", "running"],
    ["running", "running"],
    ["stopping", "running"],
    ["completed", "completed"],
    ["idle", "completed"],
    [null, "completed"],
  ])("session %s → %s", (session, expected) => {
    expect(at({ session })).toBe(expected);
  });

  it("blocked wins over every session state", () => {
    for (const session of ["failed", "waiting_input", "paused", "running", "completed", null] as FlowSessionState[])
      expect(at({ blocked: true, session, inflight: true, hasPending: true, gateFull: true })).toBe("blocked");
  });

  it("orders failed > waiting > paused > stopped > running > queued > completed", () => {
    
    expect(at({ session: "failed", hasPending: true, gateFull: true })).toBe("failed");
    expect(at({ session: "waiting_input", hasPending: true, gateFull: true })).toBe("waiting");
    expect(at({ session: "paused", hasPending: true, gateFull: true })).toBe("paused");
    expect(at({ session: "interrupted", hasPending: true, gateFull: true })).toBe("stopped");
    expect(at({ session: "running", hasPending: true, gateFull: true })).toBe("running");
  });

  it("is queued only with pending mail behind a full gate", () => {
    expect(at({ session: "completed", hasPending: true, gateFull: true })).toBe("queued");
    expect(at({ session: "idle", hasPending: true, gateFull: true })).toBe("queued");
    expect(at({ session: "completed", hasPending: false, gateFull: true })).toBe("completed");
  });

  it("is completed only when the mailbox is empty; deliverable mail shows running", () => {
    expect(at({ session: "completed", hasPending: true, gateFull: false })).toBe("running");
    expect(at({ session: "completed", hasPending: false, gateFull: false })).toBe("completed");
  });

  it("counts an inflight batch as running", () => {
    expect(at({ session: "completed", inflight: true })).toBe("running");
    expect(at({ session: "completed", inflight: true, hasPending: true, gateFull: true })).toBe("running");
  });

  it("only returns contract statuses", () => {
    const sessions: FlowSessionState[] = ["stopping", "queued", "running", "waiting_permission", "waiting_input", "paused", "completed", "failed", "cancelled", "interrupted", "idle", null];
    for (const session of sessions)
      for (const blocked of [false, true])
        for (const inflight of [false, true])
          for (const hasPending of [false, true])
            for (const gateFull of [false, true])
              expect(FLOW_THREAD_STATUSES).toContain(deriveThreadStatus({ blocked, session, inflight, hasPending, gateFull }));
  });

  it("knows which statuses settle a card", () => {
    expect(FLOW_THREAD_STATUSES.filter(isSettledThreadStatus)).toEqual(["failed", "stopped", "completed"]);
  });
});

describe("run gate (design §8)", () => {
  it("counts queued/running/stopping only", () => {
    expect(["queued", "running", "stopping"].every((s) => occupiesRunSlot(s as FlowSessionState))).toBe(true);
    expect(["idle", "completed", "waiting_input", "waiting_permission", "paused", "failed", null].some((s) => occupiesRunSlot(s as FlowSessionState))).toBe(false);
    expect(countRunSlots(["running", "idle", "queued", "stopping", "waiting_input", null])).toBe(3);
  });

  it("recounts on every check instead of keeping a counter", async () => {
    let slots: FlowRunSlot[] = [
      { channelId: "ch1", state: "running" },
      { channelId: "ch1", state: "running" },
    ];
    const gate = new FlowRunGate(async () => slots, { limitFor: async () => 2 });
    expect(await gate.state("ch1")).toEqual({ active: 2, limit: 2, full: true });
    slots = [
      { channelId: "ch1", state: "running" },
      { channelId: "ch1", state: "completed" },
    ];
    expect(await gate.state("ch1")).toEqual({ active: 1, limit: 2, full: false });
  });

  it("counts per group, so one busy group does not queue another", async () => {
    const slots: FlowRunSlot[] = [
      { channelId: "ch1", state: "running" },
      { channelId: "ch1", state: "queued" },
      { channelId: "ch2", state: "running" },
    ];
    const gate = new FlowRunGate(async () => slots, { limitFor: async () => 2 });
    
    expect(await gate.state("ch1")).toMatchObject({ active: 2, limit: 2, full: true });
    expect(await gate.state("ch2")).toMatchObject({ active: 1, limit: 2, full: false });
  });

  it("keeps the machine ceiling optional", async () => {
    const slots: FlowRunSlot[] = [
      { channelId: "ch1", state: "running" },
      { channelId: "ch2", state: "running" },
    ];
    const capped = new FlowRunGate(async () => slots, { limitFor: async () => 4, ceiling: 2 });
    expect(await capped.state("ch1")).toEqual({ active: 1, limit: 4, full: true, ceiling: 2 });
    const open = new FlowRunGate(async () => slots, { limitFor: async () => 4, ceiling: null });
    expect(await open.state("ch1")).toEqual({ active: 1, limit: 4, full: false });
  });

  it("re-reads a group's limit when the setting changes", async () => {
    let limit = 1;
    let now = 0;
    const slots: FlowRunSlot[] = [{ channelId: "ch1", state: "running" }];
    const gate = new FlowRunGate(async () => slots, { limitFor: async () => limit, now: () => now });
    expect((await gate.state("ch1")).full).toBe(true);
    limit = 2;
    
    expect((await gate.state("ch1")).full).toBe(true);
    now = 10_000;
    expect((await gate.state("ch1")).full).toBe(false);
  });

  it("treats the env as an optional machine ceiling", () => {
    expect(resolveRunCeiling(undefined, {})).toBeNull();
    expect(resolveRunCeiling(2, {})).toBe(2);
    expect(resolveRunCeiling(undefined, { SYNAX_FLOW_MAX_RUNS: "6" })).toBe(6);
    expect(resolveRunCeiling(0, {})).toBeNull();
    expect(resolveRunCeiling(undefined, { SYNAX_FLOW_MAX_RUNS: "nope" })).toBeNull();
  });
});
