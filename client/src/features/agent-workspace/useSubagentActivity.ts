import { useMemo } from "react";
import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { useAgentSessionStore } from "./state/agentSessionStore";
import { activeSubagents } from "./subagentActivity";









export function useSubagentActivity(
  session: AgentSession,
  enabled = true,
): AgentSession[] {
  const children = useAgentSessionStore((state) =>
    enabled ? state.childSessions[session.id] : undefined,
  );

  return useMemo(
    () => (enabled ? activeSubagents(children) : []),
    [children, enabled],
  );
}
