import {
  agentRuntimeApi,
  type PermissionDecision,
} from "../../../adapters/transport/agentRuntime";
import { isSettledPermissionReply } from "../../../shared/lib/errors";

export type PermissionReplyChoice = "once" | "always" | "reject";









export async function submitPermissionReply(
  sessionId: string,
  permissionId: string,
  reply: PermissionReplyChoice,
  message?: string,
): Promise<PermissionDecision | null> {
  try {
    return await agentRuntimeApi.replyPermission(
      sessionId,
      permissionId,
      reply,
      message,
    );
  } catch (error) {
    if (isSettledPermissionReply(error)) return null;
    throw error;
  }
}


export function markPermissionSettled(
  permission: PermissionDecision,
): PermissionDecision {
  return permission.resolvedAt
    ? permission
    : { ...permission, resolvedAt: new Date().toISOString() };
}
