import { describe, it, expect } from "vitest";
import {
  buildTurnRenderSegments,
  dedupeToolBlocks,
  flattenToolBlocks,
  formatToolDuration,
  isFinalTextBlock,
  toolBlocksToBatches,
  toolCallRecordToView,
  upsertToolCallRecord,
} from "../toolCallUtils";
import type { TurnContentBlock } from "../buildInterleavedTurns";
import type { ToolCallRecord } from "../../../adapters/transport/agentRuntime";

const bashCall = (id: string) => ({
  id,
  toolId: "bash",
  inputSummary: `cmd-${id}`,
  outputSummary: `out-${id}`,
  status: "completed",
  category: "shell",
  duration: "10ms",
  mutability: "read" as const,
});

describe("toolCallUtils", () => {
  it("reuses unchanged call views and replaces only an updated record", () => {
    const record = { ...bashCall("cached"), startedAt: "2026-10-28T01:00:00Z", endedAt: null, status: "running" } as ToolCallRecord;
    const first = toolCallRecordToView(record);
    expect(toolCallRecordToView(record)).toBe(first);
    const updated = toolCallRecordToView({ ...record, status: "completed", outputSummary: "done" });
    expect(updated).not.toBe(first);
    expect(updated).toMatchObject({ status: "completed", outputSummary: "done" });
    expect(toolCallRecordToView(record)).toBe(first);
  });
  it("omits tool durations through ten seconds and keeps longer calls", () => {
    expect(formatToolDuration("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:10.000Z")).toBeNull();
    expect(formatToolDuration("2026-01-01T00:00:00.000Z", "2026-01-01T00:00:10.001Z")).toBe("10.0s");
  });

  it("groups parallel same-tool calls into one batch row", () => {
    const blocks: TurnContentBlock[] = [
      {
        type: "tool_call_group",
        calls: [bashCall("1"), bashCall("2"), bashCall("3"), bashCall("4")],
      },
    ];

    const batches = toolBlocksToBatches(blocks);
    expect(batches).toHaveLength(1);
    expect(batches[0].toolId).toBe("bash");
    expect(batches[0].calls).toHaveLength(4);
  });

  it("keeps sequential same-tool calls as separate rows", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: bashCall("1") },
      { type: "tool_call", call: bashCall("2") },
    ];

    const batches = toolBlocksToBatches(blocks);
    expect(batches).toHaveLength(2);
    expect(batches.every((b) => b.calls.length === 1)).toBe(true);
  });

  it("places tool calls after thinking into a tool_round segment", () => {
    const blocks: TurnContentBlock[] = [
      { type: "thinking", content: "plan" },
      { type: "tool_call_group", calls: [bashCall("1"), bashCall("2")] },
      { type: "text", content: "done" },
    ];

    const segments = buildTurnRenderSegments(blocks);
    expect(segments.map((s) => s.type)).toEqual([
      "thinking",
      "tool_round",
      "text",
    ]);
  });

  it("marks trailing text as markdown when no tool calls follow", () => {
    const blocks: TurnContentBlock[] = [
      { type: "thinking", content: "plan" },
      { type: "tool_call", call: bashCall("1") },
      { type: "text", content: "# Final answer" },
    ];

    expect(isFinalTextBlock(blocks, 2)).toBe(true);

    const segments = buildTurnRenderSegments(blocks);
    const textSegment = segments.find((s) => s.type === "text");
    expect(textSegment).toMatchObject({ markdown: true });
  });
  it("keeps the last payload of a repeated tool id and drops the extra row", () => {
    const first = bashCall("same");
    const later = { ...first, outputSummary: "out-latest" };
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: first },
      { type: "thinking", content: "next" },
      { type: "tool_call", call: later },
    ];
    expect(flattenToolBlocks(blocks)).toEqual([later]);
    const deduped = dedupeToolBlocks(blocks);
    expect(deduped).toEqual([
      { type: "tool_call", call: later },
      { type: "thinking", content: "next" },
    ]);
    expect(toolBlocksToBatches(blocks)).toEqual([
      { toolId: "bash", calls: [later] },
    ]);
  });

});

describe("re-announced model calls", () => {
  const record = (
    id: string,
    status: ToolCallRecord["status"],
    modelToolCallId: string,
  ) => ({
    ...bashCall(id),
    status,
    modelToolCallId,
    outputSummary: status === "completed" ? "done" : "",
    startedAt: "2026-01-01T00:00:00.000Z",
    endedAt: null,
    sessionId: "s",
    runId: "r",
    stepId: "step",
    category: "shell",
    mutability: "write",
  }) as unknown as ToolCallRecord;

  it("paints one row for a call recorded once as started and once as returned", () => {
    
    
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: toolCallRecordToView(record("tc_ghost", "running", "call-1")) },
      { type: "tool_call", call: toolCallRecordToView(record("tc_real", "completed", "call-1")) },
    ];

    const rows = dedupeToolBlocks(blocks);
    expect(rows).toHaveLength(1);
    expect(flattenToolBlocks(rows)).toMatchObject([
      { status: "completed", outputSummary: "done" },
    ]);
  });

  it("keeps genuinely distinct calls apart", () => {
    const blocks: TurnContentBlock[] = [
      { type: "tool_call", call: toolCallRecordToView(record("tc_a", "completed", "call-a")) },
      { type: "tool_call", call: toolCallRecordToView(record("tc_b", "completed", "call-b")) },
      { type: "tool_call", call: toolCallRecordToView(record("tc_c", "completed", "")) },
    ];

    expect(dedupeToolBlocks(blocks)).toHaveLength(3);
  });
});


