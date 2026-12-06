import { workRuntime } from './work-runtime.js';
import type { AgentSession, RegisteredTool } from "./contracts.js";
import { controlRoot } from "./workflow-mode.js";
export { controlRoot } from "./workflow-mode.js";
import {
  inferSynaxSessionMode,
  isSynaxProfile,
} from "./synax/synax-session-mode.js";
import { directFlowMember, isToolMountedForSession } from "./tool-mount-policy.js";
import { isToolWithdrawn, withdrawnToolMessage } from "./withdrawn-tools.js";
import { resolveExecutionAuthority } from './session-authority-policy.js';
import { isInteractiveSideChat } from './side-chat-contract.js';
import { agentRuntimeStore } from './session-store.js';

export const CONTROL_TOOLS = new Set([
  "task.watch",
  "human.ask",
  "plan.propose",
  "plan.execute",
  "mode.switch",
  "goal.update",
  "design.implement",
  "closeout.report",
]);








export function controlToolError(
  session: AgentSession,
  tool: Pick<RegisteredTool, "id"> &
    Partial<Pick<RegisteredTool, "category" | "mutability">>,
  args?: unknown,
): string | null {
  
  if (isToolWithdrawn(tool.id)) return withdrawnToolMessage(tool.id);
  if (!isToolMountedForSession(session, tool)) {
    if (tool.id === "goal.update")
      return `Tool ${tool.id} is only available in goal mode.`;
    const mode = inferSynaxSessionMode(controlRoot(session));
    if (tool.id.startsWith("subagent.") && !session.parentSessionId && mode === "super")
      return "Super mode creates child work only through super.plan. Plan one node for that work instead of delegating ad hoc.";
    return `Tool ${tool.id} is unavailable in the current workflow.`;
  }
  const workError = workRuntime.toolError(session.id, tool.id, args);
  if (workError) return workError;
  const turnError = flowMemberTurnError(session, tool.id);
  if (turnError) return turnError;
  if (isInteractiveSideChat(session))
    return CONTROL_TOOLS.has(tool.id) && tool.id !== "human.ask"
      ? "Side conversations cannot change the primary workflow." : null;
  const root = controlRoot(session);
  if (root.profileId === 'git-manager' && tool.id === 'human.ask' && !session.parentSessionId) return null;
  if (!isSynaxProfile(root.profileId))
    return CONTROL_TOOLS.has(tool.id)
      ? "Human/goal controls are only available in native Synax sessions."
      : null;
  if (session.parentSessionId && CONTROL_TOOLS.has(tool.id))
    return "Return questions or blockers to the primary agent instead.";
  const mode = inferSynaxSessionMode(root);
  
  const authority = resolveExecutionAuthority(session);
  
  if (session.parentSessionId && !authority.authorized)
    return "The controlling session is not running; execution is suspended.";
  
  
  
  if (mode === "plan" && root.status !== "running")
    return "The controlling session is not running; execution is suspended.";
  
  return null;
}
export function validateControlBatch(
  calls: ReadonlyArray<{ toolId: string }>,
): string | null {
  return calls.length > 1 && calls.some((c) => CONTROL_TOOLS.has(c.toolId) || c.toolId === "command.manage" || c.toolId === "acceptance.review")
    ? "Control tools and acceptance.review must be the only call in a step. No tools in this batch were executed."
    : null;
}




const FLOW_MEMBER_TURN_OVER = "本轮该收尾：回复（flow.post）、开事项（thread.start）或问同事（peer.ask）。";
const FLOW_DIRECT_TURN_OVER = "本轮该收尾：回复用户（flow.post）或开事项（thread.start）。";
const FLOW_CLOSING = ["flow.post", "thread.", "peer."];


let listRunToolCalls: (sessionId: string, runId: string) => Array<{ toolId: string; startedAt: string }> = (_sessionId, runId) => {
  try {
    return agentRuntimeStore.listRunToolCalls(runId);
  } catch {
    return [];
  }
};

export function setFlowTurnToolCallReader(reader: typeof listRunToolCalls): void {
  listRunToolCalls = reader;
}







export function flowMemberTurnError(session: AgentSession, toolId: string): string | null {
  const flow = (session.sessionMetadata as { flow?: { role?: unknown; turn?: { maxSteps?: number; maxSeconds?: number; readCalls?: number } } } | null)?.flow;
  if (flow?.role !== "member" || !flow.turn) return null;
  if (toolId === "acceptance.review") return null;
  if (FLOW_CLOSING.some((p) => toolId.startsWith(p))) return null;
  const runId = session.activeRunId;
  if (!runId) return null;
  const limits = { maxSteps: Infinity, maxSeconds: Infinity, readCalls: Infinity, ...flow.turn };
  const calls = listRunToolCalls(session.id, runId);
  const reads = calls.filter((c) => !FLOW_CLOSING.some((p) => c.toolId.startsWith(p))).length;
  const started = calls.reduce((min, c) => Math.min(min, Date.parse(c.startedAt) || Infinity), Infinity);
  const elapsed = Number.isFinite(started) ? Date.now() - started : 0;
  if (calls.length >= limits.maxSteps || reads >= limits.readCalls || elapsed >= limits.maxSeconds * 1000)
    return directFlowMember(session) ? FLOW_DIRECT_TURN_OVER : FLOW_MEMBER_TURN_OVER;
  return null;
}
