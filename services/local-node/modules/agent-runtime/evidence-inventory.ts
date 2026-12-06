import type { ToolCallRecord } from './contracts.js';
import { agentRuntimeStore as store } from './session-store.js';
import { workStore, type WorkRecord } from './work-store.js';











export const NON_PROOF_TOOLS = new Set([
  'agent.adapt',
  'context.read',
  'goal.update',
  'human.ask',
  'mode.switch',
  'plan.execute',
  'plan.propose',
  'skill.load',
  'subagent.delegate',
  'task.create',
  'task.get',
  'task.list',
  'task.update',
  'tools.invalid',
]);

export function isSuccessfulProofCall(call: ToolCallRecord): boolean {
  const out = call.outputRef as { error?: unknown; exitCode?: number; verification?: { status: string } } | null;
  return ['completed', 'compacted'].includes(call.status) && !call.error && out !== null && !out.error
    && (!Object.hasOwn(out, 'exitCode') || out.exitCode === 0)
    && (!out.verification || out.verification.status === 'success') && !NON_PROOF_TOOLS.has(call.toolId);
}

export interface PlanExecutionBoundary {
  executionId?: string;
  approvedRunId?: string;
  approvedStepIndex?: number;
  
  approvedAt?: string;
}









export function belongsToPlanExecution(call: ToolCallRecord, plan: PlanExecutionBoundary | undefined): boolean {
  if (!plan?.executionId) return false;
  const run = call.runId ? store.tryGetRun(call.runId) : undefined;
  const bound = run?.metadata.goalExecutionId;
  if (bound) {
    if (bound !== plan.executionId) return false;
    if (call.runId !== plan.approvedRunId) return true;
    
    const step = call.stepId ? store.tryGetRunStep(call.stepId) : undefined;
    if (step) return step.index > (plan.approvedStepIndex ?? -1);
  }
  
  const floor = plan.approvedAt ?? (plan.approvedRunId ? store.tryGetRun(plan.approvedRunId)?.startedAt : undefined);
  return Boolean(floor && call.endedAt && call.endedAt >= floor);
}

export function isGoalProof(call: ToolCallRecord, plan: PlanExecutionBoundary | undefined): boolean {
  return belongsToPlanExecution(call, plan) && isSuccessfulProofCall(call);
}









export function workOwnedCalls(work: WorkRecord): ToolCallRecord[] {
  return store.listSessionTree(work.sessionId).flatMap(s => store.listToolCalls(s.id)).filter(call => {
    if (!call.runId) return false;
    const id = (call.stepId ? store.tryGetRunStep(call.stepId)?.metadata.workId : undefined)
      ?? store.tryGetRun(call.runId)?.metadata.workId;
    if (id === work.id) return true;
    let child = typeof id === 'string' ? workStore.get(id) : null;
    const seen = new Set<string>();
    while (child?.parentWorkId && !seen.has(child.id)) {
      if (child.parentWorkId === work.id) return true;
      seen.add(child.id); child = workStore.get(child.parentWorkId);
    }
    return false;
  });
}


export function workOwners(work: WorkRecord, calls = workOwnedCalls(work)): WorkRecord[] {
  const ids = new Set<string>([work.id]);
  for (const call of calls) {
    const id = call.stepId
      ? store.tryGetRunStep(call.stepId)?.metadata.workId
        ?? (call.runId ? store.tryGetRun(call.runId)?.metadata.workId ?? null : null)
      : null;
    if (typeof id === 'string') ids.add(id);
  }
  return [work, ...[...ids].filter(id => id !== work.id)
    .map(id => workStore.get(id))
    .filter((owner): owner is WorkRecord => owner !== null)];
}
