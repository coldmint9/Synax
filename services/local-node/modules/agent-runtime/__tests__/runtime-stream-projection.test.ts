import { expect, it } from "vitest";
import { boundedStreamChunk } from "../runtime-stream-projection.js";
import type { AgentRunStreamChunk } from "../contracts.js";

const LEASE = { runId: "run_1", sessionId: "ars_1", epoch: "epoch-1", hostId: "host", closed: false };


function terminalChunk(): AgentRunStreamChunk {
  return {
    type: "run_completed",
    run: {
      id: "run_1",
      sessionId: "ars_1",
      status: "completed",
      currentStep: 1,
      startedAt: "2026-11-11T00:00:00.000Z",
      completedAt: "2026-11-11T00:01:00.000Z",
      stopReason: "completed",
      model: "gpt",
      metadata: { executionLease: LEASE, rustLoopId: "loop", memoryInitialRecall: "回忆".repeat(40_000) },
    },
    message: {
      id: "msg_1",
      sessionId: "ars_1",
      runId: "run_1",
      stepId: "stp_1",
      role: "assistant",
      content: "答".repeat(2_000),
      metadata: {},
      createdAt: "2026-11-11T00:01:00.000Z",
    },
  } as unknown as AgentRunStreamChunk;
}

it("keeps the execution lease when a terminal chunk is externalized", () => {
  const chunk = terminalChunk();
  const preview = boundedStreamChunk(chunk) as unknown as { run?: { metadata: Record<string, unknown> } };
  expect(preview).not.toBe(chunk);
  expect(preview.run?.metadata).toEqual({ executionLease: LEASE });
});

it("still trims the rest of a large terminal chunk", () => {
  const chunk = terminalChunk();
  const preview = boundedStreamChunk(chunk);
  expect(Buffer.byteLength(JSON.stringify(chunk))).toBeGreaterThan(64 * 1024);
  expect(Buffer.byteLength(JSON.stringify(preview))).toBeLessThan(64 * 1024);
});
