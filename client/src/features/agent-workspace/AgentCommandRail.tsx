import { useAgentSessionStore } from "./state/agentSessionStore";
import { SessionComposer } from "./SessionComposer";
import { SessionFileChangeIsland } from "./SessionFileChangeIsland";
import {
  AgentQuickApproval,
  listPendingPermissions,
} from "./dock/AgentQuickApproval";
import { isAgentWorkspaceSession } from "./sessionBuckets";

export function AgentCommandRail({
  sessionId,
  readingHistory = false,
  projectId,
  focus,
  onOpenSideChat,
  hidden = false,
}: {
  sessionId: string;
  readingHistory?: boolean;
  projectId: string;
  focus: boolean;
  onOpenSideChat?: () => void;
  hidden?: boolean;
}) {
  const session = useAgentSessionStore((state) =>
    state.sessions.find((item) => item.id === sessionId),
  );
  const permissions = useAgentSessionStore((state) => state.permissions);
  const replyPermission = useAgentSessionStore(
    (state) => state.replyPermission,
  );
  const pendingPermissions = listPendingPermissions(
    permissions.filter((p) => p.sessionId === sessionId),
    session ? session.activeRunId : undefined,
  );
  const workspaceSession = Boolean(session && isAgentWorkspaceSession(session));
  const visible = Boolean(
    session && (workspaceSession || pendingPermissions.length),
  );
  if (!session || !visible) return null;

  return (
    <div
      hidden={hidden}
      className="agent-command-rail"
      data-focus={focus ? "true" : "false"}
    >
      <div className="agent-command-rail-inner">
        {pendingPermissions.length > 0 ? (
          <AgentQuickApproval
            permissions={pendingPermissions}
            onReply={(permissionId, reply) =>
              replyPermission(permissionId, reply)
            }
            variant="strip"
            showIndicator
          />
        ) : null}

        {workspaceSession ? (
          <SessionComposer
            session={session}
            readingHistory={readingHistory}
            projectId={projectId}
            layout="focusRail"
            onOpenSideChat={onOpenSideChat}
            statusSlot={
              <SessionFileChangeIsland
                sessionId={session.id}
                isRunning={session.status === "running"}
              />
            }
          />
        ) : null}
      </div>
    </div>
  );
}
