import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ command: vi.fn(), stream: vi.fn(), emit: vi.fn(), markAuxiliaryUsageActivity: vi.fn() }));
vi.mock("../sidecar/runtime-repository.js", () => ({
  runtimeClient: () => ({ historyCommand: mocks.command }),
  decode: (bytes: Uint8Array) => JSON.parse(Buffer.from(bytes).toString()),
  markAuxiliaryUsageActivity: mocks.markAuxiliaryUsageActivity,
}));
vi.mock("../../../infrastructure/llm-runtime/gateway.js", () => ({ createGatewayStream: mocks.stream }));
vi.mock("../../../infrastructure/runtime/ipc/agent-session-protocol.js", () => ({ emitSessionLive: mocks.emit }));
import { runSessionCheckpoint, type CheckpointHead } from "../checkpoint-service.js";

let head: CheckpointHead;
let loseCommit: boolean;
let failCurrentReads: number;
let failCommitOnce: boolean;
const summary = { goal: ["Investigate"], constraints: [], decisions: [], completedWork: [], evidence: [], failures: [], openQuestions: [], nextActions: ["Continue"] };
const input = () => ({ sessionId: "s", projectId: "p", model: "fixture", budget: { contextLimit: 10_000, outputReserve: 2048 }, summaryBudget: 500, validate: vi.fn(async () => true) });

