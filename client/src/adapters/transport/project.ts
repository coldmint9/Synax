import type {
  GitBranchSummary,
  GitRemoteBranchSummary,
  GitCommitSummary,
  GitRemoteSyncPreview,
  GitRemoteSyncInput,
  GitRemoteSyncResult,
  GitWorktreeSummary,
} from "../../../../packages/contracts/git-workspace.js";
export type {
  GitBranchSummary,
  GitRemoteBranchSummary,
  GitCommitSummary,
  GitRemoteSyncCommit,
  GitRemoteSyncPreview,
  GitRemoteSyncInput,
  GitRemoteSyncResult,
  GitWorktreeSummary,
} from "../../../../packages/contracts/git-workspace.js";

import type { ProjectSummary } from "../../shared/state/shellStore";
import { addProject } from "../../shared/state/shellStore";
import type {
  CreateProjectFromRepoRequest,
  CreateProjectFromScratchRequest,
} from "../../shared/contracts/project";
import { apiFetch, type ApiFetchInit } from "./origin";
import {
  listProjects,
  mapToProjectSummary,
} from "./project-list";

const API_BASE = "/api/projects";

export type WorkspaceLocation =
  | { kind: "host"; path: string }
  | { kind: "wsl"; distribution: string; path: string };

export interface DuplicateCheckResult {
  exists: boolean;
  existingId?: string;
  existingName?: string;
  reason?: string;
}

export interface DeleteResult {
  ok: boolean;
  gitCleaned?: boolean;
  gitCleanError?: string;
  backupFile?: string;
}

export interface ProjectStats {
  sessionCount: number;
  nodeCount: number;
  recentRunCount: number;
  lastActivity: string | null;
}


export interface ProjectWorkspaceRoot {
  id: string;
  name: string;
  path: string;
  status: "available" | "missing";
  location?: WorkspaceLocation;
}

export interface ProjectWorkspace {
  roots: ProjectWorkspaceRoot[];
  normalization?: WorkspacePathResolution;
}
export interface WorkspacePathResolution {
  inputLocation: WorkspaceLocation;
  location: WorkspaceLocation;
  name: string;
  redirected: boolean;
  duplicate?: boolean;
}

export interface WorkspaceTreeEntry {
  name: string;
  
  path: string;
  kind: "directory" | "file";
  hasChildren: boolean;
  ignored?: boolean;
  lazy?: boolean;
  childCount?: number;
}

export interface WorkspaceTreeListing {
  projectId: string;
  rootId: string;
  rootName: string;
  rootPath: string;
  
  path: string;
  entries: WorkspaceTreeEntry[];
  truncated: boolean;
  indexing?: boolean;
  indexedAt?: string | null;
  revision?: number;
  nextCursor?: string | null;
}

export type AddProjectReferenceRequest =
  | {
      name?: string;
      location: WorkspaceLocation;
      projectId?: never;
      localPath?: never;
    }
  | { name?: string; localPath: string; projectId?: never; location?: never }
  | { projectId: string; name?: never; localPath?: never; location?: never };

export interface WorkspaceReferenceChanges {
  roots: ProjectWorkspaceRoot[];
  
  normalizations?: WorkspacePathResolution[];
}

export interface GitWorkspaceSummary {
  repositoryRoot: string;
  defaultPath: string;
  
  checkout?: {
    branch: string | null;
    upstream: string | null;
    ahead: number;
    
    behind?: number;
  };
  branches: GitBranchSummary[];
  
  remoteBranches?: GitRemoteBranchSummary[];
  commits: GitCommitSummary[];
  worktrees: GitWorktreeSummary[];
}
export type { GitHistoryPage, GitHistoryRef, GitCommitDetail } from "../../../../services/local-node/modules/git-history-contracts";
export type {
  GitCommitInput,
  GitCommitPreview,
  GitCommitResult,
  GitPushCommit,
  GitPushInput,
  GitPushResult,
  GitPushReview,
  GitWorktreeChange,
} from "../../../../services/local-node/modules/git-sync-contracts";

async function projectRequest<T>(url: string, init?: ApiFetchInit): Promise<T> {
  const resp = await apiFetch(url, init);
  if (!resp.ok) {
    const body = (await resp
      .json()
      .catch(() => ({ error: resp.statusText }))) as { error?: string };
    throw Object.assign(new Error(body.error || `HTTP ${resp.status}`), { status: resp.status });
  }
  return (await resp.json()) as T;
}


function projectJson(method: string, body: unknown): RequestInit {
  return { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) };
}

