










export type MemoryKind =
  | 'pattern'
  | 'decision'
  | 'preference'
  | 'convention'
  | 'insight'
  | 'risk'
  | 'correction';

export type MemoryStatus = 'active' | 'archived' | 'superseded';








export type MemoryScope = 'project' | 'user';







export const MEMORY_FACETS = [
  'identity',
  'preference',
  'expertise',
  'workflow',
  'decision',
  'convention',
  'risk',
  'constraint',
] as const;

export type MemoryFacet = (typeof MEMORY_FACETS)[number];

export type CorrectionSeverity = 'low' | 'medium' | 'high';


export type CorrectionCause = 'user' | 'review' | 'test' | 'runtime' | 'policy';


export type CorrectionEnforcement = 'advise' | 'require' | 'block';

export type CorrectionStatus = 'active' | 'exception' | 'resolved' | 'superseded';







export type CorrectionRootCause =
  | 'rule-not-read'
  | 'rule-ignored'
  | 'memory-stale'
  | 'overgeneralized'
  | 'unverified'
  | 'tool-misuse'
  | 'scope-creep'
  | 'expression';

export type CorrectionTrigger = 'user-pushback' | 'repeated' | 'revert' | 'manual';


export interface CorrectionEvidence {
  sessionId: string | null;
  runId: string | null;
  stepId: string | null;
  toolCallId: string | null;
  messageId?: string | null;
}







export interface GuardRule {
  
  tool?: string;
  
  pathGlob?: string;
  
  commandRegex?: string;
}







export interface CorrectionDetail {
  status: CorrectionStatus;
  severity: CorrectionSeverity;
  cause: CorrectionCause;
  enforcement: CorrectionEnforcement;
  
  occurrences: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  
  remedy: string | null;
  
  trigger?: CorrectionTrigger;
  
  rootCause?: CorrectionRootCause;
  
  violatedRule?: string | null;
  
  expected?: string | null;
  
  did?: string | null;
  
  lesson?: string | null;
  
  guardRules?: GuardRule[];
  
  evidence?: CorrectionEvidence | null;
}

export type CorrectionInput = Partial<
  Pick<
    CorrectionDetail,
    | 'status'
    | 'severity'
    | 'cause'
    | 'enforcement'
    | 'remedy'
    | 'trigger'
    | 'rootCause'
    | 'violatedRule'
    | 'expected'
    | 'did'
    | 'lesson'
    | 'guardRules'
    | 'evidence'
  >
>;


export interface GuardSpec {
  id: string;
  statement: string;
  severity: CorrectionSeverity;
  enforcement: CorrectionEnforcement;
  occurrences: number;
  lastOccurredAt: string;
  
  rules?: GuardRule[];
}

export type MemoryOriginSource = 'agent' | 'user' | 'distilled';

export interface MemoryOrigin {
  source: MemoryOriginSource;
  sessionId: string | null;
  runId: string | null;
  stepId: string | null;
  toolCallId: string | null;
}

export interface MemoryStats {
  retrievals: number;
  lastRetrievedAt: string | null;
  accepted: number;
  rejected: number;
}

export interface MemoryRecord {
  schema: 1;
  id: string;
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  tags: string[];
  confidence: number;
  
  key: string;
  origin: MemoryOrigin;
  supersedes: string[];
  stats: MemoryStats;
  status: MemoryStatus;
  createdAt: string;
  updatedAt: string;
  expiresAt: string | null;
  
  scope?: MemoryScope;
  
  subjectId?: string;
  
  facet?: MemoryFacet;
  
  pinned?: boolean;
  



  seenIn?: string[];
  
  correction?: CorrectionDetail;
}

export interface MemoryQuery {
  projectId: string;
  text: string;
  
  focusText?: string;
  kinds?: readonly MemoryKind[];
  limit?: number;
  
  now?: string;
  
  scope?: MemoryScope;
  
  subjectId?: string;
}

export interface MemoryHit {
  record: MemoryRecord;
  score: number;
}

export interface MemoryInjectionPlan {
  ids: string[];
  tokens: number;
  truncated: string[];
  skipped: number;
}

export interface MemoryWriteCandidate {
  projectId: string;
  kind: MemoryKind;
  title: string;
  content: string;
  tags?: string[];
  confidence?: number;
  supersedes?: string[];
  origin: Omit<MemoryOrigin, 'source'> & { source?: MemoryOriginSource };
  
  scope?: MemoryScope;
  subjectId?: string;
  facet?: MemoryFacet;
  
  pinned?: boolean;
  
  correction?: CorrectionInput;
}

export type MemoryWriteRejection =
  | 'secret'
  | 'code-block'
  | 'too-long'
  | 'too-short'
  | 'quota'
  | 'rate-limited'
  
  | 'read-only'
  
  | 'unavailable';

export type MemoryWriteResult =
  | { status: 'created' | 'merged' | 'replaced'; record: MemoryRecord }
  | { status: 'rejected'; reason: MemoryWriteRejection };








export const CONTEXT_SECTION_IDS = [
  'user-profile',
  'project-brief',
  'memory-guards',
  'project-memory',
] as const;

export type ContextSectionId = (typeof CONTEXT_SECTION_IDS)[number];

export interface ContextSection {
  id: ContextSectionId;
  label: string;
  content: string;
  tokens: number;
  ids: string[];
}





export interface ContextContributionInput {
  projectId: string;
  sessionId: string;
  text: string;
  
  focusText?: string;
  budgetTokens: number;
  question: 'prompt' | 'retrieval';
  
  subjectId?: string;
}

export interface ContextContribution {
  content: string;
  includedIds: string[];
  tokens: number;
  
  sections?: ContextSection[];
}

export interface ContextContributor {
  id: string;
  contribute(
    input: ContextContributionInput,
  ): Promise<ContextContribution | null>;
}
