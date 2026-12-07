import type { ToolCallRecord } from "../../adapters/transport/agentRuntime";
import type { TurnContentBlock } from "./buildInterleavedTurns";
import { isRuntimeSkillLoad, toolCallRecordToView } from "./toolCallUtils";
import { hasDisplayableReasoning } from "./activityText";

export interface StreamingLiveBuffers {
  blocks: TurnContentBlock[];
  pendingThinking: string;
  pendingText: string;
  pendingToolCalls: ToolCallRecord[];
}

export const EMPTY_STREAMING_BUFFERS: StreamingLiveBuffers = {
  blocks: [],
  pendingThinking: "",
  pendingText: "",
  pendingToolCalls: [],
};









export function isStreamingLiveEmpty(state: StreamingLiveBuffers): boolean {
  return (
    state.blocks.length === 0 &&
    state.pendingToolCalls.length === 0 &&
    !state.pendingText.trim() &&
    !hasDisplayableReasoning(state.pendingThinking)
  );
}

const LIVE_TEXT_CHARS = 64 * 1024;

const LIVE_REPLY_CHARS = 256 * 1024;





const LIVE_BLOCK_LIMIT = 64;
export const LIVE_PREVIEW_OMISSION =
  "[Earlier live preview omitted; final message is retained]\n";









const tailWithin = (text: string, limit: number) => {
  if (text.length <= limit) return text;
  let start = text.length - limit;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return LIVE_PREVIEW_OMISSION + text.slice(start);
};

const boundedText = (text: string) => tailWithin(text, LIVE_TEXT_CHARS);


function appendBlocks(
  blocks: TurnContentBlock[],
  added: TurnContentBlock[],
): TurnContentBlock[] {
  const next = [...blocks, ...added];
  if (next.length <= LIVE_BLOCK_LIMIT) return next;
  const kept = next.slice(next.length - LIVE_BLOCK_LIMIT);
  const head = kept[0];
  if (head?.type === "text" && head.content.startsWith(LIVE_PREVIEW_OMISSION))
    return kept;
  return [{ type: "text", content: LIVE_PREVIEW_OMISSION }, ...kept.slice(1)];
}








export function isReasoningStreaming(state: StreamingLiveBuffers): boolean {
  return hasDisplayableReasoning(state.pendingThinking);
}









function sameCall(
  a: { id: string; modelToolCallId?: string | null },
  b: { id: string; modelToolCallId?: string | null },
): boolean {
  if (a.modelToolCallId && b.modelToolCallId)
    return a.modelToolCallId === b.modelToolCallId;
  return a.id === b.id;
}

function callIdentity(call: { id: string; modelToolCallId?: string | null }): string {
  return call.modelToolCallId ? `call:${call.modelToolCallId}` : `record:${call.id}`;
}

export function toolCallsToBlocks(toolCalls: readonly ToolCallRecord[]): TurnContentBlock[] {
  if (toolCalls.length === 0) return [];
  const views = toolCalls.map(toolCallRecordToView);
  if (views.length === 1) return [{ type: "tool_call", call: views[0] }];
  return [{ type: "tool_call_group", calls: views }];
}

function flushThinking(state: StreamingLiveBuffers): StreamingLiveBuffers {
  if (!state.pendingThinking) return state;
  if (!hasDisplayableReasoning(state.pendingThinking))
    return { ...state, pendingThinking: "" };
  return {
    ...state,
    blocks: appendBlocks(state.blocks, [
      { type: "thinking", content: state.pendingThinking },
    ]),
    pendingThinking: "",
  };
}

function flushText(state: StreamingLiveBuffers): StreamingLiveBuffers {
  if (!state.pendingText.trim()) return state;
  return {
    ...state,
    blocks: appendBlocks(state.blocks, [
      { type: "text", content: state.pendingText },
    ]),
    pendingText: "",
  };
}

function flushToolCalls(state: StreamingLiveBuffers): StreamingLiveBuffers {
  if (state.pendingToolCalls.length === 0) return state;
  return {
    ...state,
    blocks: appendBlocks(state.blocks, toolCallsToBlocks(state.pendingToolCalls)),
    pendingToolCalls: [],
  };
}


