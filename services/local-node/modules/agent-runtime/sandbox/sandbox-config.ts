import { agentRuntimeStore } from "../session-store.js";
import { isUnrestrictedPermissionRules } from "../permission-tiers.js";
import {
  boundSandboxUnrestricted,
  boundWorkspaceMembers,
} from "../workspace-members.js";
import {
  projectWorkspaceRoots,
  readWorkspaceProject,
  workspaceRootHostPath,
  type ProjectWorkspaceRoot,
} from "../../project-workspace.js";
import { DATA_ROOT } from "../../../infrastructure/runtime/env.js";
import { sessionProcessScratchDir } from "../process-scratch.js";

export interface SandboxConfig {
  blockedExtensions: Set<string>;
  resolveSymlinks: boolean;
  maxDepth: number;
  
  unrestricted: boolean;
  
  workspaceRoots?: string[];
  
  scratchRoot?: string;
}

export function defaultSandboxConfig(): SandboxConfig {
  return {
    blockedExtensions: new Set([".key", ".pem", ".p12", ".pfx"]),
    resolveSymlinks: true,
    maxDepth: 30,
    unrestricted: false,
  };
}

function withSessionScratch(config: SandboxConfig, sessionId: string): SandboxConfig {
  config.scratchRoot = sessionProcessScratchDir(DATA_ROOT, sessionId);
  return config;
}


export function unrestrictedSandboxConfig(): SandboxConfig {
  return {
    blockedExtensions: new Set(),
    resolveSymlinks: true,
    maxDepth: Number.POSITIVE_INFINITY,
    unrestricted: true,
  };
}





export function sandboxConfigForSession(sessionId: string): SandboxConfig {
  const config = withSessionScratch(defaultSandboxConfig(), sessionId);
  let hasStoredSession = false;
  try {
    const session = agentRuntimeStore.tryGetSession(sessionId);
    hasStoredSession = Boolean(session);
    if (session && isUnrestrictedPermissionRules(session.permissionRules)) {
      return withSessionScratch(unrestrictedSandboxConfig(), sessionId);
    }
    const binding = session?.sessionMetadata?.backend as
      | { workspaceRoots?: ProjectWorkspaceRoot[] }
      | undefined;
    
    const members = binding?.workspaceRoots?.length
      ? binding.workspaceRoots
      : session
        ? projectWorkspaceRoots(readWorkspaceProject(session.projectId) ?? { id: session.projectId })
        : [];
    config.workspaceRoots = members
      .filter((root) => root.status === "available")
      .map(workspaceRootHostPath);
  } catch {
    
  }
  
  
  
  
  if (!hasStoredSession && boundSandboxUnrestricted(sessionId))
    return withSessionScratch(unrestrictedSandboxConfig(), sessionId);
  const bound = boundWorkspaceMembers(sessionId);
  if (bound.length > 0) {
    config.workspaceRoots = [
      ...new Set([...(config.workspaceRoots ?? []), ...bound]),
    ];
  }
  return config;
}


export function isUnrestrictedSession(
  sessionId: string | null | undefined,
): boolean {
  if (!sessionId) return false;
  return sandboxConfigForSession(sessionId).unrestricted;
}
