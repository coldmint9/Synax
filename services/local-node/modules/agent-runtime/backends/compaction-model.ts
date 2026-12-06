import { agentRuntimeStore } from "../session-store.js";
import { resolveSessionBackend } from "./backend-binding.js";










export function resolveCompactionModelRef(
  sessionId: string,
  requested?: string,
): string | undefined {
  const explicit = requested?.trim();
  if (explicit) return explicit;
  const run = agentRuntimeStore
    .listRuns(sessionId)
    .find(item => item.metadata?.kind !== "context-compaction" && Boolean(item.model));
  const step = run
    ? agentRuntimeStore.listRunSteps(run.id).filter(item => Boolean(item.model)).at(-1)
    : undefined;
  return step?.model ?? run?.model ?? resolveSessionBackend(sessionId).model ?? undefined;
}
