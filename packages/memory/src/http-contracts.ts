import type {
  CorrectionCause,
  CorrectionEnforcement,
  CorrectionSeverity,
  CorrectionStatus,
  CorrectionEvidence,
  CorrectionRootCause,
  CorrectionTrigger,
  GuardRule,
  GuardSpec,
  MemoryOrigin,
  MemoryScope,
  MemoryStatus,
} from "./contracts.js";

export interface GuardItem extends GuardSpec {
  rules: GuardRule[];
}

export interface CorrectionItem {
  id: string;
  projectId: string;
  scope: MemoryScope;
  subjectId: string | null;
  title: string;
  recordStatus: MemoryStatus;
  correction: {
    status: CorrectionStatus;
    severity: CorrectionSeverity;
    cause: CorrectionCause;
    enforcement: CorrectionEnforcement;
    occurrences: number;
    firstOccurredAt: string;
    lastOccurredAt: string;
    trigger: CorrectionTrigger | null;
    rootCause: CorrectionRootCause | null;
    guardRules: GuardRule[];
    evidence: Pick<CorrectionEvidence, "sessionId" | "runId" | "stepId"> | null;
  };
  origin: Pick<MemoryOrigin, "source" | "sessionId" | "runId" | "stepId">;
  createdAt: string;
  updatedAt: string;
}
