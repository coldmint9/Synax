import {
  listGitWorkspaces,
  listGitRemoteBranches,
  setGitBranchUpstream,
  switchGitBranch,
  createAndSwitchGitBranch,
  mergeGitBranch,
  countGitCheckoutChanges,
  gitRemoteSyncPreview,
  syncGitCheckout,
  GitWorkspaceError,
  type GitRemoteSyncInput,
} from "../git-workspaces.js";
import {
  canonicalWorkspaceDirectory,
  workspaceRootHostPath,
  workspaceRootLocation,
} from "../project-workspace.js";
import { agentRuntimeStore } from "./session-store.js";
import {
  resolveSessionRepository,
  invalidateSessionEnvironment,
} from "./session-environment.js";
import { resolveSessionWorkspaceRoots } from "./tools/workspace.js";
import { AgentRuntimeError } from "./runtime-errors.js";



function sessionCheckoutDirectories(
  sessionId: string,
  projectId: string,
): string[] | null {
  let roots: ReturnType<typeof resolveSessionWorkspaceRoots>;
  try {
    roots = resolveSessionWorkspaceRoots(sessionId, projectId);
  } catch {
    return null;
  }
  const directories: string[] = [];
  for (const root of roots) {
    try {
      directories.push(
        canonicalWorkspaceDirectory(workspaceRootHostPath(root)),
      );
    } catch {
      
    }
  }
  return directories.length ? directories : null;
}




function affectedDirectories(checkoutPath: string): string[] {
  const directories: string[] = [];
  try {
    directories.push(canonicalWorkspaceDirectory(checkoutPath));
  } catch {
    
  }
  const parent = canonicalWorkspaceDirectory(`${checkoutPath}/..`);
  if (!directories.includes(parent)) directories.push(parent);
  return directories;
}


function directoryCovers(
  directories: string[],
  checkoutDirectory: string,
): boolean {
  return directories.some((directory) =>
    checkoutDirectory.startsWith(`${directory}/`),
  );
}









function refreshSharedSessions(checkoutPath: string): void {
  const changed = affectedDirectories(checkoutPath);
  const checkoutDirectory = changed[0];
  for (const item of agentRuntimeStore.listSessions({ limit: Infinity })) {
    const directories = sessionCheckoutDirectories(item.id, item.projectId);
    if (!directories) continue;
    const involved =
      changed.some((directory) => directories.includes(directory)) ||
      (changed[1] !== undefined &&
        directories.includes(changed[1]) &&
        directoryCovers(directories, checkoutDirectory ?? ""));
    if (involved) invalidateSessionEnvironment(item.id);
  }
}

async function withGitErrors<T>(action: () => Promise<T>): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (error instanceof GitWorkspaceError)
      throw new AgentRuntimeError(
        error.message,
        "GIT_BRANCH_ERROR",
        error.status,
      );
    throw error;
  }
}

export function listSessionGitBranches(sessionId: string, rootId?: string) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    const [summary, dirtyFileCount, remoteRefs] = await Promise.all([
      listGitWorkspaces(workspaceRootLocation(root), session.projectId),
      countGitCheckoutChanges(workspaceRootLocation(root)),
      
      listGitRemoteBranches(workspaceRootLocation(root)).catch(() => []),
    ]);
    const localBranches = new Set(summary.branches.map((branch) => branch.name));
    return {
      rootId: root.id,
      dirtyFileCount,
      current:
        summary.worktrees.find((item) => item.path === summary.defaultPath)
          ?.branch ?? "",
      branches: summary.branches.map((branch) => ({
        name: branch.name,
        current: branch.checkedOutPath === summary.defaultPath,
        occupied: Boolean(
          branch.checkedOutPath &&
          branch.checkedOutPath !== summary.defaultPath,
        ),
        
        upstream: branch.upstream,
      })),
      sync: {
        upstream: summary.checkout.upstream,
        behind: summary.checkout.behind,
        ahead: summary.checkout.ahead,
      },
      
      remoteBranches: remoteRefs.filter(
        (branch) => !localBranches.has(branch.branch),
      ),
    };
  });
}

export function switchSessionGitBranch(
  sessionId: string,
  branch: string,
  rootId?: string,
  transferChanges = false,
  remote = false,
) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    try {
      await switchGitBranch(workspaceRootLocation(root), branch, {
        transferChanges,
        remote,
      });
    } finally {
      
      refreshSharedSessions(root.path);
    }
    return listSessionGitBranches(sessionId, root.id);
  });
}

export function createSessionGitBranch(
  sessionId: string,
  branch: string,
  rootId?: string,
  
  startPoint?: string,
) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(sessionId, session.projectId, rootId, true);
    await createAndSwitchGitBranch(workspaceRootLocation(root), branch, startPoint);
    refreshSharedSessions(root.path);
    return listSessionGitBranches(sessionId, root.id);
  });
}




export function listSessionGitRemoteRefs(sessionId: string, rootId?: string) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    return {
      rootId: root.id,
      refs: await listGitRemoteBranches(workspaceRootLocation(root)),
    };
  });
}


export function setSessionGitBranchUpstream(
  sessionId: string,
  branch: string,
  upstream: string,
  rootId?: string,
) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    await setGitBranchUpstream(workspaceRootLocation(root), branch, upstream);
    
    refreshSharedSessions(root.path);
    invalidateSessionEnvironment(sessionId);
    return listSessionGitBranches(sessionId, root.id);
  });
}


export function previewSessionGitSync(sessionId: string, rootId?: string) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    return {
      rootId: root.id,
      ...(await gitRemoteSyncPreview(workspaceRootLocation(root))),
    };
  });
}


export function pullSessionGitBranch(
  sessionId: string,
  rootId?: string,
  input: GitRemoteSyncInput = {},
) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(
      sessionId,
      session.projectId,
      rootId,
      true,
    );
    try {
      const result = await syncGitCheckout(workspaceRootLocation(root), input);
      if (result.status !== "conflicted") invalidateSessionEnvironment(sessionId);
      return { rootId: root.id, ...result };
    } finally {
      refreshSharedSessions(root.path);
    }
  });
}



export function mergeSessionGitBranch(
  sessionId: string,
  source: string,
  rootId?: string,
) {
  return withGitErrors(async () => {
    const session = agentRuntimeStore.getSession(sessionId);
    const root = resolveSessionRepository(sessionId, session.projectId, rootId, true);
    const merged = await mergeGitBranch(workspaceRootLocation(root), source);
    refreshSharedSessions(root.path);
    invalidateSessionEnvironment(sessionId);
    return { merged, ...(await listSessionGitBranches(sessionId, root.id)) };
  });
}
