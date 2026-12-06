export interface CorrectionRow {
  id: string;
  projectId: string;
  scope?: 'project' | 'user';
  subjectId?: string;
  title: string;
  status: string;
  correction?: {
    status: string;
    severity: 'low' | 'medium' | 'high';
    cause: string;
    enforcement: string;
    occurrences: number;
    firstOccurredAt: string;
    lastOccurredAt: string;
    remedy: string | null;
    trigger?: string;
    rootCause?: string;
    violatedRule?: string | null;
    expected?: string | null;
    did?: string | null;
    lesson?: string | null;
    guardRules?: Array<{ tool?: string; pathGlob?: string; commandRegex?: string }>;
    evidence?: { runId?: string | null } | null;
  };
}

export interface LearnedGuardRule {
  tool?: string;
  pathGlob?: string;
  commandRegex?: string;
}

export interface LearningDraft {
  source: 'reflect' | 'correct' | 'automate-me';
  level: 'guard' | 'check' | 'prose' | 'backlog';
  name: string;
  title: string;
  description: string;
  body: string;
  guardRules: LearnedGuardRule[];
  evidence: {
    occurrences: number;
    sessions: number;
    firstAt: string | null;
    lastAt: string | null;
  };
}

export interface PreparedLearnedSkill extends LearningDraft {
  contentDigest: string;
}