function replaceStoredToolCall(
  blocks: TurnContentBlock[],
  toolCall: ToolCallRecord,
): TurnContentBlock[] | null {
  let changed = false;
  const view = toolCallRecordToView(toolCall);
  const settled = (call: { status: string }) =>
    isTerminalToolStatus(call.status) && !isTerminalToolStatus(view.status);
  const next = blocks.map((block) => {
    if (block.type === "tool_call" && sameCall(block.call, toolCall)) {
      if (settled(block.call)) return block;
      changed = true;
      return { ...block, call: view };
    }
    if (block.type === "tool_call_group" && block.calls.some((call) => sameCall(call, toolCall))) {
      let replaced = false;
      const calls = block.calls.map((call) => {
        if (!sameCall(call, toolCall) || settled(call)) return call;
        replaced = true;
        return view;
      });
      if (!replaced) return block;
      changed = true;
      return { ...block, calls };
    }
    return block;
  });
  return changed ? next : null;
}

function storedToolCallIds(blocks: readonly TurnContentBlock[]): Set<string> {
  const ids = new Set<string>();
  for (const block of blocks) {
    if (block.type === "tool_call") ids.add(callIdentity(block.call));
    if (block.type === "tool_call_group") {
      for (const call of block.calls) ids.add(callIdentity(call));
    }
  }
  return ids;
}

export function applyThoughtDelta(
  state: StreamingLiveBuffers,
  delta: string,
): StreamingLiveBuffers {
  if (!delta) return state;
  let next = flushText(state);
  if (next.pendingToolCalls.length > 0) {
    next = flushToolCalls(next);
  }
  return { ...next, pendingThinking: boundedText(next.pendingThinking + delta) };
}

export function applyMessageDelta(
  state: StreamingLiveBuffers,
  delta: string,
): StreamingLiveBuffers {
  if (!delta) return state;
  let next = flushToolCalls(state);
  next = flushThinking(next);
  
  return { ...next, pendingText: tailWithin(next.pendingText + delta, LIVE_REPLY_CHARS) };
}


const TERMINAL_TOOL_STATUSES = new Set([
  "completed",
  "failed",
  "denied",
  "cancelled",
  "blocked",
  "interrupted",
  "compacted",
]);

function isTerminalToolStatus(status: string): boolean {
  return TERMINAL_TOOL_STATUSES.has(status);
}

export function applyToolCall(
  state: StreamingLiveBuffers,
  toolCall: ToolCallRecord,
): StreamingLiveBuffers {
  if (isRuntimeSkillLoad(toolCall)) return state;
  let next = state;
  next = flushThinking(next);
  if (next.pendingText.trim()) next = flushText(next);
  const pending = next.pendingToolCalls.find(call => sameCall(call, toolCall));
  if (pending) {
    if (isTerminalToolStatus(pending.status) && !isTerminalToolStatus(toolCall.status))
      return next;
    return { ...next, pendingToolCalls: next.pendingToolCalls.map(call => sameCall(call, toolCall) ? toolCall : call) };
  }
  
  
  const replaced = replaceStoredToolCall(next.blocks, toolCall);
  if (replaced) return { ...next, blocks: replaced };
  return {
    ...next,
    pendingToolCalls: [...next.pendingToolCalls.slice(-31), toolCall],
  };
}

export function applyToolResult(
  state: StreamingLiveBuffers,
  toolCall: ToolCallRecord,
): StreamingLiveBuffers {
  if (state.pendingToolCalls.some(call => sameCall(call, toolCall))) {
    return { ...state, pendingToolCalls: state.pendingToolCalls.map(call => sameCall(call, toolCall) ? toolCall : call) };
  }
  
  const blocks = replaceStoredToolCall(state.blocks, toolCall);
  return blocks ? { ...state, blocks } : state;
}

export function snapshotStreamingBuffers(
  state: StreamingLiveBuffers,
): TurnContentBlock[] {
  let next = flushThinking(state);
  next = flushText(next);
  next = flushToolCalls(next);
  return next.blocks;
}

export function hasStreamingText(state: StreamingLiveBuffers): boolean {
  return (
    state.blocks.some(
      (block) => block.type === "text" && Boolean(block.content.trim()),
    ) || Boolean(state.pendingText.trim())
  );
}

export function hasStreamingContent(state: StreamingLiveBuffers): boolean {
  return (
    state.blocks.length > 0 ||
    hasDisplayableReasoning(state.pendingThinking) ||
    Boolean(state.pendingText.trim()) ||
    state.pendingToolCalls.length > 0
  );
}

