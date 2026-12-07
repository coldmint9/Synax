import { isFlowBackgroundTool } from "../../../../packages/contracts/flow-background.js";
import { memorySwitchConfigPath, readMemoryEnabled } from "../../composition/memory-switch.js";
import { DATA_ROOT } from "../../infrastructure/runtime/env.js";
import { CODE_TOOL_IDS, codeModeEnabled } from "./code-mode/policy.js";
import { SESSION_CONTROL_ACTUATOR_TOOL_IDS } from "./session-control/contracts.js";
import { NATIVE_PROTOCOL_IDS, nativeCapabilitiesEnabled } from "./native-capabilities/policy.js";
import { isToolWithdrawn } from "./withdrawn-tools.js";
import { assertGitMrBinding } from './git/binding.js';
import { GIT_MANAGER_TOOL_IDS } from './git/constants.js';
import type { AgentProfile, AgentSession } from './contracts.js';
import { controlRoot, workflowMode } from './workflow-mode.js';
import { getStoredPlan } from './plan-execution.js';
import { readSessionPermissionConfig } from './session-permissions.js';
import { openSuperRuns } from "../../../../packages/contracts/super-coding.js";
import { isSynaxProfile } from "./synax/synax-session-mode.js";








export function profileCanUseTool(profile: AgentProfile, tool: { id: string }): boolean {
  if (tool.id === 'command.manage') return profile.allowedCapabilities.includes('command.manage') ||
    profile.allowedCapabilities.includes('bash') ||
    profile.allowedCapabilities.includes('run') ||
    (Boolean(profile.mountAllTools) && !['subagent', 'git-merge-worker'].includes(profile.id));
  if (profile.id === 'subagent' || profile.id === 'git-merge-worker') return profile.allowedCapabilities.includes(tool.id);
  if (tool.id === "acceptance.review" || isFlowBackgroundTool(tool.id)) return profile.id !== "git-manager";
  if (tool.id === 'presentation.select') return profile.id !== 'git-manager' && profile.allowedCapabilities.includes('skill.load');
  if (NATIVE_PROTOCOL_IDS.has(tool.id) && profile.id !== 'git-manager') return true;
  if (profile.allowedCapabilities.includes(tool.id)) return true;
  if (!profile.mountAllTools) return false;
  return true;
}


export function modelCanUseTool(profile: AgentProfile, tool: { id: string; category: string }): boolean {
  if (profile.id === 'subagent' || profile.id === 'git-merge-worker') return profileCanUseTool(profile, tool);
  return profileCanUseTool(profile, tool) ||
    ["context.read", "tools.invalid"].includes(tool.id) ||
    tool.category === "skill" || tool.category === "mcp";
}











export function isToolMountedForSession(session: AgentSession, tool: { id: string }): boolean {
  if (tool.id === "acceptance.review") {
    if (session.parentSessionId || session.profileId === "git-manager") return false;
    if (flowMarkerOf(session)) return true;
    if (!isSynaxProfile(session.profileId)) return false;
    const mode = workflowMode(session);
    return mode === "chat" || mode === "goal";
  }
  if (tool.id === "task.watch" && session.parentSessionId) return false;
  
  if (isToolWithdrawn(tool.id)) return false;
  
  if (
    tool.id.startsWith('subagent.') &&
    readSessionPermissionConfig(session.sessionMetadata).permissionOverrides?.task === 'deny'
  ) {
    return false;
  }
  if (NATIVE_PROTOCOL_IDS.has(tool.id) && !nativeCapabilitiesEnabled(session)) return false;
  if ((session.parentSessionId || flowMarkerOf(session)?.role === "member") &&
      SESSION_CONTROL_ACTUATOR_TOOL_IDS.has(tool.id)) return false;
  
  
  if (tool.id === "closeout.report" && flowMarkerOf(session)) return false;
  const flowMount = flowRoleMount(session, tool.id);
  if (flowMount !== undefined) return flowMount;
  if (session.profileId === 'git-manager') {
    try { assertGitMrBinding(session.id); } catch { return false; }
    return (GIT_MANAGER_TOOL_IDS as readonly string[]).includes(tool.id);
  }
  
  if (
    tool.id.startsWith('subagent.') &&
    !session.parentSessionId &&
    workflowMode(session) === 'super'
  ) {
    return false;
  }
  if (tool.id.startsWith('super.')) {
    if (session.parentSessionId) return false;
    const mode = workflowMode(session);
    if (mode === 'super') return true;
    
    return isSynaxProfile(session.profileId) && (mode === 'chat' || mode === 'goal') &&
      (tool.id === 'super.message' || tool.id === 'super.close') &&
      openSuperRuns(session.sessionMetadata).length > 0;
  }
  const mode = workflowMode(session);
  if (tool.id === 'goal.update') return mode === 'goal' && !session.parentSessionId;
  if (tool.id === 'plan.propose') return mode === 'chat' || mode === 'plan' || mode === 'goal';
  if (tool.id === 'plan.execute') {
    return mode === 'plan' || mode === 'goal' ||
      (mode === 'chat' && getStoredPlan(controlRoot(session).id)?.status === 'saved');
  }
  return true;
}



const PROJECT_MEMORY_SWITCH = memorySwitchConfigPath(DATA_ROOT);
const FLOW_MEMBER_ONLY = ["flow.post", "flow.message.read", "thread.", "peer."];
interface FlowRoleMarker {
  role?: unknown;
  channelKind?: unknown;
}

function flowMarkerOf(session: AgentSession): FlowRoleMarker | null {
  const flow = (session.sessionMetadata as { flow?: unknown } | null)?.flow;
  return flow && typeof flow === "object" ? (flow as FlowRoleMarker) : null;
}

const matches = (prefixes: readonly string[], toolId: string) =>
  prefixes.some((p) => toolId === p || (p.endsWith(".") && toolId.startsWith(p)));

export function flowRoleMount(session: AgentSession, toolId: string): boolean | undefined {
  const marker = flowMarkerOf(session);
  if (isFlowBackgroundTool(toolId)) {
    if (marker?.role !== "member" && (marker?.role !== "executor" || toolId === "flow.background.propose")) return false;
    return readMemoryEnabled(PROJECT_MEMORY_SWITCH);
  }
  if (matches(FLOW_MEMBER_ONLY, toolId)) return marker?.role === "member";
  return undefined;
}

export function directFlowMember(session: AgentSession): boolean {
  const marker = flowMarkerOf(session);
  return marker?.role === "member" && marker.channelKind === "direct";
}











export function flowResidentToolIds(session: AgentSession, toolIds: Iterable<string>): Set<string> {
  const resident = new Set<string>();
  if (!flowMarkerOf(session)) return resident;
  for (const toolId of toolIds) if (flowRoleMount(session, toolId) === true) resident.add(toolId);
  return resident;
}
