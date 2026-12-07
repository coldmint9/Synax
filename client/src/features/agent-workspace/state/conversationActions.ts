import { useShellStore } from "../../../shared/state/shellStore";
import { canEnqueueSessionInput } from "../sessionComposerState";
import { useAgentSessionStore, type SessionInputBody } from "./agentSessionStore";
import type { ConversationController } from "./conversationController";
import { cancelSessionRunRequest, conversationTurnMode, submitConversationMessage, submitSessionRun } from "./submitConversationMessage";


export function conversationActions(controller: ConversationController) {
  const assertOwner = (sessionId: string) => {
    if (sessionId !== controller.sessionId) throw new Error("Conversation scope changed.");
  };
  return {
    async submitOrEnqueueSessionInput(sessionId: string, body: SessionInputBody): Promise<"sent" | "queued"> {
      assertOwner(sessionId);
      const session = controller.getSnapshot().session;
      if (!session) throw new Error("Conversation is still loading.");
      if (canEnqueueSessionInput(session)) {
        return useAgentSessionStore.getState().enqueueSessionInput(sessionId, body, session.activeRunId);
      }
      const restore = controller.beginRunSubmission();
      try {
        const { run, stopRequested } = await submitConversationMessage(sessionId, {
          message: body.message, contentParts: body.contentParts, references: body.references,
          messageSource: body.messageSource, model: body.model ?? undefined,
          reasoningEffort: body.reasoningEffort ?? undefined,
          locale: useShellStore.getState().preferences.locale,
        }, conversationTurnMode(session));
        if (!stopRequested) controller.acceptRun(run);
        void controller.refresh();
        return "sent";
      } catch (error) { restore(); throw error; }
    },
    async cancelSessionRun(sessionId: string, options?: { includeAgents?: boolean }) {
      assertOwner(sessionId);
      const runId = controller.getSnapshot().session?.activeRunId ?? undefined;
      let targetRunId = runId;
      const restore = controller.stopRun();
      try {
        await cancelSessionRunRequest({ sessionId, runId, options,
          onTarget: target => { targetRunId = target; controller.fenceStoppedRun(target); },
          isSuperseded: target => {
            const activeRunId = controller.getSnapshot().session?.activeRunId;
            return Boolean(activeRunId && activeRunId !== target);
          },
        });
      } catch (error) {
        controller.releaseStoppedRun(targetRunId);
        restore();
        throw error;
      } finally {
        void controller.refresh();
      }
    },
    async resumeSession(sessionId: string, message?: string) {
      assertOwner(sessionId);
      const restore = controller.beginRunSubmission();
      try {
        const { run, stopRequested } = await submitSessionRun(sessionId,
          { message, locale: useShellStore.getState().preferences.locale }, crypto.randomUUID(), "continue");
        if (!stopRequested) controller.acceptRun(run);
        void controller.refresh();
      } catch (error) { restore(); throw error; }
    },
  };
}
