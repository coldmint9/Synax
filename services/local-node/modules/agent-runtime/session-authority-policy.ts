













import type { AgentSession } from "./contracts.js";
import { agentRuntimeStore, type AgentRuntimeStore } from "./session-store.js";
import { isIndependentSubagent, isInteractiveSideChat } from "./side-chat-contract.js";
import { readSubagentControl } from "./subagent-control-broker.js";
import {
  findSuperRunByChild,
  isSuperNodeActive,
  workspaceFromMetadata,
} from "../../../../packages/contracts/super-coding.js";









export type RunOrigin = "user" | "agent";

export const RUN_ORIGIN_METADATA_KEY = "runOrigin";

export type AuthoritySource =
  | "root"
  | "user"
  | "parent-run"
  | "super-graph"
  | "async-release"
  | "independent";

export interface ExecutionAuthority {
  authorized: boolean;
  
  source: AuthoritySource | null;
  
  parentId: string | null;
}

export function readRunOrigin(
  session: Pick<AgentSession, "sessionMetadata">,
): RunOrigin {
  return session.sessionMetadata?.[RUN_ORIGIN_METADATA_KEY] === "user"
    ? "user"
    : "agent";
}







export function projectRunOrigin(
  sessionId: string,
  origin: RunOrigin,
  store: AgentRuntimeStore = agentRuntimeStore,
): void {
  const session = store.tryGetSession(sessionId);
  if (!session || readRunOrigin(session) === origin) return;
  store.updateSessionMetadata(sessionId, { [RUN_ORIGIN_METADATA_KEY]: origin });
}












function stopStillApplies(
  session: Pick<AgentSession, "id" | "activeRunId" | "sessionMetadata">,
  store: AgentRuntimeStore,
): boolean {
  const stop = session.sessionMetadata?.manualStop as
    | { at?: unknown }
    | undefined;
  if (!stop) return false;
  const stoppedAt =
    typeof stop.at === "string" ? Date.parse(stop.at) : Number.NaN;
  if (!Number.isFinite(stoppedAt)) return true;
  const current = session.activeRunId
    ? store.tryGetRun(session.activeRunId)
    : undefined;
  const latest = current ?? store.listRuns(session.id)[0];
  const startedAt = latest ? Date.parse(latest.startedAt) : Number.NaN;
  return !Number.isFinite(startedAt) || stoppedAt >= startedAt;
}
















function superGraphOwnsChild(
  session: AgentSession,
  parent: AgentSession,
  store: AgentRuntimeStore,
): boolean {
  if (session.parentSessionId !== parent.id) return false;
  if (parent.sessionMetadata?.runtimeControl || stopStillApplies(parent, store))
    return false;
  const workspace = workspaceFromMetadata(
    parent.id,
    parent.sessionMetadata ?? {},
    "",
  );
  const graph = findSuperRunByChild(workspace, session.id);
  if (!graph || graph.sessionId !== parent.id || graph.phase !== "running")
    return false;
  const node = graph.nodes.find((entry) => entry.childSessionId === session.id);
  return Boolean(node && isSuperNodeActive(node.status));
}







function asyncReleasedChild(
  session: AgentSession,
  parent: AgentSession,
  store: AgentRuntimeStore,
): boolean {
  if (parent.status !== "completed") return false;
  if (parent.sessionMetadata?.runtimeControl || stopStillApplies(parent, store))
    return false;
  if (
    session.sessionMetadata?.runtimeControl ||
    stopStillApplies(session, store)
  )
    return false;
  const control = readSubagentControl(session);
  return Boolean(
    control &&
      control.joinMode === "async" &&
      !control.terminal &&
      control.parentSessionId === parent.id &&
      control.childSessionId === session.id,
  );
}








export function resolveExecutionAuthority(
  session: AgentSession,
  store: AgentRuntimeStore = agentRuntimeStore,
): ExecutionAuthority {
  const parentId = session.parentSessionId;
  if (!parentId) return { authorized: true, source: "root", parentId: null };
  
  if (isInteractiveSideChat(session))
    return { authorized: true, source: "user", parentId };
  
  if (readRunOrigin(session) === "user")
    return { authorized: true, source: "user", parentId };
  const parent = store.tryGetSession(parentId);
  if (!parent) return { authorized: false, source: null, parentId };
  
  if (
    isIndependentSubagent(session) &&
    !session.sessionMetadata?.runtimeControl &&
    !stopStillApplies(session, store)
  )
    return { authorized: true, source: "independent", parentId };
  if (
    parent.status === "running" &&
    !parent.sessionMetadata?.runtimeControl &&
    !stopStillApplies(parent, store)
  )
    return { authorized: true, source: "parent-run", parentId };
  if (superGraphOwnsChild(session, parent, store))
    return { authorized: true, source: "super-graph", parentId };
  if (asyncReleasedChild(session, parent, store))
    return { authorized: true, source: "async-release", parentId };
  return { authorized: false, source: null, parentId };
}
