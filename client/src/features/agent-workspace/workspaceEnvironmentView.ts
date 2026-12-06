import type {
  SessionEnvironmentFile,
  SessionEnvironmentOutputs,
  SessionEnvironmentRoots,
  SessionEnvironmentSubagent,
  SessionEnvironmentSubagents,
  WorkspaceRepositoryGit,
} from "../../adapters/transport/agentRuntime";











export interface WorkspaceEnvironmentRepository {
  rootId: string;
  name: string;
  status: "ready" | "missing" | "not_repository" | "error";
  workspacePath: string;
  branch: string;
  headCommitSha: string;
  unpushedCommitCount?: number;
  
  behindCommitCount?: number;
  dirty: boolean;
  additions: number;
  deletions: number;
  changedFiles: SessionEnvironmentFile[];
  
  agentChangedFiles: SessionEnvironmentFile[];
  outputFiles: string[];
}

export interface WorkspaceEnvironmentView extends WorkspaceEnvironmentRepository {
  sessionId: string;
  projectId: string;
  repositories: WorkspaceEnvironmentRepository[];
  subagents: SessionEnvironmentSubagent[];
  refreshedAt: string;
}

export interface WorkspaceEnvironmentInput {
  sessionId: string;
  roots: SessionEnvironmentRoots | null;
  git: { repositories: WorkspaceRepositoryGit[] } | null;
  outputs?: SessionEnvironmentOutputs | null;
  subagents?: SessionEnvironmentSubagents | null;
}

export function buildWorkspaceEnvironmentView({
  sessionId,
  roots,
  git,
  outputs,
  subagents,
}: WorkspaceEnvironmentInput): WorkspaceEnvironmentView | null {
  const rootList = roots?.repositories ?? [];
  if (rootList.length === 0) return null;
  const factsByRoot = new Map(
    (git?.repositories ?? []).map((facts) => [facts.rootId, facts]),
  );
  const repositories: WorkspaceEnvironmentRepository[] = rootList.map((root) => {
    const candidate = factsByRoot.get(root.rootId);
    
    const facts = candidate?.workspacePath === root.workspacePath ? candidate : undefined;
    const edited = new Set(outputs?.editedPathsByRoot[root.rootId] ?? []);
    const changedFiles = facts?.changedFiles ?? [];
    return {
      rootId: root.rootId,
      name: root.name,
      status: facts?.status ?? root.status,
      workspacePath: facts?.workspacePath ?? root.workspacePath,
      branch: facts?.branch ?? "",
      headCommitSha: facts?.headCommitSha ?? "",
      unpushedCommitCount: facts?.unpushedCommitCount ?? 0,
      behindCommitCount: facts?.behindCommitCount ?? 0,
      dirty: facts?.dirty ?? false,
      additions: facts?.additions ?? 0,
      deletions: facts?.deletions ?? 0,
      changedFiles,
      agentChangedFiles: changedFiles.filter((file) => edited.has(file.path)),
      outputFiles: outputs?.byRoot[root.rootId] ?? [],
    };
  });
  const current = repositories[0];
  return {
    ...current,
    sessionId: roots?.sessionId ?? sessionId,
    projectId: roots?.projectId ?? "",
    repositories,
    subagents: subagents?.subagents ?? [],
    refreshedAt: roots?.refreshedAt ?? "",
  };
}
