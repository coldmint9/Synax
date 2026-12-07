import type { AgentInteraction, InteractionReply } from "./control-contracts.js";
import { interactionService } from "./interaction-service.js";
import { runCoordinator, type RunCoordinator } from "./run-coordinator.js";
import { AgentRuntimeError } from "./runtime-errors.js";
import {
  hasLiveSessionEngineRun,
  isSessionEngineRun,
} from "./session-engine-lifecycle.js";
import { agentRuntimeStore as store } from "./session-store.js";
import { runtimeSessionControl } from "./sidecar/runtime-session-control.js";

const replies = new Map<string, Promise<AgentInteraction>>();










function engineDrivesRun(sessionId: string, runId: string): boolean {
  if (hasLiveSessionEngineRun(sessionId)) return true;
  const run = store.tryGetRun(runId);
  return Boolean(run && isSessionEngineRun(run));
}




function continuationRequestId(interaction: AgentInteraction): string | undefined {
  if (interaction.status !== "answered") return undefined;
  if (interaction.restartRequestId) return interaction.restartRequestId;
  const activeRunId = store.getSession(interaction.sessionId).activeRunId;
  return activeRunId === interaction.runId
    ? undefined
    : `interaction-restart:${interaction.id}`;
}



function continuationAdmitted(sessionId: string, requestId: string): boolean {
  return store.listRuns(sessionId).some(
    (run) =>
      (run.metadata.runtime as { requestId?: string } | undefined)?.requestId ===
      requestId,
  );
}





async function closeParkedQuestion(
  sessionId: string,
  interaction: AgentInteraction,
): Promise<void> {
  const session = store.getSession(sessionId);
  if (session.activeRunId || session.status !== "waiting_input") return;
  if (session.pendingResumeToken !== `interaction:${interaction.id}`) return;
  await runtimeSessionControl.stopSessionAuthoritative(
    sessionId,
    "interrupted",
    "The saved question was cancelled.",
  );
}


export async function replyAndContinueInteraction(
  sessionId: string,
  id: string,
  reply: InteractionReply,
  coordinator: RunCoordinator = runCoordinator,
): Promise<AgentInteraction> {
  const previous = replies.get(sessionId);
  const task = (async () => {
    await previous?.catch(() => {});
    await store.hydrateSession(sessionId, true);
    if (store.getSession(sessionId).sessionMetadata?.runtimeControl)
      throw new AgentRuntimeError("Execution is stopping or requires recovery.", "RECOVERY_REQUIRED", 409);
    let interaction = await interactionService.replyAuthoritative(sessionId, id, reply);
    const restartRequestId = continuationRequestId(interaction);
    if (!restartRequestId) {
      if (interaction.status === "cancelled")
        await closeParkedQuestion(sessionId, interaction);
      else if (interactionService.ready(sessionId) && !engineDrivesRun(sessionId, interaction.runId))
        coordinator.resume(sessionId);
      return interaction;
    }

    interaction = await interactionService.consumeForRestart(sessionId, id);
    if (interaction.response?.action === "cancel") return interaction;
    if (continuationAdmitted(sessionId, restartRequestId)) return interaction;
    
    const message = [
      "Continue the existing task using my reply to the saved form below. The previous run ended before this reply was submitted.",
      JSON.stringify({ title: interaction.request.title, questions: interaction.request.questions,
        response: interaction.response }),
    ].join("\n\n");
    await coordinator.submitAsync(sessionId, {
      message,
      messageSource: "user",
    }, restartRequestId, "turn", {
      origin: "user",
    });
    return interaction;
  })();
  replies.set(sessionId, task);
  try {
    return await task;
  } finally {
    if (replies.get(sessionId) === task) replies.delete(sessionId);
  }
}
