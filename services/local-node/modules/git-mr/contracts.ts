
export type MergeStrategy = "merge_commit" | "squash" | "ff_only";
export type MergeStatus =
  | "draft"
  | "preparing"
  | "conflicted"
  | "ready"
  | "applying"
  | "merged"
  | "noop"
  | "cancelled"
  | "failed"
  | "interrupted";
export interface MergeStep {
  branch: string;
  oid: string;
  status: "pending" | "merging" | "conflicted" | "completed" | "noop";
  inputOid?: string;
  outputOid?: string;
}
export interface MergeRequestInput {
  rootId?: string;
  title: string;
  target: string;
  sources: string[];
  strategy: MergeStrategy;
  autoFinalize?: boolean;
  allowCheckedOutTarget?: boolean;
}
export interface MergeRequest {
  id: string;
  projectId: string;
  rootId?: string;
  title: string;
  target: string;
  targetOid: string;
  strategy: MergeStrategy;
  steps: MergeStep[];
  status: MergeStatus;
  version: number;
  currentStep: number;
  candidateOid?: string;
  candidateTree?: string;
  worktree?: string;
  repository: string;
  commonDir: string;
  location?:
    | { kind: "host"; path: string }
    | { kind: "wsl"; distribution: string; path: string };
  createdAt: string;
  updatedAt: string;
  
  autoFinalize: boolean;
  allowCheckedOutTarget: boolean;
  error?: string;
  events: { at: string; message: string }[];
  agentSessionId?: string;
  application?: { candidateOid: string; targetOid: string; startedAt: string };
}
export interface MergeFile {
  id: string;
  path: string;
  status: string;
  conflicted: boolean;
  kind: "text" | "binary" | "structural";
  base: string;
  target: string;
  source: string;
  result: string;
  revision: string;
  baseExists: boolean;
  targetExists: boolean;
  sourceExists: boolean;
  reason?: string;
  resolutionState?: unknown;
  targetLabel?: string;
  sourceLabel?: string;
  baseLabel?: string;
  contentState?: 'complete' | 'partial';
  editable?: boolean;
  byteSizes?: Record<MergeFileSide, number>;
  truncatedSides?: MergeFileSide[];
  
  sliceLimitBytes?: number;
}
export type MergeFileSide = 'base' | 'target' | 'source' | 'result';
export interface MergeFileSliceInput {
  side: MergeFileSide;
  byteOffset: number;
  maxBytes: number;
  expectedRevision: string;
}
export interface MergeFileSlice {
  path: string;
  content: string;
  byteOffset: number;
  nextByteOffset: number;
  totalBytes: number;
  eof: boolean;
  revision: string;
}
export interface MergeFileSummary {
  id: string;
  path: string;
  status: string;
  conflicted: boolean;
}
export interface MergeFileSave {
  expectedRevision: string;
  content?: string;
  choice?: "target" | "source" | "delete";
  resolve: boolean;
  resolutionState?: unknown;
}
export interface MergeProposal {
  id: string;
  mrId: string;
  fileId: string;
  revision: string;
  content: string;
  rationale: string;
  createdAt: string;
}
