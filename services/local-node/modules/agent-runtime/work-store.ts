import { createHash } from "node:crypto";
import type { ContextMemorySnapshot } from './context-memory.js';
import type { RuntimeContentPart } from './content-parts.js';
import { agentRuntimeStore as store } from './session-store.js';
import { makeRuntimeId, nowIso } from './runtime-ids.js';

export interface WorkEvidence {
  criterion: string;
  summary: string;
  toolCallIds?: string[];
  artifactIds?: string[];
}
export interface WorkCheckpoint {
  
  epoch?: number;
  memory?: ContextMemorySnapshot;
  throughStepId: string;
  summary: string;
  createdAt: string;
}
export interface VerificationRecord {
  runId: string | null;
  toolCallId: string;
  criterion: string;
  purpose: string;
  command: string;
  workdir: string;
  scope: string[];
  fingerprint: string;
  changeVersion: number;
  status: "success" | "failed" | "interrupted";
  startedAt: string;
  completedAt: string;
  external: boolean;
  risk?: string;
}
export interface WorkLedgerEntry {
  
  key: string;
  
  outcome: string;
  count: number;
  at: string;
}
export interface WorkRecord {
  id: string;
  sessionId: string;
  parentWorkId: string | null;
  objective: string;
  requirements: Array<{
    messageId: string;
    
    text: string;
    
    textDigest?: string;
    contentParts?: RuntimeContentPart[];
  }>;
  status: "active" | "waiting" | "closing" | "completed" | "cancelled";
  planRevision: number | null;
  planSnapshot?: Record<string, unknown>;
  acceptanceCriteria: string[];
  evidence: WorkEvidence[];
  remaining: string[];
  nextAction: string | null;
  expectedEvidence: string | null;
  progressVersion: number;
  changeVersion: number;
  ledger: WorkLedgerEntry[];
  observedSteps: string[];
  noProgressSteps: number;
  decisionFailures: number;
  
  idleRounds?: number;
  
  acceptedCount?: number;
  checkpoint: WorkCheckpoint | null;
  verifications: VerificationRecord[];
  changedPaths: string[];
  hasChanges: boolean;
  

  workspaceDirty?: boolean;
  legacyEvidenceIncomplete: boolean;
  result: string | null;
  reason: string | null;
  createdAt: string;
  updatedAt: string;
  
  dropped?: { evidence?: number; verifications?: number; changedPaths?: number; at: string };
}


export function shallowDiff(
  previous: Record<string, unknown>,
  next: Record<string, unknown>,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(next))
    if (JSON.stringify(previous[key]) !== JSON.stringify(value)) patch[key] = value;
  for (const key of Object.keys(previous)) if (!(key in next)) patch[key] = null;
  return patch;
}


export const WORK_EVIDENCE_LIMIT = 200;
export const WORK_VERIFICATION_LIMIT = 200;
export const WORK_CHANGED_PATHS_LIMIT = 2000;
export const WORK_REQUIREMENT_PREVIEW_CHARS = 4096;

function trimTail<T>(list: T[], limit: number): { list: T[]; dropped: number } {
  if (list.length <= limit) return { list, dropped: 0 };
  return { list: list.slice(-limit), dropped: list.length - limit };
}










export function boundWorkRecord(work: WorkRecord): WorkRecord {
  const requirements = work.requirements.map((entry) =>
    entry.text.length <= WORK_REQUIREMENT_PREVIEW_CHARS
      ? entry
      : {
          ...entry,
          text: `${entry.text.slice(0, WORK_REQUIREMENT_PREVIEW_CHARS)}\n…[truncated: ${entry.text.length - WORK_REQUIREMENT_PREVIEW_CHARS} more characters]`,
          textDigest: createHash("sha256").update(entry.text).digest("hex"),
        },
  );
  const evidence = trimTail(work.evidence, WORK_EVIDENCE_LIMIT);
  const verifications = trimTail(work.verifications, WORK_VERIFICATION_LIMIT);
  const changedPaths = trimTail(work.changedPaths, WORK_CHANGED_PATHS_LIMIT);
  const droppedNow = {
    evidence: evidence.dropped,
    verifications: verifications.dropped,
    changedPaths: changedPaths.dropped,
  };
  if (!droppedNow.evidence && !droppedNow.verifications && !droppedNow.changedPaths && requirements.every((entry, index) => entry === work.requirements[index]))
    return work;
  return {
    ...work,
    requirements,
    evidence: evidence.list,
    verifications: verifications.list,
    changedPaths: changedPaths.list,
    ...(droppedNow.evidence || droppedNow.verifications || droppedNow.changedPaths
      ? {
          dropped: {
            evidence: (work.dropped?.evidence ?? 0) + droppedNow.evidence,
            verifications: (work.dropped?.verifications ?? 0) + droppedNow.verifications,
            changedPaths: (work.dropped?.changedPaths ?? 0) + droppedNow.changedPaths,
            at: nowIso(),
          },
        }
      : {}),
  };
}

export const workStore = {
  get(id: string): WorkRecord | null {
    return store.getRecord<WorkRecord>('work',id) ?? null;
  },
  current(sessionId: string): WorkRecord | null {
    const id = store.getSession(sessionId).sessionMetadata?.activeWorkId;
    const work = typeof id === "string" ? this.get(id) : null;
    return work?.sessionId === sessionId ? work : null;
  },
  save(work: WorkRecord): WorkRecord {
    
    return store.saveRecord('work', boundWorkRecord({...work, updatedAt: nowIso()}));
  },
  






  patch(work: WorkRecord): WorkRecord {
    const previous = this.get(work.id);
    const next: WorkRecord = {...work, updatedAt: nowIso()};
    if (!previous) return this.save(next);
    store.patchRecord(
      'work',
      next,
      shallowDiff(
        previous as unknown as Record<string, unknown>,
        next as unknown as Record<string, unknown>,
      ),
    );
    return next;
  },
  create(sessionId: string, objective: string, legacy = false): WorkRecord {
    const session = store.getSession(sessionId);
    const parent = session.parentSessionId && session.sessionMetadata?.subagentKind !== "side-chat"
      ? this.current(session.parentSessionId)
      : null;
    const work: WorkRecord = {
      id: makeRuntimeId("work"),
      sessionId,
      parentWorkId: parent?.id ?? null,
      objective,
      requirements: [],
      status: "active",
      planRevision: null,
      acceptanceCriteria: [],
      evidence: [],
      remaining: [],
      nextAction: null,
      expectedEvidence: null,
      progressVersion: 0,
      changeVersion: 0,
      ledger: [],
      observedSteps: [],
      noProgressSteps: 0,
      decisionFailures: 0,
      idleRounds: 0,
      acceptedCount: 0,
      checkpoint: null,
      verifications: [],
      changedPaths: [],
      hasChanges: false,
      legacyEvidenceIncomplete: legacy,
      result: null,
      reason: null,
      createdAt: nowIso(),
      updatedAt: nowIso(),
    };
    this.save(work);
    store.updateSessionMetadata(sessionId, { activeWorkId: work.id });
    return work;
  },
};
