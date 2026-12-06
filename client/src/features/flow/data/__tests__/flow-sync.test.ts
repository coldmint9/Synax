import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FlowChannelStreamHandlers, FlowSummaryStreamHandlers } from "../../../../adapters/transport/flow";
import { useFlowStore } from "../flow-store";
import { createFlowChannelSync, createFlowSync, flowFrame, type FlowSyncDeps } from "../flow-sync";
import type { FlowChannelSummary } from "../flow-types";
import { msg, snapshot } from "./flow-fixtures";

interface Sub { cursor: number; handlers: FlowChannelStreamHandlers; released: boolean }

function harness(over: Partial<FlowSyncDeps["api"]> = {}) {
  const subs: Sub[] = [];
  const flushes: Array<() => void> = [];
  const api = {
    snapshot: vi.fn(async () => snapshot([msg(1), msg(2)])),
    welcomeDirect: vi.fn(async () => ({ ok: true as const })),
    history: vi.fn(async () => ({ events: [], hasMore: false })),
    listChannels: vi.fn(async () => [] as FlowChannelSummary[]),
    ...over,
  };
  const deps: FlowSyncDeps = {
    api: api as unknown as FlowSyncDeps["api"],
    subscribeChannel: (_id, cursor, handlers) => {
      const sub: Sub = { cursor, handlers, released: false };
      subs.push(sub);
      return () => {
        sub.released = true;
      };
    },
    subscribeSummaries: () => () => {},
    schedule: (flush) => {
      flushes.push(flush);
      return () => {};
    },
    store: useFlowStore,
  };
  return { deps, api, subs, flushes, live: () => subs.filter((s) => !s.released) };
}

const state = () => useFlowStore.getState().channels.c1;

beforeEach(() => useFlowStore.getState().reset());

describe("flow channel sync", () => {
  it("loads the bot greeting before showing an empty direct chat", async () => {
    const direct = snapshot([], { channel: { ...snapshot([]).channel, kind: "direct" } });
    const greeting = { ...msg(1, "你好"), actor: { kind: "agent" as const, agentId: "che" } };
    const h = harness({ snapshot: vi.fn().mockResolvedValueOnce(direct).mockResolvedValueOnce(snapshot([greeting], { channel: { ...direct.channel, headSeq: 1 } })) });
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    expect(h.api.welcomeDirect).toHaveBeenCalledOnce();
    expect(state().window).toEqual([greeting]);
    expect(h.live()[0].cursor).toBe(1);
    sync.stop();
  });

  it("does not request another greeting for a direct chat with messages", async () => {
    const direct = snapshot([msg(1)], { channel: { ...snapshot([]).channel, kind: "direct", headSeq: 1 } });
    const h = harness({ snapshot: vi.fn(async () => direct) });
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    expect(h.api.welcomeDirect).not.toHaveBeenCalled();
    expect(h.api.snapshot).toHaveBeenCalledOnce();
    sync.stop();
  });

  it("subscribes from the snapshot head and batches events per frame", async () => {
    const h = harness();
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    expect(h.live()).toHaveLength(1);
    expect(h.live()[0].cursor).toBe(2);

    h.live()[0].handlers.onEvent(msg(3));
    h.live()[0].handlers.onEvent(msg(4));
    expect(state().lastSeq).toBe(2);
    h.flushes.at(-1)!();
    expect(state().lastSeq).toBe(4);
    sync.stop();
  });

  it("drops duplicates without touching the store", async () => {
    const h = harness();
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    const before = state();
    h.live()[0].handlers.onEvent(msg(1));
    h.live()[0].handlers.onEvent(msg(2));
    sync.flush();
    expect(state()).toBe(before);
    expect(h.live()).toHaveLength(1);
    sync.stop();
  });

  it("resubscribes from the last applied seq when a seq is missing", async () => {
    const h = harness();
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    const first = h.live()[0];
    first.handlers.onEvent(msg(3));
    first.handlers.onEvent(msg(5));
    sync.flush();
    expect(state().lastSeq).toBe(3);
    expect(first.released).toBe(true);
    expect(h.live()).toHaveLength(1);
    expect(h.live()[0].cursor).toBe(3);

    
    first.handlers.onEvent(msg(4));
    sync.flush();
    expect(state().lastSeq).toBe(3);

    h.live()[0].handlers.onEvent(msg(4));
    h.live()[0].handlers.onEvent(msg(5));
    sync.flush();
    expect(state().lastSeq).toBe(5);
    sync.stop();
  });

  it("drops the window and reloads the snapshot on reset", async () => {
    const h = harness();
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    h.api.snapshot.mockResolvedValueOnce(snapshot([msg(40), msg(41)]));
    h.live()[0].handlers.onReset();
    await vi.waitFor(() => expect(state().lastSeq).toBe(41));
    expect(h.api.snapshot).toHaveBeenCalledTimes(2);
    expect(state().window.map((e) => e.seq)).toEqual([40, 41]);
    expect(h.live()).toHaveLength(1);
    expect(h.live()[0].cursor).toBe(41);
    sync.stop();
  });

  it("pages history from the history cursor", async () => {
    const h = harness({
      snapshot: vi.fn(async () => snapshot([msg(51), msg(52)])),
      history: vi.fn(async () => ({ events: [msg(49), msg(50)], hasMore: false })),
    });
    const sync = createFlowChannelSync("c1", h.deps);
    await sync.start();
    expect(await sync.loadOlder()).toBe(true);
    expect(h.api.history).toHaveBeenCalledWith("c1", 51, 50);
    expect(state().window.map((e) => e.seq)).toEqual([49, 50, 51, 52]);
    expect(await sync.loadOlder()).toBe(false);
    sync.stop();
  });
});

