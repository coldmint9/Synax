





export interface GitWorktreeChange {
  
  path: string;
  
  code: string;
  
  staged: boolean;
}

export interface GitCommitPreview {
  branch: string | null;
  head: string;
  upstream: string | null;
  
  ahead: number;
  files: GitWorktreeChange[];
  truncated: boolean;
}

export interface GitCommitInput {
  message: string;
  
  paths?: string[];
  push?: boolean;
  expectedHead: string;
}

export interface GitCommitResult {
  head: string;
  branch: string;
  upstream: string | null;
  
  files: number;
  pushed: boolean;
  output: string;
}

export interface GitPushCommit {
  id: string;
  subject: string;
  author: string;
  authoredAt: string;
}

export interface GitPushReview {
  branch: string;
  upstream: string;
  head: string;
  commits: GitPushCommit[];
}

export interface GitPushInput {
  expectedHead: string;
  expectedBranch: string;
  expectedUpstream: string;
}

export interface GitPushResult {
  head: string;
  branch: string;
  upstream: string;
  
  pushed: number;
  output: string;
}