function streamOf(text: string, finishReason = "stop") {
  const deltas = text.match(/[\s\S]{1,16}/g) ?? [];
  return {
    fullStream: (async function* () {
      for (const delta of deltas) yield { type: "text-delta" as const, id: "t", text: delta };
    })(),
    finishReason: Promise.resolve(finishReason),
    result: Promise.resolve({ text, finishReason, usage: { inputTokens: 25, outputTokens: 50 } }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  head = { checkpoint: null, active: null, revision: 20, generation: 1, latestStepId: "last-step" };
  loseCommit = false;
  failCurrentReads = 0;
  failCommitOnce = false;
  mocks.stream.mockImplementation(async () => streamOf(JSON.stringify({ summary, sourceRefs: [] })));
  mocks.command.mockImplementation(async ({ operation, payload }: { operation: string; payload: Record<string, unknown> }) => {
    let result: unknown = {};
    if (operation === "context_current") {
      if (failCurrentReads > 0 && head.active) {
        failCurrentReads--;
        throw new Error("checkpoint head unavailable");
      }
      result = head;
    }
    else if (operation === "context_begin") {
      head.active = { runId: payload.runId as string, stepId: payload.stepId as string, status: "running",
        throughRevision: 20, throughStepId: "last-step", sourceFingerprint: "a".repeat(64),
        indexGeneration: 1, startedAt: "2026-10-23T00:00:00Z" };
      result = head.active;
    } else if (operation === "context_messages") result = {
      items: [{ objectId: "object-1", role: "assistant", text: "Observed evidence", offset: 0 }], cursor: null,
    };
    else if (operation === "context_finish") head.active!.status = payload.status as string;
    else if (operation === "context_commit") {
      if (failCommitOnce) {
        failCommitOnce = false;
        throw new Error("temporary history transport failure");
      }
      head.checkpoint = payload.checkpoint as CheckpointHead["checkpoint"];
      head.active!.status = "completed";
      if (loseCommit) throw new Error("ack lost");
    }
    return Buffer.from(JSON.stringify(result));
  });
});

it("retries an idempotent commit without regenerating the summary", async () => {
  failCommitOnce = true;
  const result = await runSessionCheckpoint(input());
  expect(result?.sessionId).toBe("s");
  expect(mocks.stream).toHaveBeenCalledTimes(1);
  expect(mocks.command.mock.calls.filter(([c]) => c.operation === "context_commit")).toHaveLength(2);
});

it("uses a same-session run and commits only after complete-request validation", async () => {
  const request = input();
  const result = await runSessionCheckpoint(request);
  expect(result?.sessionId).toBe("s");
  const operations = mocks.command.mock.calls.map(([c]) => c.operation);
  expect(operations).toEqual(["context_current", "context_begin", "context_messages", "append_entities", "context_commit"]);
  const usageWrite = mocks.command.mock.calls.find(([c]) => c.operation === "append_entities");
  expect(mocks.markAuxiliaryUsageActivity).toHaveBeenCalledWith("s", usageWrite?.[0].payload.objects[0].value.id);
  expect(request.validate).toHaveBeenCalledWith(result);
  const statuses = mocks.emit.mock.calls.map(([, e]) => e.state.status);
  expect(statuses[0]).toBe("running");
  expect(statuses.at(-1)).toBe("completed");
  expect(new Set(statuses)).toEqual(new Set(["running", "completed"]));
  expect(head.checkpoint).toEqual(result);
});

it("publishes the same measured usage that is stored with the checkpoint", async () => {
  const usage = { originalTokens: 1200, compressedTokens: 270, messageCount: 2 };
  await runSessionCheckpoint({ ...input(), validate: () => usage });
  const commit = mocks.command.mock.calls.find(([call]) => call.operation === "context_commit");
  expect(commit?.[0].payload.usage).toEqual(usage);
  expect(mocks.emit.mock.calls.at(-1)?.[1].state).toMatchObject({ ...usage, status: "completed" });
});

it("reconciles a lost commit response without repeating the LLM request", async () => {
  loseCommit = true;
  const result = await runSessionCheckpoint(input());
  expect(result).toEqual(head.checkpoint);
  expect(mocks.stream).toHaveBeenCalledTimes(1);
  expect(mocks.command.mock.calls.some(([c]) => c.operation === "context_finish")).toBe(false);
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("completed");
});

it("retains the original history when the provider call fails", async () => {
  mocks.stream.mockRejectedValueOnce(new Error("provider failed"));
  await expect(runSessionCheckpoint(input())).rejects.toThrow("provider failed");
  expect(head.checkpoint).toBeNull();
  expect(head.active?.status).toBe("failed");
  expect(mocks.stream).toHaveBeenCalledTimes(1);
  expect(mocks.command.mock.calls.some(([c]) => c.operation === "context_commit")).toBe(false);
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("failed");
});

it("commits a summary whose fields drifted into plain strings", async () => {
  mocks.stream.mockResolvedValueOnce(streamOf(JSON.stringify({ summary: { ...summary, goal: "Investigate", nextActions: "Continue" }, sourceRefs: [] })));
  const result = await runSessionCheckpoint(input());
  expect(result?.summary).toEqual(summary);
  expect(head.active?.status).toBe("completed");
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("completed");
});

it("corrects an invalid summary once before answering the request", async () => {
  mocks.stream.mockResolvedValueOnce(streamOf(JSON.stringify({ summary: ["Investigate", "Continue"], sourceRefs: [] })));
  const result = await runSessionCheckpoint(input());
  expect(result?.summary).toEqual(summary);
  expect(head.active?.status).toBe("completed");
  expect(mocks.stream).toHaveBeenCalledTimes(2);
  const [first, correction] = mocks.stream.mock.calls;
  expect(correction[0].messages[0].content).toContain("unexpected summary (array)");
  expect(correction[0].messages[1].content).toBe(first[0].messages[1].content);
});

it("gives the summary request the same provider retries as a conversation", async () => {
  await runSessionCheckpoint(input());
  expect(mocks.stream.mock.calls[0][0]).toMatchObject({ maxRetries: 3, retryAfterContent: true });
});

it("refuses to seal history when the model keeps violating the contract", async () => {
  mocks.stream.mockResolvedValue(streamOf(JSON.stringify({ summary: { ...summary, goal: 42 }, sourceRefs: [] })));
  await expect(runSessionCheckpoint(input())).rejects.toThrow("unexpected summary.goal");
  expect(head.checkpoint).toBeNull();
  expect(mocks.stream).toHaveBeenCalledTimes(2);
  expect(head.active?.status).toBe("failed");
  expect(mocks.command.mock.calls.some(([c]) => c.operation === "context_commit")).toBe(false);
});

it("never publishes a boundary after failed full-request validation", async () => {
  expect(await runSessionCheckpoint({ ...input(), validate: () => false })).toBeNull();
  expect(head.checkpoint).toBeNull();
  expect(head.active?.status).toBe("completed");
  expect(mocks.command.mock.calls.some(([c]) => c.operation === "context_commit")).toBe(false);
});

it("cancels late provider output and closes the special run", async () => {
  const controller = new AbortController();
  mocks.stream.mockImplementation(async () => {
    controller.abort(new Error("cancelled"));
    return streamOf(JSON.stringify({ summary, sourceRefs: [] }));
  });
  await expect(runSessionCheckpoint({ ...input(), signal: controller.signal })).rejects.toThrow("cancelled");
  expect(head.checkpoint).toBeNull();
  expect(head.active?.status).toBe("interrupted");
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("failed");
});

it("does no work without a new completed step", async () => {
  head.latestStepId = null;
  expect(await runSessionCheckpoint(input())).toBeNull();
  expect(mocks.stream).not.toHaveBeenCalled();
  expect(mocks.emit).not.toHaveBeenCalled();
});

it("recompacts an existing bounded summary after a smaller model is selected", async () => {
  head.checkpoint = {
    version: 1, id: "old-checkpoint", sessionId: "s", compactionRunId: "old-run", throughRevision: 20,
    throughStepId: "last-step", sourceFingerprint: "a".repeat(64), createdAt: "2026-10-23T00:00:00Z",
    summary: { ...summary, evidence: ["Previous evidence ".repeat(100)] }, sourceRefs: [],
  };
  head.checkpointObjectId = "sha256:previous";
  const result = await runSessionCheckpoint({ ...input(), recompact: true });
  expect(result?.throughRevision).toBe(20);
  expect(result?.summary).toEqual(summary);
  expect(mocks.stream.mock.calls.some(([request]) => JSON.stringify(request.messages).includes("Previous evidence"))).toBe(true);
});

it("shares the deadline with Rust and terminates a provider ignoring cancellation", async () => {
  const controller = new AbortController();
  mocks.stream.mockImplementation(() => {
    queueMicrotask(() => controller.abort(new Error("timeout")));
    return new Promise(() => {});
  });
  await expect(runSessionCheckpoint({ ...input(), timeoutMs: 600_000, signal: controller.signal })).rejects.toThrow("timeout");
  expect(mocks.command.mock.calls.find(([c]) => c.operation === "context_begin")?.[0].payload.timeoutMs).toBe(600_000);
  expect(head.active?.status).toBe("interrupted");
  expect(head.checkpoint).toBeNull();
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("failed");
});

it("settles a provider failure even when a checkpoint head read fails", async () => {
  failCurrentReads = 1;
  mocks.stream.mockRejectedValueOnce(new Error("provider failed"));
  await expect(runSessionCheckpoint(input())).rejects.toThrow("provider failed");
  expect(head.checkpoint).toBeNull();
  expect(head.active?.status).toBe("failed");
});

it("does not let a failed event sink strand or invalidate a checkpoint", async () => {
  mocks.emit.mockImplementation(() => { throw new Error("disconnected observer"); });
  try {
    expect(await runSessionCheckpoint(input())).toEqual(head.checkpoint);
    expect(head.active?.status).toBe("completed");
  } finally { mocks.emit.mockReset(); }
});

it("attempts recovery and emits failure if a terminal write is unavailable", async () => {
  const command = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async args => {
    if (args.operation === "context_messages") throw new Error("history page unavailable");
    if (args.operation === "context_finish") throw new Error("storage temporarily unavailable");
    if (args.operation === "context_recover") {
      head.active!.status = "failed";
      return Buffer.from(JSON.stringify(head));
    }
    return command(args);
  });
  await expect(runSessionCheckpoint(input())).rejects.toThrow("history page unavailable");
  expect(head.active?.status).toBe("failed");
  expect(mocks.command.mock.calls.some(([c]) => c.operation === "context_recover")).toBe(true);
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("failed");
});

it("closes a begun run even if every begin acknowledgement is lost", async () => {
  const command = mocks.command.getMockImplementation()!;
  mocks.command.mockImplementation(async args => {
    const result = await command(args);
    if (args.operation === "context_begin") throw new Error("begin acknowledgement lost");
    return result;
  });
  await expect(runSessionCheckpoint(input())).rejects.toThrow("begin acknowledgement lost");
  expect(mocks.stream).not.toHaveBeenCalled();
  expect(head.active?.status).toBe("failed");
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.status).toBe("failed");
});

it("advances the running bar from streamed summary tokens and fills it on commit", async () => {
  expect(await runSessionCheckpoint(input())).not.toBeNull();
  const running = mocks.emit.mock.calls
    .map(([, event]) => event.state)
    .filter(state => state.status === "running" && typeof state.progress === "number")
    .map(state => state.progress as number);
  expect(running.length).toBeGreaterThan(2);
  expect(running[0]).toBe(2);
  expect(running).toEqual([...running].sort((a, b) => a - b));
  expect(Math.max(...running)).toBeGreaterThanOrEqual(92);
  expect(Math.max(...running)).toBeLessThan(100);
  expect(mocks.emit.mock.calls.at(-1)?.[1].state.progress).toBe(100);
});
