import { afterEach, expect, it, vi } from "vitest";

const sources = vi.hoisted(() => [] as any[]);
vi.mock("./authenticatedEventSource", () => ({
  AuthenticatedEventSource: class {
    static CLOSED = 2;
    readyState = 1;
    onmessage: any;
    onerror: any;
    onopen: any;
    handlers = new Map();
    close = vi.fn();
    constructor(readonly url: string) {
      sources.push(this);
    }
    addEventListener(type: string, handler: any) {
      this.handlers.set(type, handler);
    }
  },
}));

import { sessionLiveStream } from "./sessionLive";
import { announceRunObservation } from "./runRealtime";

afterEach(() => {
  sources.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const state = { status: "running", activeRunId: "r" };
const step = { id: "step", runId: "r", sessionId: "s", index: 1 };
const call = (id: string) => ({
  id,
  sessionId: "s",
  runId: "r",
  stepId: "step",
  toolId: "bash",
  category: "shell",
  mutability: "write",
  status: "running",
  inputSummary: '{"command":"pnpm test"}',
  outputSummary: null,
  startedAt: "2026-01-01T00:00:00Z",
  endedAt: null,
  error: null,
});

const record = (sequence: number, chunk: unknown) => ({
  data: JSON.stringify({ sequence, sessionId: "s", runId: "r", state, chunk }),
});

it("reconciles expired history and continues delivering tool updates on the same subscription", () => {
  const events = vi.fn();
  const close = sessionLiveStream("s", events);
  try {
    announceRunObservation("s", "r");
    const [durable, realtime] = sources;
    realtime.onmessage(record(1, { type: "step_started", step }));
    realtime.onmessage(record(2, { type: "tool_call", stepId: "step", toolCall: call("tc_1") }));

    realtime.handlers.get("realtime_gap")({ data: JSON.stringify({ runId: "r", cursor: 300 }) });
    expect(events).toHaveBeenCalledWith({ type: "transcript_reconcile", sessionId: "s" });
    expect(sources).toHaveLength(2);
    expect(durable.close).not.toHaveBeenCalled();
    expect(realtime.close).not.toHaveBeenCalled();

    
    realtime.onmessage(record(301, { type: "message_delta", stepId: "step", delta: "partial" }));
    realtime.onmessage(record(302, { type: "tool_result", stepId: "step", toolCall: { ...call("tc_1"), status: "completed" } }));
    expect(events.mock.calls.some(([event]) => event.type === "message_delta")).toBe(false);
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "tool_result", toolCall: expect.objectContaining({ id: "tc_1", status: "completed" }) }));

    const next = { ...step, id: "next", index: 2 };
    realtime.onmessage(record(303, { type: "step_started", step: next }));
    realtime.onmessage(record(304, { type: "message_delta", stepId: next.id, delta: "next reply" }));
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "message_delta", delta: "next reply" }));
  } finally {
    close();
  }
});

it("keeps refreshing history when the live tail is unavailable, until the run settles", () => {
  vi.useFakeTimers();
  const events = vi.fn();
  const close = sessionLiveStream("s", events);
  try {
    announceRunObservation("s", "r");
    const [durable, realtime] = sources;
    realtime.handlers.get("realtime_reset")();
    const reconciles = () => events.mock.calls.filter(([event]) => event.type === "transcript_reconcile").length;
    expect(reconciles()).toBe(1);
    vi.advanceTimersByTime(4_000);
    expect(reconciles()).toBe(3);

    durable.handlers.get("chunk")({ data: JSON.stringify({
      sequence: 1,
      sessionId: "s",
      runId: "r",
      state: { status: "completed", activeRunId: null },
      chunk: { type: "done" },
    }) });
    expect(reconciles()).toBe(4);
    vi.advanceTimersByTime(4_000);
    expect(reconciles()).toBe(4);
  } finally {
    close();
  }
});

it("refreshes history during a retryable disconnect and stops polling when records resume", () => {
  vi.useFakeTimers();
  const events = vi.fn();
  const close = sessionLiveStream("s", events);
  try {
    announceRunObservation("s", "r");
    const realtime = sources[1];
    realtime.onerror();
    vi.advanceTimersByTime(2_000);
    const reconciles = () => events.mock.calls.filter(([event]) => event.type === "transcript_reconcile").length;
    expect(reconciles()).toBe(2);

    realtime.onmessage(record(1, { type: "step_started", step }));
    expect(events).toHaveBeenCalledWith(expect.objectContaining({ type: "step_started" }));
    vi.advanceTimersByTime(4_000);
    expect(reconciles()).toBe(2);
  } finally {
    close();
  }
});

it("reconciles final history without restarting the tail or the durable stream", () => {
  const events = vi.fn();
  const close = sessionLiveStream("s", events);
  try {
    announceRunObservation("s", "r");
    const [durable, realtime] = sources;
    realtime.onmessage({ data: "[DONE]" });
    expect(realtime.close).toHaveBeenCalled();
    expect(durable.close).not.toHaveBeenCalled();
    expect(sources).toHaveLength(2);
    expect(events).toHaveBeenCalledWith({ type: "transcript_reconcile", sessionId: "s" });
  } finally {
    close();
  }
});
