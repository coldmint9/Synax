import { describe, expect, it } from "vitest";
import {
  applyMessageDelta,
  applyThoughtDelta,
  applyToolCall,
  EMPTY_STREAMING_BUFFERS,
  hasStreamingContent,
  isReasoningStreaming,
  hydrateLiveBlocks,
  LIVE_PENDING_PLACEHOLDER,
  LIVE_PREVIEW_OMISSION,
  liveStreamStructure,
  materializeLiveBlocks,
  materializeLiveStructure,
  sameLiveStreamStructure,
  snapshotStreamingBuffers,
} from "../streamingLiveBlocks";
import type { ToolCallRecord } from "../../../adapters/transport/agentRuntime";
import { toolCallRecordToView } from "../toolCallUtils";

const toolCall = (id: string): ToolCallRecord => ({
  id,
  sessionId: "sess-1",
  runId: "run-1",
  stepId: "step-1",
  toolId: "rg",
  category: "read",
  mutability: "read",
  inputSummary: "pattern",
  outputSummary: null,
  status: "running",
  startedAt: "2026-01-01T00:00:02.000Z",
  endedAt: null,
  error: null,
});

describe("streamingLiveBlocks", () => {
  it("ignores runtime auto-loaded skills but keeps model-initiated skill.load", () => {
    const auto = { ...toolCall("tc-auto"), toolId: "skill_load", modelToolCallId: "turn_skill_abc123" };
    const own = { ...toolCall("tc-own"), toolId: "skill.load", modelToolCallId: "toolu_own" };
    let state = applyToolCall(EMPTY_STREAMING_BUFFERS, auto);
    expect(state.pendingToolCalls).toHaveLength(0);
    state = applyToolCall(state, own);
    expect(state.pendingToolCalls.map((call) => call.id)).toEqual(["tc-own"]);
  });
  it("updates tool progress in place without duplicating the tool row", () => {
    let state = applyToolCall(EMPTY_STREAMING_BUFFERS, toolCall("progress"));
    for (let files = 1; files <= 100; files++) state = applyToolCall(state, {
      ...toolCall("progress"), execution: { phase: "executing_tool", files },
    });
    expect(state.pendingToolCalls).toHaveLength(1);
    expect(state.pendingToolCalls[0].execution?.files).toBe(100);
    expect(materializeLiveBlocks(state)).toHaveLength(1);
  });
  it("does not reopen a settled live tool row on a late start frame", () => {
    const start = { ...toolCall("late"), modelToolCallId: "call-late" };
    const settled = { ...start, status: "completed", outputSummary: "done" };
    let state = applyToolCall(EMPTY_STREAMING_BUFFERS, settled);
    state = applyToolCall(state, { ...start, status: "running" });
    expect(state.pendingToolCalls[0]?.status).toBe("completed");

    state = applyMessageDelta(state, "next");
    state = applyToolCall(state, { ...start, status: "running" });
    const blocks = snapshotStreamingBuffers(state);
    const callBlock = blocks.find((block) => block.type === "tool_call");
    expect(callBlock && "call" in callBlock ? callBlock.call.status : null).toBe(
      "completed",
    );
  });

  it("does not flash a reasoning row for split placeholder deltas", () => {
    let state = EMPTY_STREAMING_BUFFERS;
    for (const delta of [".", ".", "."]) {
      state = applyThoughtDelta(state, delta);
      expect(materializeLiveBlocks(state)).toEqual([]);
      expect(snapshotStreamingBuffers(state)).toEqual([]);
      expect(hasStreamingContent(state)).toBe(false);
    }
    state = applyThoughtDelta(state, "嗯");
    expect(materializeLiveBlocks(state)).toEqual([
      { type: "thinking", content: "...嗯" },
    ]);
  });

  it("discards placeholders at text and tool boundaries instead of attaching them to later thoughts", () => {
    let state = applyThoughtDelta(EMPTY_STREAMING_BUFFERS, "...");
    state = applyMessageDelta(state, "Answer");
    state = applyThoughtDelta(state, "……");
    state = applyToolCall(state, toolCall("tc-1"));
    state = applyThoughtDelta(state, "检查");
    const blocks = snapshotStreamingBuffers(state);
    expect(blocks.map((block) => block.type)).toEqual([
      "text",
      "tool_call",
      "thinking",
    ]);
    expect(blocks.at(-1)).toEqual({ type: "thinking", content: "检查" });
  });

  it("interleaves thinking, body text, and tool calls in order", () => {
    let state = applyThoughtDelta(
      {
        blocks: [],
        pendingThinking: "",
        pendingText: "",
        pendingToolCalls: [],
      },
      "plan",
    );
    state = applyMessageDelta(state, "I will inspect the file.");
    state = applyToolCall(state, toolCall("tc-1"));
    state = applyThoughtDelta(state, "next");
    state = applyMessageDelta(state, "Done.");

    const blocks = materializeLiveBlocks(state);
    expect(blocks.map((b) => b.type)).toEqual([
      "thinking",
      "text",
      "tool_call",
      "thinking",
      "text",
    ]);
  });

  it("snapshots flushed blocks when a step completes", () => {
    let state = applyThoughtDelta(
      {
        blocks: [],
        pendingThinking: "",
        pendingText: "",
        pendingToolCalls: [],
      },
      "plan",
    );
    state = applyToolCall(state, toolCall("tc-1"));
    state = applyMessageDelta(state, "status");

    const snapshot = snapshotStreamingBuffers(state);
    expect(snapshot.map((b) => b.type)).toEqual([
      "thinking",
      "tool_call",
      "text",
    ]);
  });

  it("reports reasoning only while its delta is still un-flushed", () => {
    let state = applyThoughtDelta(EMPTY_STREAMING_BUFFERS, "先确认结构。");
    expect(isReasoningStreaming(state)).toBe(true);

    
    state = applyMessageDelta(state, "我先说一句正文。");
    expect(isReasoningStreaming(state)).toBe(false);
    expect(
      materializeLiveBlocks(state).some((block) => block.type === "thinking"),
    ).toBe(true);

    
    state = applyThoughtDelta(state, "继续推演画面。");
    expect(isReasoningStreaming(state)).toBe(true);
    state = applyToolCall(state, toolCall("after-thought"));
    expect(isReasoningStreaming(state)).toBe(false);
  });

  it("keeps a placeholder-only reasoning stream out of the status line", () => {
    let state = applyThoughtDelta(EMPTY_STREAMING_BUFFERS, "...");
    expect(isReasoningStreaming(state)).toBe(false);
    state = applyThoughtDelta(state, "…");
    expect(isReasoningStreaming(state)).toBe(false);
  });

  it("does not treat whitespace-only text as visible streaming content", () => {
    const state = applyMessageDelta(EMPTY_STREAMING_BUFFERS, " \n\t");
    expect(hasStreamingContent(state)).toBe(false);
    expect(materializeLiveBlocks(state)).toEqual([]);
    expect(snapshotStreamingBuffers(state)).toEqual([]);
  });
});