export function materializeLiveBlocks(
  state: StreamingLiveBuffers,
): TurnContentBlock[] {
  const blocks = [...state.blocks];
  if (hasDisplayableReasoning(state.pendingThinking)) {
    blocks.push({ type: "thinking", content: state.pendingThinking });
  }
  if (state.pendingToolCalls.length > 0) {
    const stored = storedToolCallIds(blocks);
    const pending = stored.size
      ? state.pendingToolCalls.filter((call) => !stored.has(callIdentity(call)))
      : state.pendingToolCalls;
    if (pending.length > 0) blocks.push(...toolCallsToBlocks(pending));
  }
  if (state.pendingText.trim()) {
    blocks.push({ type: "text", content: state.pendingText });
  }
  return blocks;
}


export const LIVE_PENDING_PLACEHOLDER = "\u200c";

export interface LiveStreamPending {
  pendingThinking: string;
  pendingText: string;
}

export interface LiveStreamStructure {
  blocks: TurnContentBlock[];
  pendingToolCalls: ToolCallRecord[];
  hasThinking: boolean;
  hasText: boolean;
}

export const EMPTY_LIVE_STRUCTURE: LiveStreamStructure = {
  blocks: EMPTY_STREAMING_BUFFERS.blocks,
  pendingToolCalls: EMPTY_STREAMING_BUFFERS.pendingToolCalls,
  hasThinking: false,
  hasText: false,
};

export function liveStreamStructure(state: StreamingLiveBuffers): LiveStreamStructure {
  return {
    blocks: state.blocks,
    pendingToolCalls: state.pendingToolCalls,
    hasThinking: isReasoningStreaming(state),
    hasText: Boolean(state.pendingText.trim()),
  };
}

export function sameLiveStreamStructure(
  a: LiveStreamStructure,
  b: LiveStreamStructure,
): boolean {
  return (
    a.blocks === b.blocks &&
    a.pendingToolCalls === b.pendingToolCalls &&
    a.hasThinking === b.hasThinking &&
    a.hasText === b.hasText
  );
}





export function materializeLiveStructure(
  structure: LiveStreamStructure,
  pendingToolBlocks: readonly TurnContentBlock[] = toolCallsToBlocks(
    structure.pendingToolCalls,
  ),
): TurnContentBlock[] {
  const blocks = [...structure.blocks];
  if (structure.hasThinking) {
    blocks.push({ type: "thinking", content: LIVE_PENDING_PLACEHOLDER });
  }
  if (pendingToolBlocks.length > 0) {
    const stored = storedToolCallIds(blocks);
    if (stored.size === 0) {
      blocks.push(...pendingToolBlocks);
    } else {
      const fresh: TurnContentBlock[] = [];
      for (const block of pendingToolBlocks) {
        if (block.type === "tool_call") {
          if (!stored.has(callIdentity(block.call))) fresh.push(block);
          continue;
        }
        if (block.type === "tool_call_group") {
          const calls = block.calls.filter((call) => !stored.has(callIdentity(call)));
          if (calls.length === 1) fresh.push({ type: "tool_call", call: calls[0] });
          else if (calls.length > 1) fresh.push({ ...block, calls });
          continue;
        }
        fresh.push(block);
      }
      if (fresh.length > 0) blocks.push(...fresh);
    }
  }
  if (structure.hasText) {
    blocks.push({ type: "text", content: LIVE_PENDING_PLACEHOLDER });
  }
  return blocks;
}

export function blocksHaveLivePending(
  blocks: readonly TurnContentBlock[],
): boolean {
  return blocks.some(
    (block) =>
      (block.type === "text" || block.type === "thinking") &&
      block.content === LIVE_PENDING_PLACEHOLDER,
  );
}

export function hydrateLiveBlocks(
  blocks: readonly TurnContentBlock[],
  pending: LiveStreamPending | null | undefined,
): readonly TurnContentBlock[] {
  if (!pending) return blocks;
  let changed = false;
  const next = blocks.map((block) => {
    if (block.type === "thinking" && block.content === LIVE_PENDING_PLACEHOLDER) {
      changed = true;
      return { ...block, content: pending.pendingThinking };
    }
    if (block.type === "text" && block.content === LIVE_PENDING_PLACEHOLDER) {
      changed = true;
      return { ...block, content: pending.pendingText };
    }
    return block;
  });
  return changed ? next : blocks;
}
