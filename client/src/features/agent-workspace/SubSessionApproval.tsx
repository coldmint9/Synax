import { useCallback } from "react";
import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { useLocale } from "../../shared/hooks/useLocale";
import { useStaleResource } from "../../shared/lib/staleResource";
import {
  AgentQuickApproval,
  listPendingPermissions,
} from "./dock/AgentQuickApproval";










export function SubSessionApproval({
  sessionId,
  activeRunId,
}: {
  sessionId: string;
  
  activeRunId: string | null;
}) {
  const { locale } = useLocale();
  const zh = locale === "zh";
  
  
  
  
  const {
    data: permissions,
    error: loadError,
    refresh,
  } = useStaleResource(
    `subagent-permissions:${sessionId}:${activeRunId ?? ""}`,
    () =>
      agentRuntimeApi
        .listPermissions(sessionId)
        .then(({ items }) => items ?? []),
  );

  const reply = useCallback(
    async (permissionId: string, decision: "once" | "always" | "reject") => {
      await agentRuntimeApi.replyPermission(sessionId, permissionId, decision);
      await refresh();
    },
    [sessionId, refresh],
  );

  const error = loadError
    ? loadError instanceof Error
      ? loadError.message
      : String(loadError)
    : null;

  if (error) {
    return (
      <p className="subagent-approval-note" role="alert">
        {error}
      </p>
    );
  }
  if (!permissions) {
    return (
      <p className="subagent-approval-note" role="status">
        {zh ? "正在读取这个子代理的待审批操作…" : "Reading this subagent's pending approval…"}
      </p>
    );
  }
  const pending = listPendingPermissions(permissions, activeRunId ?? undefined);
  if (!pending.length) return null;
  return (
    <div className="subagent-approval">
      <AgentQuickApproval
        permissions={pending}
        onReply={(permissionId, decision) => reply(permissionId, decision)}
      />
    </div>
  );
}
