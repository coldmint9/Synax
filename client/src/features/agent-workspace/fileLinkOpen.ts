import { agentRuntimeApi } from "../../adapters/transport/agentRuntime";
import { useNotificationStore } from "../../shared/state/notificationStore";
import type { FileLinkTarget } from "./fileLink";
import { openWorkspaceFile, useSessionWorkspaceStore } from "./state/sessionWorkspaceStore";


export function reportFileLinkFailure(message: string, detail?: string): void {
  useNotificationStore.getState().push({
    type: "error",
    message,
    ...(detail ? { detail } : {}),
  });
}









export async function openFileLinkTarget(
  sessionId: string,
  target: FileLinkTarget,
  projectId?: string,
): Promise<boolean> {
  try {
    const entry = await agentRuntimeApi.sessionEnvironmentFileEntry(
      sessionId,
      target.path,
      target.rootId,
    );
    if (!entry.exists) {
      reportFileLinkFailure(`文件不存在：${target.path}`);
      return false;
    }
    if (!entry.isFile) {
      reportFileLinkFailure(`无法预览文件夹：${target.path}`);
      return false;
    }
  } catch (error) {
    reportFileLinkFailure(
      `无法打开：${target.path}`,
      error instanceof Error ? error.message : undefined,
    );
    return false;
  }
  
  if (projectId) useSessionWorkspaceStore.getState().setActiveWorkspace(projectId);
  openWorkspaceFile(sessionId, target.path, target.line, target.rootId);
  return true;
}
