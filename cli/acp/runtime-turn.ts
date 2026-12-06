import { randomUUID } from "node:crypto";
import type { RuntimeClient } from "../../services/local-node/modules/agent-runtime/runtime-protocol.js";

export class TurnError extends Error {}

type PermissionChoice = "once" | "reject" | "cancelled";
export type RequestPermission = (
  toolCallId: string,
  title: string,
) => Promise<PermissionChoice>;

export async function runTurn(
  client: RuntimeClient,
  sessionId: string,
  message: string,
  signal: AbortSignal,
  emit: (text: string) => void,
  requestPermission: RequestPermission,
) {
  const { run } = await client.submitRun(
    sessionId,
    { message },
    { requestId: randomUUID(), mode: "turn" },
  );
  let terminal = false;
  try {
    if (!signal.aborted) {
      for await (const frame of client.observeRun(sessionId, run.id, {
        signal,
      })) {
        const payload = frame.payload as Record<string, unknown>;
        if (frame.type === "permission_requested") {
          const permission = payload.permission as
            | { id?: string; reason?: string }
            | undefined;
          if (!permission?.id) throw new TurnError("权限请求缺少标识。");
          const { items } = await client.listPermissions(sessionId);
          const current = items.find(
            (item) =>
              item.id === permission.id &&
              item.runId === run.id &&
              !item.resolvedAt,
          );
          if (!current) continue;
          const calls = await client.listToolCalls(sessionId);
          const tool = calls.items.find(
            (call) =>
              call.runId === run.id &&
              current.toolCallId &&
              (call.id === current.toolCallId ||
                call.modelToolCallId === current.toolCallId),
          );
          const title = [
            tool?.toolId || current.metadata?.toolId,
            tool?.inputRef
              ? JSON.stringify(tool.inputRef, null, 2)
              : tool?.inputSummary,
            current.reason,
          ]
            .filter(Boolean)
            .join("\n");
          const choice = await requestPermission(tool?.id || current.id, title);
          if (signal.aborted || choice === "cancelled")
            return { stopReason: "cancelled" };
          await client.replyPermission(sessionId, current.id, choice);
          if (choice === "reject") return { stopReason: "refusal" };
        }
        if (
          frame.type === "event" &&
          (payload.event as { type?: string } | undefined)?.type ===
            "interaction_requested"
        ) {
          throw new TurnError(
            "本轮需要填写 Synax 交互表单，当前聊天示例仅支持工具审批。",
          );
        }
      }
    }
    if (signal.aborted) return { stopReason: "cancelled" };
    const state = await client.getRun(sessionId, run.id);
    terminal = ["completed", "cancelled", "failed", "interrupted"].includes(
      state.status,
    );
    if (state.status === "cancelled" || signal.aborted)
      return { stopReason: "cancelled" };
    if (state.status !== "completed")
      throw new TurnError(state.stopReason || state.status);
    
    const history = await client.listMessages(sessionId);
    if (signal.aborted) return { stopReason: "cancelled" };
    const reply = history.items.findLast(
      (item) =>
        item.runId === run.id &&
        item.role === "assistant" &&
        !item.metadata?.partial &&
        item.metadata?.type !== "thinking" &&
        item.metadata?.kind !== "thought",
    );
    if (reply?.content) emit(reply.content);
    return { stopReason: "end_turn" };
  } finally {
    if (!terminal) await client.cancelSession(sessionId, run.id);
  }
}
