




import { createHash } from "node:crypto";
import type { AgentRun, StructuredToolCall } from "./contracts.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { hasReusableLoadedSkill } from "./skill-context.js";
import { activeTurnReferences } from "./turn-reference-state.js";
import { parseFlowCapabilityAssembly } from "../flow/capability-assembly.js";
import {
  assemblePerfDisciplineSkills,
  type PerfDisciplineSignals,
} from "./perf-discipline-policy.js";

function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map(textOf).filter(Boolean).join("\n");
  if (content && typeof content === "object") {
    const record = content as Record<string, unknown>;
    if (typeof record.text === "string") return record.text;
    if (typeof record.content === "string") return record.content;
  }
  return "";
}

export function collectPerfDisciplineSignals(
  sessionId: string,
  pendingRun?: Pick<AgentRun, "id" | "metadata"> & Partial<Pick<AgentRun, "triggerMessageId">>,
): PerfDisciplineSignals {
  const session = store.getSession(sessionId);
  const run = pendingRun ?? (session.activeRunId ? store.getRun(session.activeRunId) : undefined);
  const messageId = run?.triggerMessageId ?? (typeof run?.metadata.turnReferenceInputId === "string"
    ? run.metadata.turnReferenceInputId
    : undefined);
  const message = messageId ? store.getMessage(sessionId, messageId) : undefined;
  const references = activeTurnReferences(sessionId);
  const paths = (references?.references ?? [])
    .filter((reference) => reference.kind === "file")
    .flatMap((reference) => [reference.id, reference.label ?? ""]);
  const flow = session.sessionMetadata?.flow;
  const assembly = parseFlowCapabilityAssembly(
    flow && typeof flow === "object" ? (flow as { assembly?: unknown }).assembly : undefined,
  );
  return {
    message: message ? textOf(message.content) : "",
    paths,
    stance: assembly?.stance,
  };
}

export function pendingPerfDisciplineSkillLoads(
  sessionId: string,
  pendingRun?: Pick<AgentRun, "id" | "metadata"> & Partial<Pick<AgentRun, "triggerMessageId">>,
): StructuredToolCall[] {
  const session = store.getSession(sessionId);
  const run = pendingRun ?? (session.activeRunId ? store.getRun(session.activeRunId) : undefined);
  if (!run) return [];
  const skillIds = assemblePerfDisciplineSkills(collectPerfDisciplineSignals(sessionId, run));
  if (!skillIds.length) return [];
  const inputId = run.metadata.turnReferenceInputId ?? run.triggerMessageId ?? run.id;
  const called = new Set(store.listRunToolCalls(run.id).map((call) => call.modelToolCallId));
  return skillIds
    .map((skillId) => ({
      id: `turn_skill_${createHash("sha256")
        .update(JSON.stringify([run.id, inputId, skillId]))
        .digest("hex")
        .slice(0, 24)}`,
      toolId: "skill.load",
      args: { skillId },
      reason: "Load perf-discipline before UI, animation, list, or client rendering work.",
    }))
    .filter((call) => !called.has(call.id) && !hasReusableLoadedSkill(sessionId, call.args.skillId));
}
