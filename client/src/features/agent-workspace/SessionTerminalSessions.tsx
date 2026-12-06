import { TerminalUseCard } from "../terminal-use/ui/TerminalUseCard";
import type { TerminalUseModel } from "../terminal-use/terminal-use-model";
import { useTerminalSession } from "../terminal-use/useTerminalUse";
import type { TerminalUseListItem } from "../../adapters/transport/terminalUse";






function TerminalSessionRow({ projectId, sessionId }: { projectId: string; sessionId: string }) {
  const { view, lines, error } = useTerminalSession(projectId, sessionId);
  if (!view) return null;
  const model: TerminalUseModel = {
    projectId,
    sessionId,
    terminalId: view.terminalId,
    title: view.title,
    subtitle: view.subtitle,
    transport: view.transport,
    state: view.state,
    leaseOwner: view.leaseOwner,
    ...(view.lastCommand ? { lastCommand: view.lastCommand } : {}),
    ...(view.pendingSecret
      ? { pendingKind: "credential" as const, pendingSecret: view.pendingSecret }
      : view.pendingPrompt
        ? { pendingKind: "prompt" as const }
        : {}),
  };
  return <TerminalUseCard model={model} lines={lines} error={error} />;
}






export function SessionTerminalSessions({
  sessionId,
  projectId,
  sessions,
}: {
  sessionId: string;
  projectId: string | null;
  sessions: readonly TerminalUseListItem[];
}) {
  if (!projectId) return null;
  const mine = sessions.filter((item) => item.ownerSessionId === sessionId);
  if (!mine.length) return null;
  return (
    <div className="tu-session-list" data-terminal-sessions={sessionId}>
      {mine.map((item) => (
        <TerminalSessionRow
          key={item.sessionId}
          projectId={projectId}
          sessionId={item.sessionId}
        />
      ))}
    </div>
  );
}
