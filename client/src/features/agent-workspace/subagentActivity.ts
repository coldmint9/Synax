import type { AgentSession } from "../../adapters/transport/agentRuntime";
import { isSubagentActive } from "./subagentInteractions";












export function activeSubagents(
  children: readonly AgentSession[] | undefined,
): AgentSession[] {
  if (!children?.length) return [];
  return children.filter((child) => isSubagentActive(child.status));
}
