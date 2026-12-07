import { visualizationReplyParts } from "./visualizationTranscript";
import { gitMergeReplyParts, type GitMergeReplyPart } from "./gitMergeTranscript";
import type { InlineVisualizationReference } from "./visualizationTranscript";
import type { RuntimeContentPart } from "../../adapters/transport/runtimeMedia";
import { hasDisplayableReasoning } from "./activityText";
import { isRuntimeSkillLoad, toolCallRecordToView } from "./toolCallUtils";
import {
  hoistSubagentCards,
  subagentCardTarget,
  type PendingSubagentCard,
  type SubagentCallTask,
} from "./subagentCallMatch";
import type {
  AgentRunStep,
  AgentRuntimeMessage,
  AgentSession,
  ToolCallRecord,
} from "../../adapters/transport/agentRuntime";

export interface ToolCallView {
  execution?: ToolCallRecord["execution"];
  outputRef?: unknown;
  
  childSessionId?: string;
  
  startedAt?: string;
  
  subagent?: SubagentCallTask;
  contentParts?: RuntimeContentPart[];
  id: string;
  
  modelToolCallId?: string | null;
  toolId: string;
  inputSummary: string;
  outputSummary: string;
  status: string;
  category: string;
  duration: string | null;
  mutability: string;
}

export type TurnContentBlock =
  | Extract<GitMergeReplyPart, { type: "git_merge" }>
  | {
      type: "visualization";
      reference: InlineVisualizationReference;
      messageId?: string;
    }
  | { type: "media"; parts: RuntimeContentPart[]; messageId?: string }
  | { type: "text"; content: string; messageId?: string }
  | { type: "thinking"; content: string }
  | {
      type: "sources";
      messageId?: string;
      sources: Array<{ id: string; url: string; title?: string }>;
    }
  | { type: "tool_call"; call: ToolCallView }
  | { type: "tool_call_group"; calls: ToolCallView[] }
  | { type: "sub_session"; session: AgentSession }
  
  | { type: "sub_session_pending"; card: PendingSubagentCard }
  | {
      type: "context_compacted";
      originalTokens: number;
      compressedTokens: number;
      messageCount: number;
    };

export interface InterleavedTurn {
  stepId: string;
  
  startedAt: string;
  index: number;
  status: string;
  duration: string | null;
  
  completedAt: string | null;
  
  blocks: readonly TurnContentBlock[];
}