it('retains complete Unicode text across long live packets', () => {
  const text = '漢🙂'.repeat(40000);
  const state = applyMessageDelta(EMPTY_STREAMING_BUFFERS, text);
  expect(state.pendingText).toBe(text);
  expect(materializeLiveBlocks(state)).toEqual([{ type: 'text', content: text }]);
});

it('bounds a live reply that runs past the preview ceiling', () => {
  const chunk = 'x'.repeat(20_000);
  let state = EMPTY_STREAMING_BUFFERS;
  for (let index = 0; index < 20; index += 1)
    state = applyMessageDelta(state, chunk);

  expect(state.pendingText.length).toBeLessThan(300_000);
  expect(state.pendingText.startsWith(LIVE_PREVIEW_OMISSION)).toBe(true);
  expect(state.pendingText.endsWith('x'.repeat(1_000))).toBe(true);
});

it('never splits a surrogate pair at the preview ceiling', () => {
  const chunk = '漢🙂';
  let state = EMPTY_STREAMING_BUFFERS;
  for (let index = 0; index < 80_000; index += 1)
    state = applyMessageDelta(state, chunk);

  const body = state.pendingText.slice(LIVE_PREVIEW_OMISSION.length);
  expect(body.charCodeAt(0) >= 0xdc00 && body.charCodeAt(0) <= 0xdfff).toBe(false);
  expect(body).not.toContain('\uFFFD');
  expect(body.length % 2 === 0 || body.codePointAt(0) !== undefined).toBe(true);
});

