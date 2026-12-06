import { resolveSynaxMode } from "./synaxDisplay";
import type { AgentSession } from "../../adapters/transport/agentRuntime";


export type SessionListView = "sessions" | "workflow";

const WORKFLOW_PROFILE_IDS = new Set([
  "plan-planner",
  "plan-generator",
]);

const LEGACY_GOAL_PROFILE_ID = "goal";
const WORKSPACE_SESSION_MODES = new Set(["plan", "goal", "plan_node"]);

export function isWorkflowSession(session: AgentSession): boolean {
  const { profileId, sessionMetadata } = session;

  if (WORKFLOW_PROFILE_IDS.has(profileId)) {
    return true;
  }

  return false;
}






function hasFlowMarker(session: AgentSession): boolean {
  const flow = session.sessionMetadata?.flow;
  return typeof flow === "object" && flow !== null;
}






export function isFlowMemberSession(session: AgentSession): boolean {
  const flow = session.sessionMetadata?.flow as { role?: unknown } | undefined;
  return hasFlowMarker(session) && flow?.role === "member";
}


export function isAgentWorkspaceSession(session: AgentSession): boolean {
  const mode = resolveSynaxMode(session);
  if (mode && WORKSPACE_SESSION_MODES.has(mode)) return true;
  
  if (hasFlowMarker(session)) return true;

  const source =
    typeof session.sessionMetadata?.source === "string"
      ? session.sessionMetadata.source
      : undefined;

  return (
    session.profileId === LEGACY_GOAL_PROFILE_ID ||
    source === "agent-dock" ||
    source === "goal-dock" ||
    source === "session-page" ||
    source === "plan-execution"
  );
}






export function isWorkbenchRailSession(session: AgentSession): boolean {
  return isAgentWorkspaceSession(session) && !isFlowMemberSession(session);
}


export function classifySession(session: AgentSession): SessionListView {
  if (isWorkflowSession(session)) return "workflow";
  return "sessions";
}





export function listRootSessions(sessions: AgentSession[]): AgentSession[] {
  return sessions.filter((session) => !session.parentSessionId);
}





export function sessionCreatedAt(session: AgentSession): string {
  return session.createdAt || session.updatedAt;
}






export function sessionListActivityAt(session: AgentSession): string {
  return session.lastUserMessageAt || sessionCreatedAt(session);
}





export function compareSessionsByActivity(
  a: AgentSession,
  b: AgentSession,
): number {
  return (
    sessionListActivityAt(b).localeCompare(sessionListActivityAt(a)) ||
    sessionCreatedAt(b).localeCompare(sessionCreatedAt(a)) ||
    b.id.localeCompare(a.id)
  );
}


export function compareSessionsByCreatedAt(
  a: AgentSession,
  b: AgentSession,
): number {
  return (
    sessionCreatedAt(b).localeCompare(sessionCreatedAt(a)) ||
    b.id.localeCompare(a.id)
  );
}





export function sessionRowTitle(session: AgentSession): string {
  const title = session.title?.trim();
  if (title) return title;
  const prompt = session.prompt?.trim().split("\n")[0]?.trim();
  if (prompt) return prompt.length > 80 ? `${prompt.slice(0, 79)}…` : prompt;
  return session.id;
}

export const SESSION_LIST_VIEW_LABELS: Record<
  SessionListView,
  { zh: string; en: string }
> = {
  sessions: { zh: "会话", en: "Sessions" },
  workflow: { zh: "Workflow", en: "Workflows" },
};
