import { TerminalUseCard } from "../../../terminal-use/ui/TerminalUseCard";
import type { TerminalUseModel } from "../../../terminal-use/terminal-use-model";
import { useTerminalSession } from "../../../terminal-use/useTerminalUse";
import type { FlowCardProps } from "./card-hooks";









export function TerminalCard({ card }: FlowCardProps<"terminal">) {
  const data = card.data;
  const live = card.state !== "resolved";
  const { view, lines, error } = useTerminalSession(data.projectId, data.sessionId, live);
  const terminal = view ?? data;
  const model: TerminalUseModel = {
    projectId: data.projectId,
    sessionId: data.sessionId,
    terminalId: terminal.terminalId,
    title: terminal.title,
    subtitle: terminal.subtitle,
    transport: terminal.transport,
    state: terminal.state,
    leaseOwner: terminal.leaseOwner,
    ...(terminal.lastCommand ? { lastCommand: terminal.lastCommand } : {}),
  };
  if (view?.pendingSecret) {
    model.pendingKind = "credential";
    model.pendingSecret = view.pendingSecret;
  } else if (view?.pendingPrompt) {
    model.pendingKind = "prompt";
  } else if (!view && data.pendingKind) {
    model.pendingKind = data.pendingKind;
  }
  return <TerminalUseCard model={model} lines={lines} error={error} />;
}