describe("content-bearing tool records", () => {
  const record = (over: Record<string, unknown>): ToolCallRecord => ({
    id: "tc_read",
    sessionId: "s",
    runId: "r",
    stepId: "step",
    toolId: "file.read",
    category: "read",
    mutability: "read",
    inputSummary: '{"path":"src/a.ts"}',
    outputSummary: "",
    outputRef: { result: { path: "src/a.ts", content: "const a = 1;" } },
    status: "completed",
    startedAt: "2026-01-01T00:00:00Z",
    endedAt: "2026-01-01T00:00:01Z",
    error: null,
    ...over,
  }) as unknown as ToolCallRecord;

  it("keeps the result a read or search record carries", () => {
    expect(toolCallRecordToView(record({})).outputRef).toBeDefined();
    expect(
      toolCallRecordToView(record({ toolId: "grep.search", category: "search" })).outputRef,
    ).toBeDefined();
    
    expect(
      toolCallRecordToView(record({ toolId: "file_read" })).outputRef,
    ).toBeDefined();
    expect(
      toolCallRecordToView(record({ toolId: "mcp.some-server.read_file" })).outputRef,
    ).toBeDefined();
    
    expect(
      toolCallRecordToView(record({ toolId: "file.edit", category: "write" })).outputRef,
    ).toBeUndefined();
  });

  it("keeps the payload a slimmed frame leaves out", () => {
    const hydrated = record({
      inputRef: { path: "src/a.ts" },
      contentParts: [{ type: "text", text: "x" }],
    });
    const slim = record({ outputRef: null, inputRef: null, contentParts: undefined, status: "completed" });

    const [merged] = upsertToolCallRecord([hydrated], slim);
    expect(merged.inputRef).toEqual(hydrated.inputRef);
    expect(merged.contentParts).toEqual(hydrated.contentParts);
    expect(merged.outputRef).toBe(hydrated.outputRef);
    expect(merged.status).toBe("completed");
  });

  it("merges a live gateway record with the engine's result by model call id", () => {
    const live = record({
      id: "gateway_tool_1",
      modelToolCallId: "call-1",
      status: "running",
      inputRef: { prompt: "Inspect the repository" },
      outputRef: null,
      startedAt: "2026-01-01T00:00:00.000Z",
    });
    const engine = record({
      id: "tc_engine_1",
      modelToolCallId: "call-1",
      status: "completed",
      inputRef: null,
      outputRef: { result: "done" },
      startedAt: "2026-01-01T00:00:00.020Z",
    });
    const [merged] = upsertToolCallRecord([live], engine);
    expect(merged.id).toBe("tc_engine_1");
    expect(merged.status).toBe("completed");
    expect(merged.inputRef).toEqual({ prompt: "Inspect the repository" });
    expect(merged.outputRef).toEqual({ result: "done" });
  });

  it("does not merge a reused model call id from another run", () => {
    const live = record({
      id: "gateway_tool_1",
      modelToolCallId: "call-1",
      status: "running",
      inputRef: { prompt: "Inspect the repository" },
      outputRef: null,
      startedAt: "2026-01-01T00:00:00.000Z",
    });
    const nextRun = record({
      id: "tc_engine_2",
      runId: "run-2",
      modelToolCallId: "call-1",
      status: "completed",
      inputRef: null,
      outputRef: { result: "other" },
      startedAt: "2026-01-02T00:00:00.000Z",
    });
    const records = upsertToolCallRecord([live], nextRun);
    expect(records).toHaveLength(2);
    expect(records[1].inputRef).toBeNull();
  });

  it("does not un-settle a finished call on a late frame", () => {
    const settled = record({ status: "completed" });
    const late = record({ status: "running", outputRef: null });

    expect(upsertToolCallRecord([settled], late)[0].status).toBe("completed");
  });

  it("keeps that content when a slimmed live frame updates the row", () => {
    const hydrated = record({});
    const settled = record({ outputRef: null, status: "completed" });
    
    expect(upsertToolCallRecord([hydrated], settled)[0].outputRef).toBe(hydrated.outputRef);

    
    const rerun = record({ outputRef: null, startedAt: "2026-01-02T00:00:00Z" });
    expect(upsertToolCallRecord([hydrated], rerun)[0].outputRef).toBeNull();
  });
});
