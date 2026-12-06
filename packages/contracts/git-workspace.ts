export interface GitBranchSummary {
  name: string;
  head: string;
  upstream: string | null;
  checkedOutPath: string | null;
}

export interface GitRemoteBranchSummary {
  name: string;
  remote: string;
  branch: string;
}

export interface GitCommitSummary {
  id: string;
  parents: string[];
  subject: string;
  author: string;
  authoredAt: string;
  refs: string[];
  rebase: boolean;
}

export interface GitRemoteSyncCommit {
  id: string;
  subject: string;
  author: string;
  authoredAt: string;
}

export interface GitRemoteSyncPreview {
  branch: string | null;
  upstream: string | null;
  behind: number;
  ahead: number;
  head: string;
  dirtyFiles: string[];
  commits: GitRemoteSyncCommit[];
}

export interface GitRemoteSyncInput {
  expectedHead?: string;
  strategy?: "ff-only" | "merge";
}

export type GitRemoteSyncStatus = "up-to-date" | "fast-forward" | "merged" | "conflicted";

export interface GitRemoteSyncResult {
  status: GitRemoteSyncStatus;
  branch: string | null;
  upstream: string | null;
  behind: number;
  ahead: number;
  head: string;
  files: string[];
}

export interface GitWorktreeSummary {
  path: string;
  head: string;
  branch: string | null;
  detached: boolean;
  primary: boolean;
  locked: boolean;
  prunable: boolean;
  managed: boolean;
  dirty: boolean;
  sessionCount: number;
  activeSessionCount?: number;
  statusKnown?: boolean;
}
