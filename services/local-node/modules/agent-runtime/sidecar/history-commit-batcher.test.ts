import { describe, expect, it, vi } from "vitest";
import {
  canDeferCommit,
  HistoryCommitBatcher,
  mustCommitSynchronously,
  type HistoryEntity,
} from "./history-commit-batcher.js";

const step: HistoryEntity = { kind: "runtime.step", value: { id: "st_1" } };
const event: HistoryEntity = { kind: "runtime.event", value: { id: "ev_1" } };
const userMessage: HistoryEntity = { kind: "runtime.message", value: { role: "user" } };
const assistantMessage: HistoryEntity = { kind: "runtime.message", value: { role: "assistant" } };
const toolCall: HistoryEntity = { kind: "runtime.tool_call", value: { id: "tc_1" } };
const runningRun: HistoryEntity = { kind: "runtime.run", value: { id: "run_1", status: "running" } };
const doneRun: HistoryEntity = { kind: "runtime.run", value: { id: "run_1", status: "completed" } };


function manualClock() {
  let sequence = 0;
  const timers = new Map<number, () => void>();
  return {
    schedule: {
      setTimeout: (handler: () => void) => {
        const id = ++sequence;
        timers.set(id, handler);
        return id;
      },
      clearTimeout: (handle: unknown) => {
        timers.delete(handle as number);
      },
    },
    armed: () => timers.size,
    tick: () => {
      const due = [...timers.values()];
      timers.clear();
      for (const handler of due) handler();
    },
  };
}

const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("history commit batching", () => {
  it("merges a burst inside one window into a single command", async () => {
    const clock = manualClock();
    const calls: HistoryEntity[][] = [];
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects) => {
        calls.push(objects);
      },
      { schedule: clock.schedule },
    );

    void batcher.enqueue("s", [step]);
    void batcher.enqueue("s", [event]);
    expect(calls).toHaveLength(0);

    clock.tick();
    await settle();

    expect(calls).toHaveLength(1);
    expect(calls[0].map((entity) => entity.kind)).toEqual(["runtime.step", "runtime.event"]);
    expect(batcher.stats()).toEqual({ commits: 1, objects: 2 });
  });

  it("settles the caller only once the merged command is durable", async () => {
    const clock = manualClock();
    const batcher = new HistoryCommitBatcher(async () => {}, { schedule: clock.schedule });

    let settled = false;
    const queued = batcher.enqueue("s", [step]).then(() => {
      settled = true;
    });
    expect(settled).toBe(false);

    clock.tick();
    await queued;
    expect(settled).toBe(true);
  });

  it("flush publishes the window before a reader looks", async () => {
    const clock = manualClock();
    const calls: HistoryEntity[][] = [];
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects) => {
        calls.push(objects);
      },
      { schedule: clock.schedule },
    );

    const queued = batcher.enqueue("s", [step]);
    expect(calls).toHaveLength(0);

    await batcher.flush("s");
    await queued;

    expect(calls).toHaveLength(1);
    expect(batcher.pendingObjects("s")).toBe(0);
    expect(clock.armed()).toBe(0);
  });

  it("publishes immediately when one append already fills a frame", async () => {
    const clock = manualClock();
    const calls: HistoryEntity[][] = [];
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects) => {
        calls.push(objects);
      },
      { schedule: clock.schedule, maxObjects: 2 },
    );

    void batcher.enqueue("s", [step, toolCall]);
    await settle();

    expect(calls).toHaveLength(1);
    expect(calls[0]).toHaveLength(2);
    expect(clock.armed()).toBe(0);
  });

  it("caps a merged command at the object budget", async () => {
    const clock = manualClock();
    const calls: HistoryEntity[][] = [];
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects) => {
        calls.push(objects);
      },
      { schedule: clock.schedule, maxObjects: 2 },
    );

    void batcher.enqueue("s", [step]);
    void batcher.enqueue("s", [toolCall]);
    void batcher.enqueue("s", [event]);
    clock.tick();
    await settle();

    expect(calls.map((batch) => batch.length)).toEqual([2, 1]);
    expect(batcher.stats()).toEqual({ commits: 2, objects: 3 });
  });

  it("never merges a deferred append into a synchronous one", async () => {
    const clock = manualClock();
    const calls: Array<{ ifAbsent: boolean; objects: HistoryEntity[] }> = [];
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects, ifAbsent) => {
        calls.push({ ifAbsent, objects });
      },
      { schedule: clock.schedule },
    );

    void batcher.enqueue("s", [step], true);
    void batcher.enqueue("s", [event], false);
    clock.tick();
    await settle();

    expect(calls.map((call) => call.ifAbsent)).toEqual([true, false]);
  });

  it("retries entities a failed command never published", async () => {
    const clock = manualClock();
    const calls: HistoryEntity[][] = [];
    let attempts = 0;
    const batcher = new HistoryCommitBatcher(
      async (_sessionId, objects) => {
        calls.push(objects);
        attempts += 1;
        if (attempts === 1) throw new Error("sidecar unavailable");
      },
      { schedule: clock.schedule },
    );

    const queued = batcher.enqueue("s", [step]);
    const rejected = expect(queued).rejects.toThrow("sidecar unavailable");

    clock.tick();
    await rejected;
    expect(calls).toHaveLength(1);
    expect(batcher.pendingObjects("s")).toBe(1);

    clock.tick();
    await settle();

    expect(calls).toHaveLength(2);
    expect(calls[1].map((entity) => entity.kind)).toEqual(["runtime.step"]);
    expect(batcher.pendingObjects("s")).toBe(0);
  });

  it("gives up on a window that keeps failing", async () => {
    const clock = manualClock();
    const commit = vi.fn(async () => {
      throw new Error("always down");
    });
    const batcher = new HistoryCommitBatcher(commit, {
      schedule: clock.schedule,
      maxAttempts: 2,
    });

    const queued = batcher.enqueue("s", [step]);
    const rejected = expect(queued).rejects.toThrow("always down");

    clock.tick();
    await rejected;
    clock.tick();
    await settle();

    expect(commit).toHaveBeenCalledTimes(2);
    expect(batcher.pendingObjects("s")).toBe(0);
  });

  it("records an abandoned window instead of dropping it silently", async () => {
    const clock = manualClock();
    const onAbandon = vi.fn();
    const batcher = new HistoryCommitBatcher(
      async () => {
        throw new Error("always down");
      },
      { schedule: clock.schedule, maxAttempts: 2, onAbandon },
    );

    void batcher.enqueue("s", [step, event]).catch(() => undefined);
    clock.tick();
    await settle();
    expect(batcher.degradation("s")).toBeUndefined();
    clock.tick();
    await settle();

    expect(onAbandon).toHaveBeenCalledTimes(1);
    expect(batcher.degradation("s")).toMatchObject({
      sessionId: "s",
      lostEntities: 2,
      entityIds: ["st_1", "ev_1"],
      lastError: "always down",
    });
    
    expect(clock.armed()).toBe(0);
    expect(batcher.hasPending("s")).toBe(false);

    batcher.acknowledgeDegradation("s");
    expect(batcher.degradation("s")).toBeUndefined();
  });
});

describe("which entities may travel late", () => {
  it.each([
    ["user message", userMessage, true],
    ["tool call", toolCall, true],
    ["terminal run", doneRun, true],
    ["assistant message", assistantMessage, false],
    ["running run", runningRun, false],
    ["step", step, false],
  ])("%s", (_label, entity, synchronous) => {
    expect(mustCommitSynchronously(entity)).toBe(synchronous);
    expect(canDeferCommit(entity)).toBe(!synchronous);
  });
});