function computeDuration(step: AgentRunStep): string | null {
  if (!step.completedAt) return null;
  const ms =
    new Date(step.completedAt).getTime() - new Date(step.startedAt).getTime();
  if (ms < 1000) return `${ms}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

function groupParallelToolCalls(
  blocks: TurnContentBlock[],
): TurnContentBlock[] {
  const result: TurnContentBlock[] = [];
  let i = 0;
  while (i < blocks.length) {
    const block = blocks[i];
    if (block.type === "tool_call") {
      const group: ToolCallView[] = [block.call];
      let j = i + 1;
      while (j < blocks.length && blocks[j].type === "tool_call") {
        group.push(
          (blocks[j] as { type: "tool_call"; call: ToolCallView }).call,
        );
        j++;
      }
      if (group.length > 1) {
        result.push({ type: "tool_call_group", calls: group });
      } else {
        result.push(block);
      }
      i = j;
    } else {
      result.push(block);
      i++;
    }
  }
  return result;
}

function mergeConsecutiveBlocks(
  blocks: TurnContentBlock[],
): TurnContentBlock[] {
  const result: TurnContentBlock[] = [];
  for (const block of blocks) {
    const prev = result[result.length - 1];
    if (
      block.type === "text" &&
      prev?.type === "text" &&
      block.messageId === prev.messageId
    ) {
      result[result.length - 1] = {
        ...prev,
        type: "text",
        content: prev.content + "\n" + block.content,
      };
    } else if (block.type === "thinking" && prev?.type === "thinking") {
      result[result.length - 1] = {
        type: "thinking",
        content: prev.content + "\n" + block.content,
      };
    } else {
      result.push(block);
    }
  }
  return result;
}

export function buildInterleavedTurns(
  steps: AgentRunStep[],
  toolCallRecords: ToolCallRecord[],
  messages: AgentRuntimeMessage[],
  childSessions?: AgentSession[],
): InterleavedTurn[] {
  const sorted = [...steps].sort((a, b) => a.index - b.index);
  const lastStepByRun = new Map(sorted.map((step) => [step.runId, step.id]));
  
  const renderedChildIds = new Set<string>();

  const messagesByStep = new Map<string, AgentRuntimeMessage[]>();
  
  const uniqueMessages = new Map<string, AgentRuntimeMessage>();
  for (const message of messages) uniqueMessages.set(message.id, message);
  
  const assistantByStep = new Map<string, AgentRuntimeMessage>();
  for (const [id, message] of uniqueMessages) {
    const thinking = message.metadata?.type === "thinking" || message.metadata?.kind === "thought" ||
      (typeof message.metadata?.thought === "string" && !message.content.trim() && !message.contentParts?.length);
    if (message.role !== "assistant" || thinking || !message.stepId) continue;
    const key = `${message.runId ?? ""}:${message.stepId}`;
    const previous = assistantByStep.get(key);
    if (!previous) {
      assistantByStep.set(key, message);
      continue;
    }
    const previousPartial = Boolean(previous.metadata.partial);
    const currentPartial = Boolean(message.metadata.partial);
    const currentWins = previousPartial !== currentPartial
      ? previousPartial
      : new Date(message.createdAt).getTime() >= new Date(previous.createdAt).getTime();
    if (currentWins) {
      uniqueMessages.delete(previous.id);
      assistantByStep.set(key, message);
    } else {
      uniqueMessages.delete(id);
    }
  }
  for (const message of uniqueMessages.values()) {
    
    if (
      ["artifact_publisher", "artifact_request", "artifact_job", "command_completion"].includes(
        String(message.metadata?.source),
      )
    )
      continue;
    if (message.role !== "assistant") continue;
    
    const stepId =
      message.stepId ??
      (message.runId ? lastStepByRun.get(message.runId) : null);
    if (!stepId) continue;
    const bucket = messagesByStep.get(stepId);
    if (bucket) bucket.push(message);
    else messagesByStep.set(stepId, [message]);
  }

  const toolCallsByStep = new Map<string, ToolCallRecord[]>();
  const uniqueToolCalls = new Map<string, ToolCallRecord>();
  for (const toolCall of toolCallRecords)
    uniqueToolCalls.set(toolCall.id, toolCall);
  for (const toolCall of uniqueToolCalls.values()) {
    if (!toolCall.stepId) continue;
    const bucket = toolCallsByStep.get(toolCall.stepId);
    if (bucket) bucket.push(toolCall);
    else toolCallsByStep.set(toolCall.stepId, [toolCall]);
  }

  return sorted.map((step) => {
    const items: Array<{ timestamp: number; block: TurnContentBlock }> = [];

    const stepMessages = messagesByStep.get(step.id) ?? [];
    for (const original of stepMessages) {
      const msg = original;
      const timestamp = new Date(msg.createdAt).getTime();
      if (msg.contentParts?.some((part) => part.type !== "text"))
        items.push({
          timestamp,
          block: { type: "media", parts: msg.contentParts, messageId: msg.id },
        });

      const isThinking =
        msg.metadata?.type === "thinking" || msg.metadata?.kind === "thought";
      if (isThinking) {
        if (hasDisplayableReasoning(msg.content))
          items.push({
            timestamp,
            block: { type: "thinking", content: msg.content },
          });
        continue;
      }
      
      const thought = msg.metadata?.thought;
      if (typeof thought === "string" && hasDisplayableReasoning(thought))
        items.push({ timestamp, block: { type: "thinking", content: thought } });
      for (const block of gitMergeReplyParts(msg) ?? visualizationReplyParts(msg))
        items.push({ timestamp, block });
      if (msg.content.trim()) {
        const sources = Array.isArray(msg.metadata?.sources)
          ? msg.metadata.sources.flatMap((source) => {
              if (
                !source ||
                typeof source !== "object" ||
                Array.isArray(source)
              )
                return [];
              const record = source as Record<string, unknown>;
              if (
                typeof record.id !== "string" ||
                typeof record.url !== "string"
              )
                return [];
              try {
                if (!["http:", "https:"].includes(new URL(record.url).protocol))
                  return [];
              } catch {
                return [];
              }
              return [
                {
                  id: record.id,
                  url: record.url,
                  ...(typeof record.title === "string"
                    ? { title: record.title }
                    : {}),
                },
              ];
            })
          : [];
        if (sources.length)
          items.push({
            timestamp,
            block: { type: "sources", sources, messageId: msg.id },
          });
      }
    }

    const stepToolCalls = toolCallsByStep.get(step.id) ?? [];
    for (const tc of stepToolCalls) {
      if (isRuntimeSkillLoad(tc)) continue;
      items.push({
        timestamp: new Date(tc.startedAt).getTime(),
        block: {
          type: "tool_call",
          call: toolCallRecordToView(tc),
        },
      });

      if (tc.mutability === "task") {
        const target = subagentCardTarget(
          tc,
          step.sessionId,
          childSessions,
          renderedChildIds,
        );
        if (target?.kind === "child") {
          renderedChildIds.add(target.child.id);
          items.push({
            timestamp: new Date(target.child.createdAt).getTime(),
            block: { type: "sub_session", session: target.child },
          });
        } else if (target?.kind === "pending") {
          
          const startedAt = Date.parse(tc.startedAt);
          items.push({
            timestamp: Number.isFinite(startedAt)
              ? startedAt
              : items[items.length - 1]?.timestamp ?? 0,
            block: { type: "sub_session_pending", card: target.card },
          });
        }
      }
    }

    const compaction = step.metadata?.contextCompaction as
      | {
          compacted?: boolean;
          originalTokens?: number;
          projectedTokens?: number;
        }
      | undefined;
    if (
      compaction?.compacted &&
      typeof compaction.originalTokens === "number" &&
      typeof compaction.projectedTokens === "number"
    ) {
      items.push({
        timestamp: new Date(step.completedAt ?? step.startedAt).getTime(),
        block: {
          type: "context_compacted",
          originalTokens: compaction.originalTokens,
          compressedTokens: compaction.projectedTokens,
          messageCount: 0,
        },
      });
    }

    
    
    const modelCallRank = (block: TurnContentBlock): string =>
      block.type === "tool_call" ? (block.call.modelToolCallId ?? "") : "";
    items.sort(
      (a, b) =>
        a.timestamp - b.timestamp ||
        modelCallRank(a.block).localeCompare(modelCallRank(b.block)),
    );
    const merged = mergeConsecutiveBlocks(items.map((i) => i.block));
    const blocks = hoistSubagentCards(groupParallelToolCalls(merged));

    return {
      stepId: step.id,
      startedAt: step.startedAt,
      index: step.index,
      status: step.status,
      duration: computeDuration(step),
      completedAt: step.completedAt,
      blocks,
    };
  });
}
