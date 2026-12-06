import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runtimeFacade } from "../../../modules/agent-runtime/sidecar/runtime-facade.js";
import { agentRuntimeRoutes } from "../agent-runtime/index.js";

interface SseFrame {
  event: string;
  data: string;
  id?: string;
}

function sseFrames(body: string): SseFrame[] {
  return body
    .split("\n\n")
    .filter((block) => block.trim())
    .map((block) => ({
      event: /^event: (.+)$/m.exec(block)?.[1] ?? "message",
      data: /^data:(?: (.*))?$/m.exec(block)?.[1] ?? "",
      id: /^id: (.+)$/m.exec(block)?.[1],
    }));
}

const SESSION = "s_engine_tail";
const RUN = "run_engine_tail";

function engineRun() {
  return {
    id: RUN,
    sessionId: SESSION,
    status: "running",
    metadata: { sessionEngine: "rust" },
  };
}

async function openStream(signal?: AbortSignal, cursor?: number) {
  const response = await agentRuntimeRoutes.request(
    `http://localhost/sessions/${SESSION}/runs/${RUN}/stream?realtime=1`,
    signal || cursor !== undefined
      ? {
          ...(signal ? { signal } : {}),
          ...(cursor === undefined
            ? {}
            : { headers: { "Last-Event-ID": String(cursor) } }),
        }
      : undefined,
  );
  return { response, frames: sseFrames(await response.text()) };
}

function records(frames: SseFrame[]) {
  return frames
    .filter((frame) => frame.data !== "[DONE]")
    .map((frame) => JSON.parse(frame.data));
}

