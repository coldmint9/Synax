import type { ToolCallRecord } from "../../adapters/transport/agentRuntime";
import type { ToolCallView, TurnContentBlock } from "./buildInterleavedTurns";
import {
  isSubagentDelegationCall,
  readSubagentCallTask,
  subagentChildIdOf,
} from "./subagentCallMatch";
import { canonicalToolId } from "./toolCallPresentation";
import { keepsToolOutputRef } from "./toolOutputView";

const callViews = new WeakMap<ToolCallRecord, ToolCallView>();








function keepsRecordOutput(tc: ToolCallRecord): boolean {
  const toolId = canonicalToolId(tc.toolId);
  return (
    toolId === "webSearch" ||
    toolId === "subagent.lifecycle" ||
    toolId === "bash" ||
    tc.category === "shell" ||
    
    
    tc.category === "read" ||
    tc.category === "search" ||
    keepsToolOutputRef(toolId)
  );
}
export function toolCallRecordToView(tc: ToolCallRecord): ToolCallView {
  const cached = callViews.get(tc);
  if (cached) return cached;
  
  const delegation = isSubagentDelegationCall(tc);
  const view: ToolCallView = {
    id: tc.id,
    ...(tc.modelToolCallId ? { modelToolCallId: tc.modelToolCallId } : {}),
    execution: tc.execution,
    contentParts: tc.contentParts,
    ...(keepsRecordOutput(tc) ? { outputRef: tc.outputRef } : {}),
    ...(delegation
      ? {
          childSessionId: subagentChildIdOf(tc) ?? undefined,
          startedAt: tc.startedAt,
          subagent: readSubagentCallTask(tc.inputRef),
        }
      : {}),
    toolId: tc.toolId,
    inputSummary: tc.inputSummary ?? "",
    outputSummary: tc.outputSummary ?? tc.error ?? "",
    status: tc.status,
    category: tc.category,
    duration: tc.endedAt ? formatToolDuration(tc.execution?.startedAt ?? tc.startedAt, tc.endedAt) : null,
    mutability: tc.mutability,
  };
  callViews.set(tc, view);
  return view;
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










export function upsertToolCallRecord(
  records: readonly ToolCallRecord[],
  next: ToolCallRecord,
): ToolCallRecord[] {
  
  
  
  const sameModelCallScope = (record: ToolCallRecord): boolean =>
    Boolean(next.modelToolCallId) &&
    record.modelToolCallId === next.modelToolCallId &&
    record.sessionId === next.sessionId &&
    record.runId === next.runId &&
    (record.stepId === next.stepId || !record.stepId || !next.stepId);
  const index = records.findIndex(
    (record) => record.id === next.id || sameModelCallScope(record),
  );
  if (index < 0) return [...records, next];
  const previous = records[index];
  const sameAttempt =
    previous.id !== next.id && sameModelCallScope(previous);
  if (previous.startedAt !== next.startedAt && !sameAttempt) {
    const copy = [...records];
    copy[index] = next;
    return copy;
  }
  if (TERMINAL_TOOL_STATUSES.has(previous.status) && !TERMINAL_TOOL_STATUSES.has(next.status))
    return records as ToolCallRecord[];
  const merged: ToolCallRecord = {
    ...next,
    ...(next.outputRef == null && previous.outputRef != null ? { outputRef: previous.outputRef } : {}),
    ...(next.inputRef == null && previous.inputRef != null ? { inputRef: previous.inputRef } : {}),
    ...(next.contentParts == null && previous.contentParts != null
      ? { contentParts: previous.contentParts }
      : {}),
  };
  const copy = [...records];
  copy[index] = merged;
  return copy;
}


/** Identifies skill loads injected by the runtime at the start of a turn. */
export function isRuntimeSkillLoad(
  call: { toolId: string; modelToolCallId?: string | null },
): boolean {
  return (
    Boolean(call.modelToolCallId?.startsWith("turn_skill_")) &&
    canonicalToolId(call.toolId) === "skill.load"
  );
}


export function formatToolDuration(startedAt: string, endedAt: string): string | null {
  const ms = new Date(endedAt).getTime() - new Date(startedAt).getTime();
  if (!Number.isFinite(ms) || ms <= 10_000) return null;
  return `${(ms / 1000).toFixed(1)}s`;
}










function callIdentity(call: ToolCallView): string {
  return call.modelToolCallId ? `call:${call.modelToolCallId}` : `record:${call.id}`;
}


export function uniqueToolCalls(calls: readonly ToolCallView[]): ToolCallView[] {
  const last = new Map<string, ToolCallView>();
  const order: string[] = [];
  for (const call of calls) {
    const key = callIdentity(call);
    if (!last.has(key)) order.push(key);
    last.set(key, call);
  }
  return order.map((key) => last.get(key)!);
}


export function dedupeToolBlocks(
  blocks: readonly TurnContentBlock[],
): TurnContentBlock[] {
  const last = new Map<string, ToolCallView>();
  for (const block of blocks) {
    if (block.type === "tool_call") last.set(callIdentity(block.call), block.call);
    if (block.type === "tool_call_group") {
      for (const call of block.calls) last.set(callIdentity(call), call);
    }
  }
  if (last.size === 0) return blocks as TurnContentBlock[];
  const seen = new Set<string>();
  const next: TurnContentBlock[] = [];
  for (const block of blocks) {
    if (block.type === "tool_call") {
      const key = callIdentity(block.call);
      if (seen.has(key)) continue;
      seen.add(key);
      next.push({ ...block, call: last.get(key)! });
      continue;
    }
    if (block.type === "tool_call_group") {
      const calls: ToolCallView[] = [];
      for (const call of block.calls) {
        const key = callIdentity(call);
        if (seen.has(key)) continue;
        seen.add(key);
        calls.push(last.get(key)!);
      }
      if (calls.length === 1) next.push({ type: "tool_call", call: calls[0] });
      else if (calls.length > 1) next.push({ ...block, calls });
      continue;
    }
    next.push(block);
  }
  return next;
}

export function flattenToolBlocks(
  blocks: readonly TurnContentBlock[],
): ToolCallView[] {
  const calls: ToolCallView[] = [];
  for (const block of blocks) {
    if (block.type === "tool_call") calls.push(block.call);
    if (block.type === "tool_call_group") calls.push(...block.calls);
  }
  return uniqueToolCalls(calls);
}

export function isToolBlock(block: TurnContentBlock): boolean {
  return block.type === "tool_call" || block.type === "tool_call_group";
}

export interface ToolCallBatch {
  toolId: string;
  calls: ToolCallView[];
}

function splitParallelGroupByToolId(calls: ToolCallView[]): ToolCallBatch[] {
  const batches: ToolCallBatch[] = [];
  for (const call of calls) {
    const last = batches[batches.length - 1];
    if (last && last.toolId === call.toolId) {
      last.calls.push(call);
    } else {
      batches.push({ toolId: call.toolId, calls: [call] });
    }
  }
  return batches;
}


export function toolBlocksToBatches(
  blocks: readonly TurnContentBlock[],
): ToolCallBatch[] {
  const batches: ToolCallBatch[] = [];
  for (const block of dedupeToolBlocks(blocks)) {
    if (block.type === "tool_call") {
      batches.push({ toolId: block.call.toolId, calls: [block.call] });
    } else if (block.type === "tool_call_group") {
      batches.push(...splitParallelGroupByToolId(block.calls));
    }
  }
  return batches;
}

export function isFinalTextBlock(
  blocks: readonly TurnContentBlock[],
  index: number,
): boolean {
  if (blocks[index]?.type !== "text") return false;
  for (let j = index + 1; j < blocks.length; j++) {
    if (isToolBlock(blocks[j])) return false;
  }
  return true;
}

export type TurnRenderSegment =
  | Extract<TurnContentBlock, { type: "git_merge" }>
  | Extract<TurnContentBlock, { type: "visualization" }>
  | Extract<TurnContentBlock, { type: "media" }>
  | Extract<TurnContentBlock, { type: "sources" }>
  | { type: "thinking"; content: string }
  | { type: "tool_round"; toolBlocks: TurnContentBlock[] }
  | { type: "text"; content: string; markdown: boolean }
  | {
      type: "sub_session";
      session: import("../../adapters/transport/agentRuntime").AgentSession;
    }
  | {
      type: "sub_session_pending";
      card: import("./subagentCallMatch").PendingSubagentCard;
    }
  | {
      type: "context_compacted";
      originalTokens: number;
      compressedTokens: number;
      messageCount: number;
    };

export function buildTurnRenderSegments(
  blocks: readonly TurnContentBlock[],
): TurnRenderSegment[] {
  const segments: TurnRenderSegment[] = [];
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];

    if (block.type === "media" || block.type === "visualization" || block.type === "git_merge") {
      segments.push(block);
      i++;
      continue;
    }

    if (block.type === "sources") {
      segments.push(block);
      i++;
      continue;
    }

    if (block.type === "thinking") {
      segments.push({ type: "thinking", content: block.content });
      i++;
      const toolBlocks: TurnContentBlock[] = [];
      while (i < blocks.length && isToolBlock(blocks[i])) {
        toolBlocks.push(blocks[i]);
        i++;
      }
      if (toolBlocks.length > 0) {
        segments.push({ type: "tool_round", toolBlocks });
      }
      continue;
    }

    if (isToolBlock(block)) {
      const toolBlocks: TurnContentBlock[] = [];
      while (i < blocks.length && isToolBlock(blocks[i])) {
        toolBlocks.push(blocks[i]);
        i++;
      }
      segments.push({ type: "tool_round", toolBlocks });
      continue;
    }

    if (block.type === "text") {
      segments.push({
        type: "text",
        content: block.content,
        markdown: isFinalTextBlock(blocks, i),
      });
      i++;
      continue;
    }

    if (block.type === "sub_session") {
      segments.push({ type: "sub_session", session: block.session });
      i++;
      continue;
    }

    if (block.type === "sub_session_pending") {
      segments.push({ type: "sub_session_pending", card: block.card });
      i++;
      continue;
    }

    if (block.type === "context_compacted") {
      segments.push({
        type: "context_compacted",
        originalTokens: block.originalTokens,
        compressedTokens: block.compressedTokens,
        messageCount: block.messageCount,
      });
      i++;
      continue;
    }

    i++;
  }

  return segments;
}