export const projectApi = {
  resolveWorkspacePath(location: WorkspaceLocation): Promise<WorkspacePathResolution> {
    return projectRequest(`${API_BASE}/workspace-path`, projectJson("POST", { location }));
  },
  previewGitWorktree(id: string, branch: string, rootId?: string): Promise<{ path: string }> {
    const query = new URLSearchParams({ branch });
    if (rootId) query.set("rootId", rootId);
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/git/worktrees/preview?${query}`);
  },
  previewGitWorktreeCleanup(id: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-worktree-management-contracts").GitWorktreeCleanupPreview> {
    const query = new URLSearchParams(rootId ? { rootId } : {});
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/git/worktrees/cleanup?${query}`);
  },
  cleanupGitWorktrees(id: string, paths: string[], rootId?: string): Promise<import("../../../../services/local-node/modules/git-worktree-management-contracts").GitWorktreeCleanupResponse> {
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/git/worktrees/cleanup`, projectJson("POST", { paths, rootId }));
  },
  
  gitWorktreeChanges(id: string, path: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-worktree-management-contracts").GitWorktreeChanges> {
    const query = new URLSearchParams({ path });
    if (rootId) query.set("rootId", rootId);
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/git/worktrees/changes?${query}`);
  },
  previewGitWorktreePrune(id: string, rootId?: string): Promise<{ paths: string[] }> {
    const query = new URLSearchParams(rootId ? { rootId } : {});
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/git/worktrees/prune?${query}`);
  },
  async createWorkspace(body: {
    name: string;
    roots: (
      | { location: WorkspaceLocation; name?: string }
      | { localPath: string; name?: string }
      | { projectId: string }
    )[];
  }): Promise<{ project: ProjectSummary }> {
    const result = await projectRequest<{ project: Record<string, unknown> }>(
      `${API_BASE}/workspaces`,
      projectJson("POST", body),
    );
    const project = mapToProjectSummary(result.project);
    addProject(project);
    return { project };
  },
  getWorkspace(id: string, sessionId?: string): Promise<ProjectWorkspace> {
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/workspace${sessionId ? `?sessionId=${encodeURIComponent(sessionId)}` : ""}`);
  },
  workspaceTreeStatus(id: string, rootId: string, sessionId?: string): Promise<{ revision: number; indexing: boolean }> {
    const query = new URLSearchParams({ rootId });
    if (sessionId) query.set("sessionId", sessionId);
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/tree/status?${query}`, { priority: "low" });
  },
  listWorkspaceTree(
    id: string,
    options: {
      rootId?: string;
      path?: string;
      showHidden?: boolean;
      showIgnored?: boolean;
      limit?: number;
      cursor?: string;
      signal?: AbortSignal;
      sessionId?: string;
    } = {},
  ): Promise<WorkspaceTreeListing> {
    const query = new URLSearchParams();
    if (options.rootId) query.set("rootId", options.rootId);
    if (options.path) query.set("path", options.path);
    if (options.showHidden) query.set("showHidden", "1");
    if (options.showIgnored) query.set("showIgnored", "1");
    if (options.limit) query.set("limit", String(options.limit));
    if (options.cursor) query.set("cursor", options.cursor);
    if (options.sessionId) query.set("sessionId", options.sessionId);
    const suffix = query.toString();
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/tree${suffix ? `?${suffix}` : ""}`,
      { signal: options.signal, priority: "low" },
    );
  },

  
  renameWorkspaceFile(
    id: string,
    body: { path: string; newName: string; rootId?: string },
  ): Promise<{ projectId: string; path: string; previousPath: string }> {
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/file/rename`, projectJson("POST", body));
  },

  
  trashWorkspaceFile(
    id: string,
    body: { path: string; rootId?: string },
  ): Promise<{ projectId: string; path: string; trashed: true }> {
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/file/trash`, projectJson("POST", body));
  },

  addReference(
    id: string,
    body: AddProjectReferenceRequest,
  ): Promise<ProjectWorkspace> {
    return projectRequest(`${API_BASE}/${encodeURIComponent(id)}/references`, projectJson("POST", body));
  },

  
  addReferences(
    id: string,
    roots: AddProjectReferenceRequest[],
  ): Promise<WorkspaceReferenceChanges> {
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/references/batch`,
      projectJson("POST", { roots }),
    );
  },

  removeReference(id: string, referenceId: string): Promise<ProjectWorkspace> {
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/references/${encodeURIComponent(referenceId)}`,
      {
        method: "DELETE",
      },
    );
  },

  listGitWorkspaces(id: string, rootId?: string, mode?: "inventory"): Promise<GitWorkspaceSummary> {
    const query = new URLSearchParams(rootId ? { rootId } : {});
    if (mode) query.set("mode", mode);
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/git/workspaces?${query}`,
      { priority: "low" },
    );
  },
  gitHistory(id: string, input: { rootId?: string; offset?: number; limit?: number; snapshot?: string; ref?: string } = {}): Promise<import("../../../../services/local-node/modules/git-history-contracts").GitHistoryPage> {
    const query = new URLSearchParams();
    for (const [key, value] of Object.entries(input)) if (value !== undefined) query.set(key, String(value));
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/history?${query}`);
  },
  gitCommit(id: string, sha: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-history-contracts").GitCommitDetail> {
    const query = rootId ? `?rootId=${encodeURIComponent(rootId)}` : "";
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/commits/${encodeURIComponent(sha)}${query}`);
  },
  gitAction(id: string, input: import("../../../../services/local-node/modules/git-history-contracts").GitActionInput & { rootId?: string }): Promise<import("../../../../services/local-node/modules/git-history-contracts").GitActionResult> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/actions`, projectJson("POST", input));
  },
  gitAssociations(id: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-epic-contracts").GitAssociations> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/associations${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`);
  },
  
  gitCommitSessions(id: string, input: { rootId?: string; shas: string[] }): Promise<{ links: { sha: string; sessions: import("../../../../services/local-node/modules/git-epic-contracts").GitLinkedSession[] }[] }> {
    const query = new URLSearchParams({ shas: input.shas.join(",") });
    if (input.rootId) query.set("rootId", input.rootId);
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/commit-sessions?${query}`);
  },
  gitState(id: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-history-contracts").GitActionResult> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/state${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`);
  },
  
  gitCommitPreview(id: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-sync-contracts").GitCommitPreview> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/commit/preview${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`);
  },
  gitCommitWorktree(id: string, input: import("../../../../services/local-node/modules/git-sync-contracts").GitCommitInput & { rootId?: string }): Promise<import("../../../../services/local-node/modules/git-sync-contracts").GitCommitResult> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/commit`, projectJson("POST", input));
  },
  
  gitPushReview(id: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-sync-contracts").GitPushReview> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/push${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`);
  },
  gitPushWorktree(id: string, input: import("../../../../services/local-node/modules/git-sync-contracts").GitPushInput & { rootId?: string }): Promise<import("../../../../services/local-node/modules/git-sync-contracts").GitPushResult> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/push`, projectJson("POST", input));
  },
  
  gitSyncPreview(id: string, rootId?: string): Promise<GitRemoteSyncPreview> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/sync/preview${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`);
  },
  
  gitSync(id: string, input: GitRemoteSyncInput & { rootId?: string }): Promise<GitRemoteSyncResult> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/sync`, projectJson("POST", input));
  },
  
  gitFetchRemoteRefs(id: string, rootId?: string): Promise<{ fetchedAt: string }> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/fetch`, projectJson("POST", rootId ? { rootId } : {}));
  },
  gitConflict(id: string, path: string, rootId?: string): Promise<import("../../../../services/local-node/modules/git-mr/contracts").MergeFile> {
    const query = new URLSearchParams({ path, ...(rootId ? { rootId } : {}) });
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/conflict?${query}`);
  },
  gitConflictSlice(id: string, path: string, input: import("../../../../services/local-node/modules/git-mr/contracts").MergeFileSliceInput, rootId?: string, signal?: AbortSignal): Promise<import("../../../../services/local-node/modules/git-mr/contracts").MergeFileSlice> {
    const query = new URLSearchParams({ path, side: input.side, byteOffset: String(input.byteOffset), maxBytes: String(input.maxBytes), expectedRevision: input.expectedRevision, ...(rootId ? { rootId } : {}) });
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/conflict/content?${query}`, { signal });
  },
  saveGitConflict(id: string, path: string, input: import("../../../../services/local-node/modules/git-mr/contracts").MergeFileSave, rootId?: string): Promise<import("../../../../services/local-node/modules/git-mr/contracts").MergeFile> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/conflict`, projectJson("PUT", { ...input, path, rootId }));
  },
  saveGitEpic(id: string, input: Omit<import("../../../../services/local-node/modules/git-epic-contracts").GitEpic, "id" | "projectId" | "rootId" | "version"> & { rootId?: string; id?: string; expectedVersion?: number }): Promise<import("../../../../services/local-node/modules/git-epic-contracts").GitEpic> {
    return projectRequest(`/api/projects/${encodeURIComponent(id)}/git/epics`, projectJson("POST", input));
  },

  createGitWorktree(
    id: string,
    body: {
      branch: string;
      createBranch?: boolean;
      startPoint?: string;
      rootId?: string;
    },
  ): Promise<{ worktree: GitWorktreeSummary }> {
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/git/worktrees`,
      projectJson("POST", body),
    );
  },

  removeGitWorktree(
    id: string,
    body: { path: string; force?: boolean; rootId?: string; missingOnly?: boolean },
  ): Promise<{ removed: true }> {
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/git/worktrees`,
      projectJson("DELETE", body),
    );
  },

  pruneGitWorktrees(id: string, rootId?: string, paths: string[] = []): Promise<GitWorkspaceSummary> {
    return projectRequest(
      `${API_BASE}/${encodeURIComponent(id)}/git/worktrees/prune${rootId ? `?rootId=${encodeURIComponent(rootId)}` : ""}`,
      projectJson("POST", { rootId, paths }),
    );
  },

  
  listProjects,

  
  async getProject(id: string): Promise<ProjectSummary | null> {
    try {
      const resp = await apiFetch(`${API_BASE}/${id}`);
      if (!resp.ok) return null;
      const p = (await resp.json()) as Record<string, unknown>;
      return mapToProjectSummary(p);
    } catch {
      return null;
    }
  },

  
  async checkDuplicate(
    kind: string,
    repoUrl?: string,
    localPath?: string,
  ): Promise<DuplicateCheckResult> {
    try {
      const resp = await apiFetch(`${API_BASE}/check-duplicate`, projectJson("POST", { kind, repoUrl, localPath }));
      if (!resp.ok) return { exists: false };
      return (await resp.json()) as DuplicateCheckResult;
    } catch {
      return { exists: false };
    }
  },

  
  async createProject(payload: {
    name: string;
    environment: string;
    source: {
      kind: string;
      repoUrl?: string;
      branch?: string;
      commitSha?: string;
      localPath?: string;
      provider?: string;
    };
    overwriteExisting?: boolean;
  }): Promise<{ project: ProjectSummary }> {
    const resp = await apiFetch(API_BASE, projectJson("POST", payload));
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({ error: resp.statusText }));
      if (resp.status === 409 && body.duplicate) {
        const err = new Error(
          body.duplicate.reason || "Duplicate project source detected",
        ) as Error & { duplicate: Record<string, unknown>; code: string };
        err.duplicate = body.duplicate;
        err.code = body.code || "DUPLICATE_SOURCE";
        throw err;
      }
      throw new Error(body.error || `HTTP ${resp.status}`);
    }
    const data = await resp.json();
    const p = data.project;
    const project = mapToProjectSummary(p);
    addProject(project);
    return { project };
  },

  
  async updateProject(
    id: string,
    payload: {
      name?: string;
      environment?: string;
      status?: string;
      healthScore?: number;
      importState?: string;
      importError?: string;
      activeAgents?: number;
      activeHumans?: number;
      openRisks?: number;
    },
  ): Promise<ProjectSummary> {
    const resp = await apiFetch(`${API_BASE}/${id}`, projectJson("PATCH", payload));
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({ error: resp.statusText }));
      throw new Error(body.error || `HTTP ${resp.status}`);
    }
    const p = (await resp.json()) as Record<string, unknown>;
    return mapToProjectSummary(p);
  },

  
  async deleteProject(id: string): Promise<DeleteResult> {
    const resp = await apiFetch(`${API_BASE}/${id}`, { method: "DELETE" });
    if (!resp.ok) {
      const body = await resp.json().catch(() => ({ error: resp.statusText }));
      throw new Error(body.error || `HTTP ${resp.status}`);
    }
    return (await resp.json()) as DeleteResult;
  },

  
  async getProjectStats(id: string): Promise<ProjectStats | null> {
    try {
      const resp = await apiFetch(`${API_BASE}/${id}/stats`);
      if (!resp.ok) return null;
      return (await resp.json()) as ProjectStats;
    } catch {
      return null;
    }
  },

  
  async createFromScratch(
    payload: CreateProjectFromScratchRequest,
    _operator: string,
  ): Promise<{ project: ProjectSummary }> {
    return projectApi.createProject({
      name: payload.name,
      environment: payload.environment,
      source: { kind: "scratch" },
    });
  },

  async createFromRepo(
    payload: CreateProjectFromRepoRequest,
    _operator: string,
  ): Promise<{ project: ProjectSummary }> {
    return projectApi.createProject({
      name: payload.name,
      environment: payload.environment,
      source: {
        kind: "git",
        repoUrl: `https://github.com/${payload.repoFullName}.git`,
        branch: payload.branch,
      },
    });
  },
};