beforeEach(() => {
  vi.spyOn(runtimeFacade, "uiSnapshotAuthoritative").mockResolvedValue({
    session: { id: SESSION, projectId: "p1", status: "running" },
    run: engineRun(),
    cursor: 0,
    liveChunks: [],
    completedStepIds: [],
  } as never);
  vi.spyOn(runtimeFacade, "listRunHistory").mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("engine run tail stream", () => {
  it("emits text, tool and finished snapshots with event-seq SSE ids", async () => {
    const tail = vi
      .spyOn(runtimeFacade, "sessionTail")
      .mockResolvedValueOnce({
        runId: RUN,
        state: "streaming_text",
        events: [{ seq: 1, kind: "message_delta", payload: { delta: "hel" } }],
        text: { from: 1, to: 1, delta: "hel" },
      })
      .mockResolvedValueOnce({
        runId: RUN,
        state: "working",
        events: [
          {
            seq: 2,
            kind: "tool_call",
            payload: { stepId: "step-1", toolCall: { id: "call-1" } },
          },
        ],
      })
      .mockResolvedValueOnce({
        runId: RUN,
        state: "finished",
        events: [{ seq: 3, kind: "done" }],
      });

    const { frames } = await openStream();

    expect(frames.at(-1)?.data).toBe("[DONE]");
    expect(frames.filter((frame) => frame.data !== "[DONE]").map((frame) => frame.id)).toEqual([
      "1",
      "2",
      "3",
    ]);
    const payloads = records(frames);
    expect(payloads.map((record) => record.sequence)).toEqual([1, 2, 3]);
    expect(
      payloads
        .filter((record) => record.chunk.type === "message_delta")
        .map((record) => record.chunk.delta)
        .join(""),
    ).toBe("hel");
    expect(payloads[0]).toMatchObject({
      sessionId: SESSION,
      runId: RUN,
      chunk: { type: "message_delta", runId: RUN, delta: "hel" },
    });
    expect(payloads[1].chunk).toMatchObject({
      type: "tool_call",
      runId: RUN,
      stepId: "step-1",
    });
    expect(payloads[2].chunk).toMatchObject({
      type: "done",
      sessionId: SESSION,
      runId: RUN,
    });
    
    
    expect(tail.mock.calls.map(([input]) => [input.after, input.textAfter])).toEqual([
      [0, 0],
      [1, 1],
      [2, 2],
    ]);
  }, 10_000);

  it("coalesces message_delta events into the text aggregate without duplicating it", async () => {
    vi.spyOn(runtimeFacade, "sessionTail")
      .mockResolvedValueOnce({
        runId: RUN,
        state: "streaming_text",
        events: [
          {
            seq: 1,
            kind: "message_delta",
            payload: { stepId: "step-1", delta: "he" },
          },
          {
            seq: 2,
            kind: "message_delta",
            payload: { stepId: "step-1", delta: "llo" },
          },
        ],
        text: { from: 1, to: 2, delta: "hello" },
      })
      .mockResolvedValueOnce({ runId: RUN, state: "finished", events: [] });

    const { frames } = await openStream();

    expect(frames.filter((frame) => frame.data !== "[DONE]").map((frame) => frame.id)).toEqual([
      "2",
    ]);
    const payloads = records(frames);
    expect(payloads).toHaveLength(1);
    expect(payloads[0]).toMatchObject({
      sequence: 2,
      previousSequence: 0,
      chunk: { type: "message_delta", runId: RUN, stepId: "step-1", delta: "hello" },
    });
    expect(frames.at(-1)?.data).toBe("[DONE]");
  }, 10_000);

  it("keeps text on either side of tool and step boundaries in order", async () => {
    vi.spyOn(runtimeFacade, "sessionTail")
      .mockResolvedValueOnce({
        runId: RUN,
        state: "working",
        events: [
          { seq: 1, kind: "message_delta", payload: { stepId: "step-1", delta: "ab" } },
          { seq: 2, kind: "message_delta", payload: { stepId: "step-1", delta: "c" } },
          { seq: 3, kind: "tool_call", payload: { stepId: "step-1" } },
          { seq: 4, kind: "message_delta", payload: { stepId: "step-2", delta: "d" } },
          { seq: 5, kind: "message_delta", payload: { stepId: "step-3", delta: "e" } },
        ],
        text: { from: 1, to: 5, delta: "abcde" },
      })
      .mockResolvedValueOnce({ runId: RUN, state: "finished", events: [] });

    const { frames } = await openStream();

    expect(frames.filter((frame) => frame.data !== "[DONE]").map((frame) => frame.id)).toEqual([
      "2", "3", "4", "5",
    ]);
    const payloads = records(frames);
    expect(payloads.map((record) => record.sequence)).toEqual([2, 3, 4, 5]);
    expect(payloads[0].chunk).toMatchObject({ type: "message_delta", delta: "abc" });
    expect(payloads[1].chunk).toMatchObject({ type: "tool_call", stepId: "step-1" });
    expect(payloads[2].chunk).toMatchObject({ type: "message_delta", stepId: "step-2", delta: "d" });
    expect(payloads[3].chunk).toMatchObject({ type: "message_delta", stepId: "step-3", delta: "e" });
    expect(frames.at(-1)?.data).toBe("[DONE]");
  }, 10_000);

  it("ends the stream on a tail reset without writing [DONE]", async () => {
    vi.spyOn(runtimeFacade, "sessionTail").mockResolvedValueOnce({
      runId: RUN,
      state: "working",
      events: [],
      reset: true,
    });

    const { frames } = await openStream();

    expect(frames).toHaveLength(1);
    expect(frames[0].event).toBe("realtime_reset");
    expect(JSON.parse(frames[0].data)).toMatchObject({ runId: RUN });
    expect(frames.some((frame) => frame.data === "[DONE]")).toBe(false);
  }, 10_000);

  it("resumes using the SSE cursor even after the previous frame coalesced text", async () => {
    const tail = vi.spyOn(runtimeFacade, "sessionTail").mockResolvedValue({
      runId: RUN,
      state: "finished",
      events: [{ seq: 21, kind: "tool_result" }, { seq: 22, kind: "done" }],
    });

    const { frames } = await openStream(undefined, 20);

    expect(tail).toHaveBeenCalledWith({ sessionId: SESSION, runId: RUN, after: 20, textAfter: 20 });
    expect(frames.map(frame => frame.id)).toEqual(["21", "22", undefined]);
    expect(records(frames)[0]).toMatchObject({ sequence: 21, state: { status: "running" }, chunk: { type: "tool_result" } });
    expect(frames.at(-1)?.data).toBe("[DONE]");
  }, 10_000);

  it("recovers a cursor outside the ring and follows the run on the same response", async () => {
    const tail = vi.spyOn(runtimeFacade, "sessionTail")
      .mockResolvedValueOnce({ runId: RUN, state: "finished", events: [], reset: true, resumeAfter: 300 })
      .mockResolvedValueOnce({
        runId: RUN,
        state: "finished",
        events: [{ seq: 301, kind: "tool_result" }, { seq: 302, kind: "done" }],
      });

    const { frames } = await openStream();

    expect(tail.mock.calls.map(([input]) => [input.after, input.textAfter])).toEqual([[0, 0], [300, 300]]);
    expect(frames[0]).toEqual({ event: "realtime_gap", id: "300", data: JSON.stringify({ runId: RUN, cursor: 300 }) });
    expect(frames.slice(1).map(frame => frame.id)).toEqual(["301", "302", undefined]);
    expect(frames.at(-1)?.data).toBe("[DONE]");
  }, 10_000);

  it("stops polling when the client aborts", async () => {
    let calls = 0;
    const controller = new AbortController();
    vi.spyOn(runtimeFacade, "sessionTail").mockImplementation(async () => {
      calls += 1;
      if (calls >= 3) controller.abort();
      return {
        runId: RUN,
        state: "streaming_text" as const,
        events: [],
      };
    });

    const pending = openStream(controller.signal).catch(() => undefined);
    const deadline = Date.now() + 5_000;
    while (calls < 3 && Date.now() < deadline)
      await new Promise((resolve) => setTimeout(resolve, 10));
    controller.abort();
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 200));

    expect(calls).toBe(3);
  }, 10_000);
});
