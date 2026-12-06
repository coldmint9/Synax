import { agentRuntimeApi, type AgentSession } from "../../adapters/transport/agentRuntime";
import { useNotificationStore } from "../../shared/state/notificationStore";
import { useAgentSessionStore } from "./state/agentSessionStore";

export type ForkWorkspaceMode = "reuse_worktree" | "new_worktree";

export type ForkSessionResult = { sessionId: string; session: AgentSession };

export type ForkProgress = {
  stage: "idle" | "scan" | "copy" | "publish";
  percent: number;
  bytes?: number;
  total?: number;
  records?: number;
  elapsedMs?: number;
};

type ForkTask = { promise: Promise<ForkSessionResult>; listeners: Set<() => void> };


const tasks = new Map<string, ForkTask>();






export function startForkSession(input: {
  session: AgentSession;
  requestId: string;
  workspaceMode: ForkWorkspaceMode;
  zh: boolean;
}): Promise<ForkSessionResult> {
  const existing = tasks.get(input.requestId);
  if (existing) return existing.promise;
  const listeners = new Set<() => void>();
  const notify = (type: "success" | "error", message: string) => {
    if (listeners.size === 0) useNotificationStore.getState().push({ type, message });
  };
  const promise = (async () => {
    try {
      const result = await agentRuntimeApi.forkSession(input.session.id, {
        requestId: input.requestId,
        workspaceMode: input.workspaceMode,
      });
      await useAgentSessionStore.getState().syncSessionSummary(result.sessionId);
      notify("success", input.zh ? "已创建完整会话副本" : "Conversation forked");
      return result;
    } catch (error) {
      notify("error", error instanceof Error ? error.message : String(error));
      throw error;
    } finally {
      tasks.delete(input.requestId);
    }
  })();
  tasks.set(input.requestId, { promise, listeners });
  return promise;
}


export function watchForkSession(requestId: string): () => void {
  const task = tasks.get(requestId);
  if (!task) return () => {};
  const listener = () => {};
  task.listeners.add(listener);
  return () => {
    task.listeners.delete(listener);
  };
}

export function forkStageLabel(stage: ForkProgress["stage"], zh: boolean): string {
  if (stage === "scan") return zh ? "读取历史" : "Reading history";
  if (stage === "copy") return zh ? "复制记录" : "Copying records";
  if (stage === "publish") return zh ? "写入新会话" : "Publishing";
  return zh ? "准备中" : "Preparing";
}
