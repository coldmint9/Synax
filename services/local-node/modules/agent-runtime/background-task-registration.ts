import type { AgentSession } from "./contracts.js";
import { watchPlan } from "./background-task-watch.js";
import { agentRuntimeStore as store } from "./session-store.js";


export async function registerTaskWatch(
  session: AgentSession,
  runId: string,
  processId: string,
  nextStep: string,
) {
  store.updateSessionMetadata(session.id, {
    backgroundTaskWatch: {
      sessionId: session.id,
      runId,
      processId,
      nextStep,
      ...watchPlan(session),
    },
  });
  await store.flushSession(session.id);
}
