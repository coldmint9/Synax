import { createHash } from "node:crypto";
import type { AgentRun, StructuredToolCall } from "./contracts.js";
import { agentRuntimeStore } from "./session-store.js";
import type { CustomSubagent } from "./subagent-config.js";
import { hasReusableLoadedSkill } from "./skill-context.js";
import { stripLegacyCuaMounts } from "../../infrastructure/mcp/runtime-cua-config.js";
import { AgentNotFoundError } from "./runtime-errors.js";
import { builtinSkillRetirement } from "../skills/retired-builtins.js";
import { skillRegistry } from "../skills/skill-registry.js";

export interface TurnReference {
  kind: "skill" | "mcp" | "file" | "subagent";
  id: string;
  label?: string;
}


export interface TurnReferenceOption extends TurnReference {
  recent?: boolean;
  description?: string;
}

export interface TurnReferenceContext {
  references: TurnReference[];
  content: string;
  skillIds: string[];
  mcpServerIds: string[];
  
  subagentProfiles?: CustomSubagent[];
}








const stagedTurnReferences = new Map<
  string,
  { context: TurnReferenceContext }
>();

export function stageTurnReferences(
  sessionId: string,
  context: TurnReferenceContext | undefined,
): () => void {
  if (!context) return () => {};
  const entry = { context };
  stagedTurnReferences.set(sessionId, entry);
  return () => {
    if (stagedTurnReferences.get(sessionId) === entry)
      stagedTurnReferences.delete(sessionId);
  };
}


export function activeTurnReferences(
  sessionId: string,
): TurnReferenceContext | undefined {
  const staged = stagedTurnReferences.get(sessionId);
  if (staged?.context) return staged.context;
  const session = agentRuntimeStore.getSession(sessionId);
  if (staged || !session.activeRunId) return undefined;
  const metadata = agentRuntimeStore.getRun(session.activeRunId).metadata;
  
  
  return (metadata.turnReferences ??
    (metadata.runtime as { input?: { referenceContext?: unknown } } | undefined)
      ?.input?.referenceContext) as TurnReferenceContext | undefined;
}

export function effectiveTurnMcpIds(sessionId: string): string[] {
  const selected = activeTurnReferences(sessionId);
  const session = agentRuntimeStore.getSession(sessionId);
  const explicit = selected?.mcpServerIds;
  return stripLegacyCuaMounts(explicit?.length ? explicit : session.mcpServerIds ?? []);
}



export function pendingTurnReferenceSkillLoads(
  sessionId: string,
  pendingRun?: Pick<AgentRun, "id" | "metadata"> & Partial<Pick<AgentRun, "triggerMessageId">>,
  defaultSkillIds: readonly string[] = [],
): StructuredToolCall[] {
  const selected = activeTurnReferences(sessionId);
  const session = agentRuntimeStore.getSession(sessionId);
  const skillIds = [...new Set([...session.skillIds, ...selected?.skillIds ?? [], ...defaultSkillIds])];
  if (!skillIds.length) return [];
  const run = pendingRun ?? (session.activeRunId ? agentRuntimeStore.getRun(session.activeRunId) : undefined);
  if (!run) return [];
  const inputId =
    run.metadata.turnReferenceInputId ?? run.triggerMessageId ?? run.id;
  const called = new Set(
    agentRuntimeStore
      .listRunToolCalls(run.id)
      .map((call) => call.modelToolCallId),
  );
  return skillIds
    .filter(id => !builtinSkillRetirement(id))
    .map((skillId) => ({
      id: `turn_skill_${createHash("sha256")
        .update(JSON.stringify([run.id, inputId, skillId]))
        .digest("hex")
        .slice(0, 24)}`,
      toolId: "skill.load",
      args: { skillId },
      reason: "Load a configured skill for this turn.",
    }))
    .filter((call) => !called.has(call.id) && !hasReusableLoadedSkill(sessionId, call.args.skillId))
    .filter(call => {
      const { skillId } = call.args;
      if (!skillId.startsWith("project/") && !skillId.startsWith("synax-builtin/")) return true;
      try {
        return Boolean(skillRegistry.getSummary(skillId, session.projectId).installPath);
      } catch (error) {
        if (error instanceof AgentNotFoundError) return false;
        throw error;
      }
    });
}
