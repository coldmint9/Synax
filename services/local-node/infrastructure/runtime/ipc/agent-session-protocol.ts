import type {
  AgentRunStreamChunk,
  StreamTurnRequest,
} from "../../../modules/agent-runtime/contracts.js";
import type {
  MemoryWriteCandidate,
  MemoryWriteResult,
} from "../../../../../packages/memory/src/contracts.js";
import type { ContextCompactionResult } from "../../../modules/agent-runtime/manual-context-compaction.js";
import {
  sessionLiveBus,
  type SessionLiveEvent,
} from "../../../modules/agent-runtime/session-live-bus.js";
import { sendToParent } from "./child-forward.js";
import type { RuntimeCuaConnection } from "../../mcp/runtime-cua-config.js";

export type AgentSessionStreamMode = "turn" | "continue" | "resume";

export interface AgentSessionChildInit {
  sessionId: string;
  projectId: string;
  workDir: string;
  



  runtimeCua?: RuntimeCuaConnection;
}

export type AgentSessionParentMessage =
  | { type: "stream:credit"; deliveryId: string; error?: string }
  | { type: "runtime:notify"; event: import("../../../modules/agent-runtime/runtime-bus.js").RuntimeBusEvent }
  | { type: "stream:yield-request"; requested: boolean }
  | { type: "session:initialize" }
  
  | { type: "runtime:cua-connection"; connection: RuntimeCuaConnection | null }
  | {
      




      type: "mcp:computer-use-response";
      requestId: string;
      ok: boolean;
      tools?: unknown[];
      result?: { text: string; isError: boolean };
      outcomeUnknown?: boolean;
      error?: string;
    }
  | {
      type: "stream:start";
      flowControl?: "byte-credit-v1";
      streamId: string;
      mode: AgentSessionStreamMode;
      input: StreamTurnRequest;
    }
  | { type: "stream:cancel"; streamId: string; reason?: string }
  | {
      type: "session:interrupt-subtree";
      requestId: string;
      sessionId: string;
      reason: string;
    }
  | { type: "session:interrupt"; reason: string }
  | { type: "context:compact"; requestId: string; model?: string }
  | { type: "context:cancel"; requestId: string }
  
  | {
      type: "memory:write:result";
      requestId: string;
      result?: MemoryWriteResult;
    };

export type AgentSessionChildMessage =
  | { type: "stream:reserve"; sessionId: string; streamId: string; deliveryId: string; bytes: number }
  | { type: "stream:parked"; sessionId: string; streamId: string }
  | {
      type: "session:subtree-stopped";
      requestId: string;
      sessionId: string;
      error?: string;
    }
  | { type: "session:booted"; sessionId: string }
  | { type: "session:ready"; sessionId: string }
  
  | { type: "session:child-activity"; sessionId: string; active: boolean }
  | { type: "session:live"; sessionId: string; event: SessionLiveEvent }
  | {
      type: "runtime:event";
      event: import("../../../modules/agent-runtime/runtime-bus.js").RuntimeBusEvent;
    }
  | {
      type: "stream:chunk";
      deliveryId?: string;
      sessionId: string;
      streamId: string;
      chunk: AgentRunStreamChunk;
    }
  | { type: "stream:done"; sessionId: string; streamId: string }
  | {
      type: "stream:error";
      sessionId: string;
      streamId: string;
      error: string;
      code?: string;
    }
  | {
      type: "context:compact:done";
      sessionId: string;
      requestId: string;
      result: ContextCompactionResult;
    }
  | {
      type: "context:compact:error";
      sessionId: string;
      requestId: string;
      error: string;
    }
  | {
      
      type: "memory:write";
      requestId: string;
      sessionId: string;
      candidate: MemoryWriteCandidate;
    }
  | {
      




      type: "mcp:computer-use-request";
      requestId: string;
      operation: "list-tools" | "call";
      sessionId: string;
      toolName?: string;
      args?: unknown;
      timeoutMs: number;
    }

