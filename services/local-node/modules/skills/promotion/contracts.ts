








export interface RunDigest {
  schema: 1;
  sessionId: string;
  runId: string;
  projectId: string;
  createdAt: string;
  
  tools: string[];
  
  clean: boolean;
  
  fingerprint: string;
}

export type PromotionAction = 'promote' | 'skip';

export interface PromotionPlanEntry {
  fingerprint: string;
  name: string;
  tools: string[];
  
  sessions: string[];
  action: PromotionAction;
  
  reason?: string;
}

export interface PromotionOutcome {
  promoted: string[];
  skipped: Array<{ fingerprint: string; reason: string }>;
  retired: string[];
}


export interface GeneratedSkillRecord {
  schema: 1;
  fingerprint: string;
  sessions: string[];
  createdAt: string;
  trialUntil: string;
}
