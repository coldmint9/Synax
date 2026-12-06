import { logger } from "../../infrastructure/runtime/logger.js";
import { runCoordinator } from './run-coordinator.js';
import { interactionService } from './interaction-service.js';
import type { StreamTurnRequest } from './contracts.js';
import { recoverAnsweredInteractionsOnce, stopAnsweredInteractionRecovery } from './interaction-recovery.js';
import { replyAndContinueInteraction } from './interaction-reply.js';
import { sessionStopTargets } from './side-chat-contract.js';
import { agentRuntimeStore } from './session-store.js';


export function resumeAgentSessionInBackground(sessionId: string, input: StreamTurnRequest = {}): void {
  runCoordinator.resume(sessionId, input);
}

export async function interruptAgentSessionsAndWait(
  sessionIds: Iterable<string>,
  reason = 'Agent runtime session deleted by user.',
): Promise<void> {
  
  const ids = [...new Set([...sessionIds].flatMap(id => agentRuntimeStore.tryGetSession(id)
    ? sessionStopTargets(agentRuntimeStore.listSessionTree(id), id).map(s => s.id)
    : [id]))];
  for (const sessionId of ids) {
    if (!agentRuntimeStore.tryGetSession(sessionId)) continue;
    await runCoordinator.interrupt(sessionId, reason);
  }
}

export function recoverAnsweredInteractions(): void {
  void recoverAnsweredInteractionsOnce({
    resume: resumeAgentSessionInBackground,
    continue: continueAnsweredInteraction,
  }).catch(error => logger.warn({ error }, 'Interaction recovery failed'));
}




function continueAnsweredInteraction(sessionId: string, interactionId: string): Promise<void> {
  const interaction = interactionService.list(sessionId).find(item => item.id === interactionId);
  if (!interaction?.response) return Promise.resolve();
  return replyAndContinueInteraction(sessionId, interactionId, interaction.response)
    .then(() => undefined);
}

export function startInteractionRecovery(): () => Promise<void> {
  const tick = () => { try { recoverAnsweredInteractions(); } catch { } };
  const timer = setInterval(tick, 15_000); timer.unref();
  const initial = setImmediate(tick);
  return () => { clearInterval(timer); clearImmediate(initial); return stopAnsweredInteractionRecovery(); };
}