export function isAgentSessionChildMessage(
  value: unknown,
): value is AgentSessionChildMessage {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "stream:reserve" ||
    type === "stream:parked" ||
    type === "session:subtree-stopped" ||
    type === "session:booted" ||
    type === "session:ready" ||
    type === "session:child-activity" ||
    type === "session:live" ||
    type === "runtime:event" ||
    type === "stream:chunk" ||
    type === "stream:done" ||
    type === "stream:error" ||
    type === "context:compact:done" ||
    type === "context:compact:error" ||
    type === "memory:write" ||
    type === "mcp:computer-use-request"
  );
}

export function isAgentSessionParentMessage(
  value: unknown,
): value is AgentSessionParentMessage {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return (
    type === "stream:credit" ||
    type === "runtime:notify" ||
    type === "stream:yield-request" ||
    type === "session:interrupt-subtree" ||
    type === "session:initialize" ||
    type === "runtime:cua-connection" ||
    type === "mcp:computer-use-response" ||
    type === "mcp:broker-response" ||
    type === "stream:start" ||
    type === "stream:cancel" ||
    type === "session:interrupt" ||
    type === "context:compact" || type === "context:cancel"
    || type === "memory:write:result"
  );
}

export function sendAgentSessionToParent(
  message: AgentSessionChildMessage,
): boolean {
  if (
    process.env.SYNAX_AGENT_SESSION_CHILD !== "1" ||
    typeof process.send !== "function" ||
    process.connected === false
  ) {
    return false;
  }
  process.send(message);
  return true;
}


export function emitSessionLive(
  sessionId: string,
  event: SessionLiveEvent,
): void {
  if (process.env.SYNAX_AGENT_SESSION_CHILD === "1") {
    
    if (event.type === "tool_call" || event.type === "context_compaction_started" || event.type === "context_compaction_state" || event.type === "context_compacted" || event.type === "context_compaction_failed" || event.type === "conversation_git_messages" || event.type === "conversation_git_state")
      sendToParent({ type: "session:live", sessionId, event });
    return;
  }
  sessionLiveBus.emit(sessionId, event);
}

export function forwardChunkToLiveBus(
  sessionId: string,
  chunk: AgentRunStreamChunk,
): void {
  let event: SessionLiveEvent | null = null;
  switch (chunk.type) {
    case "step_started":
      event = {
        type: "step_started",
        stepId: chunk.step.id,
        stepIndex: chunk.step.index,
      };
      break;
    case "retry_status":
      event = {
        type: "retry_status",
        stepId: chunk.stepId,
        retry: chunk.retry,
      };
      break;
    case "message_delta":
      event = {
        type: "message_delta",
        stepId: chunk.stepId,
        delta: chunk.delta,
        ...(chunk.outputTokens === undefined ? {} : { outputTokens: chunk.outputTokens }),
      };
      break;
    case "thought_delta":
      event = {
        type: "thought_delta",
        stepId: chunk.stepId,
        delta: chunk.delta,
        ...(chunk.thinkingTokens === undefined ? {} : { thinkingTokens: chunk.thinkingTokens }),
      };
      break;
    case "tool_call":
      event = {
        type: "tool_call",
        stepId: chunk.stepId,
        toolCall: chunk.toolCall,
      };
      break;
    case "tool_result":
      event = {
        type: "tool_result",
        stepId: chunk.stepId,
        toolCall: chunk.toolCall,
      };
      break;
    case "context_compacted":
      event = {
        type: "context_compacted",
        stepId: chunk.stepId,
        originalTokens: chunk.originalTokens,
        compressedTokens: chunk.compressedTokens,
        messageCount: chunk.messageCount,
        event: chunk.event,
      };
      break;
    default:
      break;
  }
  if (event) {
    emitSessionLive(sessionId, event);
  }
}
