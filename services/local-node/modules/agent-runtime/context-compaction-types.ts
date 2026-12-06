export interface ContextCompactionEstimate {
  modelRef: string;
  total: number;
  limit: number;
  completedAt: string;
}

export interface ContextCompactionState {
  id: string;
  runId?: string;
  stepId?: string;
  checkpointId?: string;
  throughStepId?: string;
  throughRevision?: number;
  boundaryAt?: string;
  status: "running" | "completed" | "failed";
  startedAt: string;
  completedAt?: string;
  requestId: string | null;
  originalTokens?: number;
  compressedTokens?: number;
  messageCount?: number;
  compacted?: boolean;
  estimate?: ContextCompactionEstimate;
  error?: string;
  

  progress?: number;
}
