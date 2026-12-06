import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("./authenticatedEventSource", () => ({
  AuthenticatedEventSource: class {
    static CLOSED = 2;
    readyState = 1;
    onmessage: any;
    onerror: any;
    onopen: any;
    handlers = new Map<string, any>();
    close = vi.fn();
    constructor(readonly url: string) {}
    addEventListener(type: string, handler: any) {
      this.handlers.set(type, handler);
    }
  },
}));

import { LIVE_STALL_AFTER_FAILURES, sessionLiveStream } from "./sessionLive";
import { useRuntimeConnectionStore } from "../../shared/state/runtimeConnectionStore";
import { decodeEnvelope, encodeEnvelope, type SidecarBody, type SidecarEnvelope } from "../../../../packages/runtime-protocol/wire";

class Socket {
  static all: Socket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  binaryType = "";
  sent: SidecarEnvelope[] = [];
  onopen?: () => void;
  onmessage?: (event: { data: ArrayBuffer }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  onerror?: () => void;
  constructor(readonly url: string) {
    Socket.all.push(this);
  }
  open() {
    this.readyState = 1;
    this.onopen?.();
  }
  send(bytes: Uint8Array) {
    this.sent.push(decodeEnvelope(bytes));
  }
  close() {
    this.readyState = 3;
    this.onclose?.({ code: 1000, reason: "" });
  }
  frame(body: SidecarBody, requestId = this.sent.find(frame => ["subscribe", "ui_snapshot"].includes(frame.body.type))?.requestId ?? "", sessionId = "s") {
    const bytes = encodeEnvelope({ requestId, sessionId, epoch: 1, revision: 1, body });
    this.onmessage?.({ data: bytes.slice().buffer });
  }
}

const settle = async () => {
  for (let n = 0; n < 12; n++) await Promise.resolve();
};

const snapshot = (cursor: number) => ({
  session: { id: "s", status: "running" },
  cursor,
  liveChunks: [],
  completedStepIds: [],
  run: null,
});

beforeEach(() => {
  vi.useFakeTimers();
  Socket.all = [];
  useRuntimeConnectionStore.setState({ sessions: {}, stalled: {} });
  (window as any).electronAPI = {
    getRuntimeConnection: vi.fn(async () => ({
      transport: "rust" as const,
      ticket: {
        url: "ws://127.0.0.1:12345/runtime",
        token: "short-ticket",
        clientId: "window1",
        sessionId: "s",
        expiresAtMs: Date.now() + 30_000,
        protocol: "synax.runtime.v2" as const,
      },
    })),
  };
  (globalThis as any).WebSocket = Socket;
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as any).electronAPI;
});

it("surfaces a stalled live stream and re-reads the transcript over HTTP", async () => {
  const bootstrap = (window as any).electronAPI.getRuntimeConnection as ReturnType<typeof vi.fn>;
  bootstrap.mockRejectedValue(new Error("Runtime connection request failed (503)."));
  const events = vi.fn();
  const close = sessionLiveStream("s", events);

  
  await settle();
  await vi.advanceTimersByTimeAsync(500);
  await vi.advanceTimersByTimeAsync(1_000);
  await vi.advanceTimersByTimeAsync(2_000);
  expect(bootstrap.mock.calls.length).toBeGreaterThanOrEqual(LIVE_STALL_AFTER_FAILURES);
  expect(useRuntimeConnectionStore.getState().stalled.s).toBe(true);

  
  
  expect(events.mock.calls.some(([event]) => event.type === "domain_reconnected")).toBe(true);

  
  
  bootstrap.mockResolvedValue({
    transport: "rust",
    ticket: {
      url: "ws://127.0.0.1:12345/runtime",
      token: "short-ticket",
      clientId: "window1",
      sessionId: "s",
      expiresAtMs: Date.now() + 30_000,
      protocol: "synax.runtime.v2",
    },
  });
  await vi.advanceTimersByTimeAsync(4_000);
  const socket = Socket.all.at(-1)!;
  expect(socket).toBeDefined();
  socket.open();
  socket.frame({ type: "ready", protocol: "synax.runtime.v2", transport: "websocket", capabilities: ["credit_window", "ui_projection"] }, "");
  await settle();
  socket.frame({ type: "ui_snapshot_response", snapshotJson: new TextEncoder().encode(JSON.stringify(snapshot(1))) });
  await settle();
  socket.frame({ type: "snapshot_response", epoch: 1, revision: 1, cursor: 1, retainedFrom: 1 });
  await settle();
  expect(useRuntimeConnectionStore.getState().stalled.s).toBeUndefined();
  expect(useRuntimeConnectionStore.getState().sessions.s).toBe("connected");
  expect(events.mock.calls.some(([event]) => event.type === "runtime_snapshot")).toBe(true);
  close();
});