describe("flow summary sync", () => {
  it("keeps both newly recruited direct chats when an older list response lands", async () => {
    let complete!: (list: FlowChannelSummary[]) => void;
    const h = harness({ listChannels: () => new Promise(resolve => { complete = resolve; }) });
    let stream!: FlowSummaryStreamHandlers;
    const sync = createFlowSync({ ...h.deps, subscribeSummaries: handlers => {
      stream = handlers;
      return () => {};
    } });
    const started = sync.start();
    for (const name of ["小测", "小验"]) {
      stream.onSummary({ channelId: name, name, projectId: "p1", kind: "direct", headSeq: 0, lastPreview: "", unread: 0, activeThreads: 0 });
    }
    complete([]);
    await started;
    expect(Object.keys(useFlowStore.getState().summaries)).toEqual(["小测", "小验"]);
    sync.stop();
  });

  it("retries a list read that failed at startup and then lands", async () => {
    vi.useFakeTimers();
    try {
      const summary: FlowChannelSummary = { channelId: "c1", projectId: "p1", name: "主线", kind: "direct", headSeq: 3, lastPreview: "", unread: 0, activeThreads: 0 };
      const listChannels = vi
        .fn()
        .mockRejectedValueOnce(new Error("warming up"))
        .mockResolvedValue([summary]);
      const h = harness({ listChannels });
      const sync = createFlowSync(h.deps);

      await sync.start();
      expect(useFlowStore.getState().listState).toBe("error");

      await vi.advanceTimersByTimeAsync(500);
      expect(listChannels).toHaveBeenCalledTimes(2);
      expect(useFlowStore.getState().listState).toBe("ready");
      expect(useFlowStore.getState().summaries.c1?.name).toBe("主线");
      sync.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it("re-reads the shared list after a summary stream reset", async () => {
    let handlers: FlowSummaryStreamHandlers | undefined;
    const summary: FlowChannelSummary = { channelId: "c1", projectId: "p1", name: "主线", kind: "direct", headSeq: 3, lastPreview: "", unread: 0, activeThreads: 0 };
    const listChannels = vi.fn(async () => [summary]);
    const h = harness({ listChannels });
    const sync = createFlowSync({
      ...h.deps,
      subscribeSummaries: (next) => {
        handlers = next;
        return () => {};
      },
    });
    await sync.start();
    expect(useFlowStore.getState().listState).toBe("ready");
    handlers!.onReset!();
    await vi.waitFor(() => expect(listChannels).toHaveBeenCalledTimes(2));
    sync.stop();
  });
});

describe("flowFrame", () => {
  it("commits without waiting for an animation frame", async () => {
    vi.useFakeTimers();
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation(() => 1);
    try {
      const flush = vi.fn();
      const cancel = flowFrame(flush);
      await vi.advanceTimersByTimeAsync(130);
      expect(flush).toHaveBeenCalledTimes(1);
      cancel();
    } finally {
      raf.mockRestore();
      vi.useRealTimers();
    }
  });

  it("commits once when both the frame and the timer fire", async () => {
    vi.useFakeTimers();
    let onFrame: (() => void) | undefined;
    const raf = vi.spyOn(window, "requestAnimationFrame").mockImplementation((run: FrameRequestCallback) => {
      onFrame = () => run(0);
      return 1;
    });
    try {
      const flush = vi.fn();
      flowFrame(flush);
      onFrame?.();
      await vi.advanceTimersByTimeAsync(130);
      expect(flush).toHaveBeenCalledTimes(1);
    } finally {
      raf.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe("hidden container ledgers stay out of the user-facing store", () => {
  it("does not apply a group's full event list into channels even when the API returns them", async () => {
    const hidden = snapshot(
      [msg(1, "用户原话"), msg(2, "成员结果"), msg(3, "peer 不该进店")],
      { channel: { ...snapshot([]).channel, id: "g1", kind: "group", name: "原群", headSeq: 3 } },
    );
    hidden.events = hidden.events.map((event) => ({ ...event, channelId: "g1" }));
    const h = harness({ snapshot: vi.fn(async () => hidden) });
    const sync = createFlowChannelSync("g1", h.deps);
    await sync.start();
    sync.stop();
    const state = useFlowStore.getState();
    expect(state.channels["g1"]).toBeUndefined();
    expect(Object.values(state.channels).some((channel) => channel.window.some((event) => event.channelId === "g1"))).toBe(false);
    expect(h.live()).toHaveLength(0);
  });
});