it('collapses the oldest live blocks instead of growing without limit', () => {
  let state = EMPTY_STREAMING_BUFFERS;
  for (let index = 0; index < 60; index += 1) {
    state = applyThoughtDelta(state, `思路${index}`);
    state = applyMessageDelta(state, `回答${index}`);
  }
  const blocks = snapshotStreamingBuffers(state);

  expect(blocks.length).toBeLessThanOrEqual(64);
  expect(blocks[0]).toEqual({ type: 'text', content: LIVE_PREVIEW_OMISSION });
  
  expect(blocks.at(-1)).toMatchObject({ type: 'text' });
});

it("keeps live structure stable across token deltas and hydrates placeholders", () => {
  let state = applyThoughtDelta(EMPTY_STREAMING_BUFFERS, "思路");
  const first = liveStreamStructure(state);
  state = applyThoughtDelta(state, "还在继续");
  const second = liveStreamStructure(state);
  expect(sameLiveStreamStructure(first, second)).toBe(true);

  const structured = materializeLiveStructure(second);
  expect(structured).toEqual([
    { type: "thinking", content: LIVE_PENDING_PLACEHOLDER },
  ]);
  expect(
    hydrateLiveBlocks(structured, {
      pendingThinking: state.pendingThinking,
      pendingText: state.pendingText,
    }),
  ).toEqual([{ type: "thinking", content: state.pendingThinking }]);

  const withText = liveStreamStructure(applyMessageDelta(state, "回答"));
  expect(sameLiveStreamStructure(second, withText)).toBe(false);
  expect(withText.hasText).toBe(true);
});

it("does not remount a flushed tool id after a thought boundary", () => {
  let state = applyToolCall(EMPTY_STREAMING_BUFFERS, toolCall("bash-1"));
  state = applyThoughtDelta(state, "reasoning about the next step");
  expect(state.pendingToolCalls).toHaveLength(0);
  expect(state.blocks.some((block) => block.type === "tool_call")).toBe(true);
  state = applyToolCall(state, toolCall("bash-1"));
  const ids = materializeLiveBlocks(state).flatMap((block) =>
    block.type === "tool_call"
      ? [block.call.id]
      : block.type === "tool_call_group"
        ? block.calls.map((call) => call.id)
        : [],
  );
  expect(ids.filter((id) => id === "bash-1")).toHaveLength(1);
});

it("drops pending tool calls that already live in flushed blocks", () => {
  const record = toolCall("dup");
  const state = {
    ...EMPTY_STREAMING_BUFFERS,
    blocks: [{ type: "tool_call" as const, call: toolCallRecordToView(record) }],
    pendingToolCalls: [record],
  };
  const ids = materializeLiveBlocks(state).flatMap((block) =>
    block.type === "tool_call"
      ? [block.call.id]
      : block.type === "tool_call_group"
        ? block.calls.map((call) => call.id)
        : [],
  );
  expect(ids).toEqual(["dup"]);
});

describe("re-announced model calls", () => {
  it("replaces the earlier announcement instead of appending a second row", () => {
    
    
    const announced = { ...toolCall("tc_announced"), modelToolCallId: "call-1" };
    const repeated = { ...toolCall("tc_repeated"), modelToolCallId: "call-1" };
    const settled = {
      ...repeated,
      status: "completed" as const,
      outputSummary: "done",
      endedAt: "2026-01-01T00:00:03.000Z",
    };

    let state = applyToolCall(EMPTY_STREAMING_BUFFERS, announced);
    state = applyToolCall(state, repeated);
    expect(state.pendingToolCalls).toHaveLength(1);

    state = applyToolCall(state, settled);
    expect(state.pendingToolCalls).toHaveLength(1);
    expect(state.pendingToolCalls[0]).toMatchObject({ id: "tc_repeated", status: "completed" });
    expect(materializeLiveBlocks(state)).toHaveLength(1);
  });
});
