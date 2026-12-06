export interface SessionEnvironmentOutputs {
  sessionId: string;
  projectId: string;
  checkoutRootId: string;
  byRoot: Record<string, string[]>;
  editedPathsByRoot: Record<string, string[]>;
  refreshedAt: string;
}

export interface SessionEnvironmentFileView {
  workspacePath?: string;
  sessionId: string;
  path: string;
  kind: "diff" | "input";
  content: string;
  truncated: boolean;
  originalContent?: string;
  modifiedContent?: string;
}

export interface SessionGitCommitSummary {
  sha: string;
  subject: string;
  body: string;
  author: string;
  email: string;
  authoredAt: string;
}

export interface SessionGitCommitsToPushResult {
  rootId: string;
  branch: string;
  headCommitSha: string;
  upstream: string;
  commits: SessionGitCommitSummary[];
}
