import { describe, expect, it, vi } from "vitest";
import type { ObservationNotice } from "./realtime/connection";
import { subscribeFlowChannel, subscribeFlowSummaries, type FlowSubscribe } from "./flow";

function fakeSubscribe() {
  const calls: Array<{ path: string; cursor?: string; notify: (n: ObservationNotice) => void }> = [];
  const subscribe: FlowSubscribe = (path, notify, cursor) => {
    calls.push({ path, cursor, notify });
    return () => {};
  };
  return { subscribe, calls };
}

describe("flow transport", () => {
  it("channel stream: cursor travels as last-event-id, never in the path", () => {
    const { subscribe, calls } = fakeSubscribe();
    const onEvent = vi.fn();
    const onLive = vi.fn();
    const onReset = vi.fn();
    subscribeFlowChannel("c 1", 42, { onEvent, onLive, onReset }, subscribe);
    expect(calls[0].path).toBe("/api/flow/channels/c%201/stream");
    expect(calls[0].cursor).toBe("42");

    const notify = calls[0].notify;
    notify({ type: "event", event: "flow.event", data: JSON.stringify({ seq: 43, type: "message.posted" }), lastEventId: "43" });
    notify({ type: "event", event: "flow.live", data: JSON.stringify({ type: "live.card", cardId: "x", percent: 5 }) });
    notify({ type: "event", event: "flow.reset", data: JSON.stringify({ reason: "backlog", headSeq: 90 }) });
    notify({ type: "event", event: "ping", data: "1" });
    notify({ type: "event", event: "flow.event", data: "{not json" });
    expect(onEvent).toHaveBeenCalledTimes(1);
    expect(onLive).toHaveBeenCalledTimes(1);
    expect(onReset).toHaveBeenCalledTimes(1);
  });

  it("refreshes member data on directory changes and on every (re)connect", () => {
    const { subscribe, calls } = fakeSubscribe();
    const onDirectoryChange = vi.fn();
    subscribeFlowSummaries({ onSummary: vi.fn(), onDirectoryChange }, subscribe);
    const { notify } = calls[0];
    notify({ type: "open" });
    notify({ type: "event", event: "flow.directory.changed", data: "{}" });
    notify({ type: "connecting" });
    notify({ type: "open" });
    notify({ type: "event", event: "ping", data: "1" });
    expect(onDirectoryChange).toHaveBeenCalledTimes(3);
  });

  it("shared stream: summaries, bot work and reset", () => {
    const { subscribe, calls } = fakeSubscribe();
    const onSummary = vi.fn();
    const onReset = vi.fn();
    const onBotWorkSnapshot = vi.fn();
    const onBotWorkChanged = vi.fn();
    subscribeFlowSummaries({ onSummary, onReset, onBotWorkSnapshot, onBotWorkChanged }, subscribe);
    expect(calls[0].path).toBe("/api/flow/stream");
    calls[0].notify({ type: "event", event: "flow.summary", data: JSON.stringify({ channelId: "c1" }) });
    calls[0].notify({ type: "event", event: "flow.reset", data: JSON.stringify({ reason: "slow_reader" }) });
    calls[0].notify({ type: "event", event: "flow.bot-work.snapshot", data: JSON.stringify(["a1"]) });
    calls[0].notify({ type: "event", event: "flow.bot-work.changed", data: JSON.stringify({ agentId: "a1", busy: false }) });
    expect(onSummary).toHaveBeenCalledWith({ channelId: "c1" });
    expect(onBotWorkSnapshot).toHaveBeenCalledWith(["a1"]);
    expect(onBotWorkChanged).toHaveBeenCalledWith("a1", false);
    expect(onReset).toHaveBeenCalledTimes(1);
  });
});
