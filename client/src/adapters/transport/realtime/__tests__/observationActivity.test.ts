import { afterEach, beforeEach, expect, it, vi } from "vitest";

class FakeSocket {
  readyState = 0;
  onopen: (() => void) | null = null;
  onmessage: ((event: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  onclose: (() => void) | null = null;
  sent: Array<Record<string, unknown>> = [];
  constructor(readonly url: string) {}
  send(value: string) {
    this.sent.push(JSON.parse(value) as Record<string, unknown>);
  }
  close() {
    this.readyState = 3;
    this.onclose?.();
  }
  frame(value: unknown) {
    this.onmessage?.({ data: JSON.stringify(value) });
  }
}

let sockets: FakeSocket[] = [];

beforeEach(() => {
  vi.resetModules();
  sockets = [];
  
  vi.stubGlobal("SharedWorker", undefined);
  vi.stubGlobal(
    "WebSocket",
    class extends FakeSocket {
      constructor(url: string) {
        super(url);
        sockets.push(this);
      }
    } as unknown as typeof WebSocket,
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => ({ ok: true, json: async () => ({ ticket: "one-time-grant" }) })),
  );
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const flush = () => vi.advanceTimersByTimeAsync(0);

it("shares one socket and sends one subscribe frame per binding", async () => {
  vi.useFakeTimers();
  const { subscribeObservation } = await import("../index");
  const first = vi.fn();
  const second = vi.fn();

  
  expect(() => {
    subscribeObservation("/api/agent-runtime/sessions/a/stream", first);
    subscribeObservation("/api/agent-runtime/sessions/b/stream", second);
  }).not.toThrow();
  await flush();

  
  expect(sockets).toHaveLength(1);
  const socket = sockets[0]!;
  socket.readyState = 1;
  socket.onopen?.();
  expect(socket.sent).toContainEqual({ type: "attach", ticket: "one-time-grant" });
  socket.frame({ type: "ready", protocol: 1 });

  const frames = socket.sent.filter((frame) => frame.type === "subscribe");
  expect(frames).toHaveLength(2);
  expect(frames.map((frame) => frame.path)).toEqual([
    "/api/agent-runtime/sessions/a/stream",
    "/api/agent-runtime/sessions/b/stream",
  ]);
});

it("delivers an event to its handler and resumes from the delivered cursor", async () => {
  vi.useFakeTimers();
  const { subscribeObservation } = await import("../index");
  const handler = vi.fn();
  subscribeObservation("/api/agent-runtime/sessions/s/stream", handler);
  await flush();

  const socket = sockets[0]!;
  socket.readyState = 1;
  socket.onopen?.();
  socket.frame({ type: "ready", protocol: 1 });
  const subscription = socket.sent.find((frame) => frame.type === "subscribe")!;

  socket.frame({ type: "event", id: subscription.id, event: "chunk", data: "hello", lastEventId: "7" });
  expect(handler).toHaveBeenCalledTimes(1);
  expect(handler).toHaveBeenCalledWith({ type: "event", event: "chunk", data: "hello", lastEventId: "7" });

  
  
  socket.frame({ type: "error", id: subscription.id, message: "busy", retryable: true });
  await vi.advanceTimersByTimeAsync(1000);
  const resumed = socket.sent.filter((frame) => frame.type === "subscribe").at(-1)!;
  expect(resumed.cursor).toBe("7");
});
