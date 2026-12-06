import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FlowChannelService } from "../../../modules/flow/channel-service.js";
import { FlowSignalBus } from "../../../modules/flow/flow-signals.js";
import { MemoryFlowLedger } from "../../../modules/flow/memory-ledger.js";
import { createFlowRoutes, type FlowStreamOptions } from "../flow.js";

let ledger: MemoryFlowLedger;
let signals: FlowSignalBus;
let service: FlowChannelService;
let app: ReturnType<typeof createFlowRoutes>;
const streams: Array<() => void> = [];

function build(stream: Partial<FlowStreamOptions> = {}) {
  app = createFlowRoutes({ service: () => service, signals: () => signals, orchestrator: () => null, stream });
}

beforeEach(async () => {
  ledger = new MemoryFlowLedger();
  signals = new FlowSignalBus();
  service = new FlowChannelService({ ledger, signals });
  build({ summaryDelayMs: 5 });
  await ledger.createChannel({ channel: { id: "ch", projectId: "p1", kind: "direct", name: "阿澈", memberCap: 1 }, members: [] });
});

afterEach(() => {
  for (const stop of streams.splice(0)) stop();
});

const json = (method: string, path: string, body?: unknown) =>
  app.request(`http://localhost${path}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

interface Frame { event: string; data: string }

function openStream(path: string) {
  const controller = new AbortController();
  const ready = app.request(`http://localhost${path}`, { headers: {}, signal: controller.signal });
  let buffer = "";
  const decoder = new TextDecoder();
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  const stop = () => {
    controller.abort();
    void reader?.cancel().catch(() => {});
  };
  streams.push(stop);
  const next = async (timeoutMs = 2000): Promise<Frame | null> => {
    if (!reader) {
      const response = await ready;
      reader = response.body!.getReader();
    }
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const boundary = buffer.indexOf("\n\n");
      if (boundary !== -1) {
        const head = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const field = (name: string) => new RegExp(`^${name}: (.*)$`, "m").exec(head)?.[1];
        return { event: field("event") ?? "message", data: field("data") ?? "" };
      }
      const left = deadline - Date.now();
      if (left <= 0) return null;
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>((resolve) => setTimeout(() => resolve(null), left)),
      ]);
      if (!chunk) return null;
      if (chunk.done) return null;
      buffer += decoder.decode(chunk.value, { stream: true });
    }
  };
  return { next, stop };
}

describe("read position push", () => {
  it("pushes a summary with unread 0 after the read position advances", async () => {
    await service.postMessage("ch", { clientMessageId: "c1", text: "m1" });
    await ledger.append("ch", [
      { type: "message.posted", actor: { kind: "agent", agentId: "a1" }, payload: { messageId: "x1", text: "回复" } } as never,
    ]);
    const stream = openStream("/stream");
    const first = await stream.next();
    expect(first?.event).toBe("flow.summary");
    expect(JSON.parse(first!.data)).toMatchObject({ channelId: "ch", unread: 1 });

    const res = await json("POST", "/channels/ch/read", { seq: 2 });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ readSeq: 2 });

    let frame = await stream.next();
    while (frame && !(frame.event === "flow.summary" && JSON.parse(frame.data).channelId === "ch")) frame = await stream.next();
    expect(JSON.parse(frame!.data)).toMatchObject({ channelId: "ch", unread: 0 });
  });
});
