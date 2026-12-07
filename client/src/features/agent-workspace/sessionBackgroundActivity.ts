import type { AgentSession } from "../../adapters/transport/agentRuntime";
import {
  workspaceFromMetadata,
  type SuperMetadataView,
} from "../../../../packages/contracts/super-coding";
import { isRunLive } from "./super-coding/superWorkflowBoardModel";











export type SessionRunOrigin = "user" | "agent";

export function sessionRunOrigin(
  session: Pick<AgentSession, "sessionMetadata">,
): SessionRunOrigin {
  return session.sessionMetadata?.runOrigin === "user" ? "user" : "agent";
}














export function sessionBackgroundAlive(
  session: Pick<AgentSession, "id" | "updatedAt" | "sessionMetadata">,
  liveSubagents = 0,
  liveBackgroundTasks = false,
  liveSuperRun = false,
): boolean {
  if (liveSubagents > 0 || liveBackgroundTasks || liveSuperRun) return true;
  const workspace = workspaceFromMetadata(
    session.id,
    session.sessionMetadata as unknown as SuperMetadataView | null | undefined,
    session.updatedAt || "",
  );
  return workspace.runs.some((run) => isRunLive(run));
}

export interface SessionBackgroundState {
  
  liveSubagents?: number;
  
  liveBackgroundTasks?: boolean;
  





  liveSuperRun?: boolean;
  
  compacting?: boolean;
}











export function sessionBackgroundOnly(
  session: Pick<
    AgentSession,
    "id" | "updatedAt" | "status" | "sessionMetadata"
  >,
  state: SessionBackgroundState = {},
): boolean {
  if (state.compacting) return false;
  if (
    !sessionBackgroundAlive(
      session,
      state.liveSubagents ?? 0,
      state.liveBackgroundTasks ?? false,
      state.liveSuperRun ?? false,
    )
  )
    return false;
  switch (session.status) {
    
    case "completed":
      return true;
    case "running":
    case "queued":
    case "stopping":
      return sessionRunOrigin(session) !== "user";
    default:
      // waiting_input / waiting_permission / interrupted / failed:
      
      
      return false;
  }
}









export function sessionAutoWakeable(
  session: Pick<AgentSession, "status">,
  state: SessionBackgroundState = {},
): boolean {
  if (state.compacting) return false;
  return session.status === "completed" && Boolean(state.liveBackgroundTasks);
}

