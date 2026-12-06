import { beforeEach, describe, expect, it, vi } from "vitest";

const index = vi.hoisted(() => ({
  reads: 0,
  sessionIds: [] as string[],
  superSessionIds: [] as string[],
  fail: false,
  events: {} as Record<string, () => void>,
}));

vi.mock("../../../adapters/transport/agentRuntime", () => ({
  agentRuntimeApi: {
    listLiveBackgroundTaskSessions: async () => {
      index.reads += 1;
      if (index.fail) throw new Error("runtime offline");
      return {
        sessionIds: index.sessionIds,
        superSessionIds: index.superSessionIds,
      };
    },
  },
}));

vi.mock("../../../adapters/transport/runtimeEventBus", () => ({
  subscribe: (subscription: {
    events?: Record<string, () => void>;
    onConnect?: () => void;
  }) => {
    index.events = subscription.events ?? {};
    return () => {
      index.events = {};
    };
  },
}));

import {
  sessionHasLiveBackgroundTasks,
  sessionHasLiveSuperRun,
  subscribeLiveBackgroundTasks,
} from "../state/sessionBackgroundTaskIndex";

function subscribe() {
  return subscribeLiveBackgroundTasks(() => {});
}

describe("session background task index", () => {
  beforeEach(() => {
    index.reads = 0;
    index.sessionIds = [];
    index.superSessionIds = [];
    index.fail = false;
  });

  it("keeps a live Super run apart from a background task", async () => {
    index.sessionIds = ["s-task"];
    index.superSessionIds = ["s-super"];
    const stop = subscribe();

    await vi.waitFor(() => expect(index.reads).toBe(1));
    expect(sessionHasLiveBackgroundTasks("s-task")).toBe(true);
    expect(sessionHasLiveBackgroundTasks("s-super")).toBe(false);
    expect(sessionHasLiveSuperRun("s-super")).toBe(true);
    expect(sessionHasLiveSuperRun("s-task")).toBe(false);

    
    index.superSessionIds = [];
    index.events.session_process_changed?.();
    await vi.waitFor(() => expect(index.reads).toBe(2));
    expect(sessionHasLiveSuperRun("s-super")).toBe(false);
    stop();
  });

  it("reads once for every row that asks", async () => {
    index.sessionIds = ["s-bg"];
    const stopFirst = subscribe();
    const stopSecond = subscribe();

    await vi.waitFor(() => expect(index.reads).toBe(1));
    expect(sessionHasLiveBackgroundTasks("s-bg")).toBe(true);
    expect(sessionHasLiveBackgroundTasks("s-other")).toBe(false);

    stopFirst();
    stopSecond();
  });

  it("refreshes on the runtime's own process event", async () => {
    const stop = subscribe();
    await vi.waitFor(() => expect(index.reads).toBe(1));
    expect(sessionHasLiveBackgroundTasks("s-bg")).toBe(false);

    index.sessionIds = ["s-bg"];
    index.events.session_process_changed?.();

    await vi.waitFor(() => expect(index.reads).toBe(2));
    expect(sessionHasLiveBackgroundTasks("s-bg")).toBe(true);
    stop();
  });

  it("keeps the last answer when a read fails", async () => {
    index.sessionIds = ["s-bg"];
    const stop = subscribe();
    await vi.waitFor(() => expect(index.reads).toBe(1));
    expect(sessionHasLiveBackgroundTasks("s-bg")).toBe(true);

    
    
    index.fail = true;
    index.events.session_process_changed?.();

    await vi.waitFor(() => expect(index.reads).toBe(2));
    expect(sessionHasLiveBackgroundTasks("s-bg")).toBe(true);
    stop();
  });
});
