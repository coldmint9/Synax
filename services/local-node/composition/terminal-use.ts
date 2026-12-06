import { terminalManager } from "../infrastructure/terminals/terminal-manager.js";
import { AgentNotFoundError } from "../modules/agent-runtime/runtime-errors.js";
import { agentRuntimeStore } from "../modules/agent-runtime/session-store.js";
import {
  resolveSessionWorkDir,
  resolveSessionWorkspaceRoots,
} from "../modules/agent-runtime/tools/workspace.js";
import { isWithinWorkspace } from "../modules/project-workspace.js";
import { TerminalUseService, type TerminalUseCaller } from "../modules/terminal-use/session-service.js";
import { createTerminalUseRoutes } from "../transport/http/terminal-use.js";


export const terminalUseService = new TerminalUseService({ manager: terminalManager });






terminalManager.setFrameRedactor((terminalId, data) => terminalUseService.redactFrame(terminalId, data));







export async function terminalUseCallerForSession(sessionId: string): Promise<TerminalUseCaller | null> {
  try {
    if (!agentRuntimeStore.tryGetSession(sessionId)) await agentRuntimeStore.hydrateSessionSummary(sessionId);
    const session = agentRuntimeStore.getSession(sessionId);
    const workDir = resolveSessionWorkDir(sessionId, session.projectId);
    const roots = resolveSessionWorkspaceRoots(sessionId, session.projectId);
    const root = roots.find((item) => isWithinWorkspace(item.path, workDir)) ?? roots[0];
    return { sessionId, projectId: session.projectId, workDir, rootId: root?.id ?? session.projectId };
  } catch (error) {
    if (error instanceof AgentNotFoundError) return null;
    throw error;
  }
}

export const terminalUseRoutes = createTerminalUseRoutes({
  service: terminalUseService,
  callerForSession: terminalUseCallerForSession,
});
