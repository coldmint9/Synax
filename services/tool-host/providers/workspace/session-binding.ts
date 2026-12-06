















import fs from "node:fs";
import path from "node:path";
import { clearSessionFileReads } from "../../../local-node/modules/agent-runtime/read-tracker.js";
import {
  clearHostSandboxUnrestricted,
  setHostSandboxUnrestricted,
} from "../../../local-node/modules/agent-runtime/workspace-members.js";
import {
  clearSessionWorkspaceMembers,
  clearSessionWorkspaceRoot,
  setSessionWorkspaceMembers,
  setSessionWorkspaceRoot,
  tryGetSessionWorkspaceRoot,
} from "../../../local-node/modules/agent-runtime/tools/workspace.js";
import { terminateOwnedCommands } from "../../../local-node/modules/agent-runtime/tools/exec-async.js";
import {
  listWorkspaceProjects,
  projectWorkspaceRoots,
  workspaceRootHostPath,
} from "../../../local-node/modules/project-workspace.js";









function workspaceMembers(workspaceRoot: string): string[] {
  const target = canonicalDirectory(workspaceRoot);
  for (const project of listWorkspaceProjects()) {
    const roots = projectWorkspaceRoots(project)
      .filter((root) => root.status === "available")
      .map((root) => canonicalDirectory(workspaceRootHostPath(root)));
    if (roots.includes(target)) return roots;
  }
  return [target];
}


function canonicalDirectory(directory: string): string {
  try {
    return fs.realpathSync(directory);
  } catch {
    return path.resolve(directory);
  }
}








export function bindWorkspaceSession(
  sessionId: string,
  workspaceRoot: string,
  unrestricted = false,
): void {
  const bound = tryGetSessionWorkspaceRoot(sessionId);
  if (bound === workspaceRoot) {
    
    
    setHostSandboxUnrestricted(sessionId, unrestricted);
    return;
  }
  if (bound !== undefined) {
    throw new Error(
      `session ${sessionId} is already bound to workspace ${bound}, not ${workspaceRoot}`,
    );
  }
  setSessionWorkspaceRoot(sessionId, workspaceRoot);
  setSessionWorkspaceMembers(sessionId, workspaceMembers(workspaceRoot));
  setHostSandboxUnrestricted(sessionId, unrestricted);
}







export function releaseWorkspaceSession(sessionId: string): void {
  clearSessionWorkspaceRoot(sessionId);
  clearSessionWorkspaceMembers(sessionId);
  clearHostSandboxUnrestricted(sessionId);
  clearSessionFileReads(sessionId);
}


export async function terminateWorkspaceProcesses(): Promise<void> {
  await terminateOwnedCommands();
}
