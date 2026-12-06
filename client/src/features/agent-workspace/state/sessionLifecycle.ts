import type { StreamingLiveBuffers } from "../streamingLiveBlocks";










export type SessionPhase = "idle" | "working" | "replying" | "settled";

export type SessionLifecycleTransition =
  | "reply_started"
  | "reply_cancelled"
  | "turn_started"
  | "turn_settled";

export interface SessionLifecycleSnapshot {
  
  activeTurn: boolean;
  
  stepId: string | null;
  
  hasReplyText: boolean;
  
  hasToolCall: boolean;
}

export const IDLE_LIFECYCLE: SessionLifecycleSnapshot = {
  activeTurn: false,
  stepId: null,
  hasReplyText: false,
  hasToolCall: false,
};


export function readReplyActivity(
  live: StreamingLiveBuffers,
  stepId: string | null,
  activeTurn: boolean,
): SessionLifecycleSnapshot {
  if (!stepId)
    return { activeTurn, stepId: null, hasReplyText: false, hasToolCall: false };
  let hasReplyText = Boolean(live.pendingText.trim());
  let hasToolCall = live.pendingToolCalls.length > 0;
  for (const block of live.blocks) {
    if (block.type === "text" && block.content.trim()) hasReplyText = true;
    else if (block.type === "tool_call" || block.type === "tool_call_group")
      hasToolCall = true;
    if (hasReplyText && hasToolCall) break;
  }
  return { activeTurn, stepId, hasReplyText, hasToolCall };
}

const isReplying = (snapshot: SessionLifecycleSnapshot) =>
  snapshot.activeTurn && snapshot.hasReplyText && !snapshot.hasToolCall;


export function sessionPhase(
  snapshot: SessionLifecycleSnapshot,
  previous: SessionPhase,
): SessionPhase {
  if (snapshot.activeTurn) return isReplying(snapshot) ? "replying" : "working";
  return previous === "idle" ? "idle" : "settled";
}









export function sessionLifecycleTransition(
  previous: SessionLifecycleSnapshot,
  next: SessionLifecycleSnapshot,
): SessionLifecycleTransition | null {
  if (!previous.activeTurn && next.activeTurn) return "turn_started";
  if (previous.activeTurn && !next.activeTurn) return "turn_settled";
  if (!next.activeTurn || !previous.activeTurn) return null;
  const wasReplying = isReplying(previous);
  const nowReplying = isReplying(next);
  if (!wasReplying && nowReplying) return "reply_started";
  if (wasReplying && !nowReplying && previous.stepId === next.stepId)
    return "reply_cancelled";
  return null;
}
