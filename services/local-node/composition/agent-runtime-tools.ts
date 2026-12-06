import { interruptAgentSessionsAndWait } from "../modules/agent-runtime/agent-stream-proxy.js";
import { conversationGitService } from "../modules/agent-runtime/conversation-git/service.js";
import { conversationGitTools } from "../modules/agent-runtime/conversation-git/tools.js";
import {
  conversationMergeWorkerToolProvider,
  createConversationMergeWorker,
} from "../modules/agent-runtime/conversation-git/worker.js";
import { conversationMergeWorkerProfile } from "../modules/agent-runtime/conversation-git/worker-profile.js";
import { profileService } from "../modules/agent-runtime/profile-service.js";
import { runCoordinator } from "../modules/agent-runtime/run-coordinator.js";
import { createRuntimeSessionControlService } from "../modules/agent-runtime/session-control/runtime-adapter.js";
import { dispatchQueuedChildInput } from "../modules/agent-runtime/subagent-orchestrator.js";
import { subagentDelegateTool } from "../modules/agent-runtime/subagent-delegation.js";
import { subagentLifecycleTools } from "../modules/agent-runtime/subagent-tools.js";
import { toolRegistry } from "../modules/agent-runtime/tool-registry.js";
import { createSessionControlTools } from "../modules/agent-runtime/tools/session-control.js";
import { remotePrTools } from "../modules/remote-pr/tools.js";

let registered = false;


export function ensureAgentRuntimeToolsRegistered(): void {
  if (registered) return;

  runCoordinator.attachChildQueueDispatcher(dispatchQueuedChildInput);
  conversationGitService.attachWorker(createConversationMergeWorker({
    async submit({ sessionId, message, requestId, mode }) {
      await runCoordinator.submitAsync(sessionId, { message }, requestId, mode, { unattended: true });
    },
    waitForIdle: (sessionId) => runCoordinator.waitForSessionIdle(sessionId),
    reconcileFence: (sessionId) => runCoordinator.reconcileFencedSession(sessionId),
    interrupt: (sessionId, reason) => interruptAgentSessionsAndWait([sessionId], reason),
  }));

  
  profileService.register(conversationMergeWorkerProfile);
  toolRegistry.registerProvider(conversationMergeWorkerToolProvider);

  const sessionControl = Promise.resolve(createRuntimeSessionControlService());
  for (const tool of [
    ...conversationGitTools,
    ...remotePrTools,
    subagentDelegateTool,
    ...subagentLifecycleTools,
    ...createSessionControlTools(() => sessionControl),
  ]) toolRegistry.register(tool);

  registered = true;
}
