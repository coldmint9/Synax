import type { AgentSession } from '../contracts.js';


export const PARENT_STOP_STATUSES = ['paused', 'stopping', 'cancelled', 'interrupted', 'failed'] as const;

export type ParentStopReason = 'runtime-control' | 'session-stopped';


export type ParentFenceSession = Pick<AgentSession, 'status' | 'sessionMetadata'>;











export function parentStopReason(parent: ParentFenceSession): ParentStopReason | undefined {
  if (parent.sessionMetadata?.runtimeControl) return 'runtime-control';
  return (PARENT_STOP_STATUSES as readonly string[]).includes(parent.status) ? 'session-stopped' : undefined;
}


export function parentFenceEvidence(parent: ParentFenceSession & { activeRunId?: string | null }) {
  return {
    status: parent.status,
    activeRunId: parent.activeRunId ?? null,
    manualStop: Boolean(parent.sessionMetadata?.manualStop),
    runtimeControl: parent.sessionMetadata?.runtimeControl ?? null,
  };
}
